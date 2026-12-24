import { readFileSync } from 'node:fs'
import { closureText } from './closures.ts'
import { config } from './config.ts'
import { many, pool, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { duration, money } from './format.ts'
import { esc } from './html.ts'
import { body, text } from './input.ts'

const TEMPLATES: Record<string, string> = Object.fromEntries(['login.html', 'status.html'].map((n) =>
  [n, readFileSync(new URL(`../routeros/pages/${n}`, import.meta.url), 'utf8')]))

export interface Look { bg?: string; button?: string; title?: string; notice?: string; plans?: boolean; logo?: string }
export const DEFAULT = { bg: '#232d6b', button: '#f3b32b' }

export function readLook(req: { body: unknown }): Look {
  const b = body(req)
  const color = (name: string, label: string) => {
    const v = String(b[name] ?? '').toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(v)) throw new UserError(`« ${label} » n’est pas une couleur valable.`)
    return v
  }
  const logo = String(b.logo ?? '')
  // Tout routeur garde cette image en mémoire : elle reste petite.
  if (logo && (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > 60000)) throw new UserError('Ce logo est trop lourd ou n’est pas une image. Essayez un PNG ou un JPEG plus petit.')
  return { bg: color('bg', 'Couleur du fond'), button: color('button', 'Couleur du bouton'), title: text(b, 'title', 'Titre', 60, false), notice: text(b, 'notice', 'Annonce', 200, false), plans: b.plans === '1', logo }
}

/** Noir ou blanc, selon ce qui se lit le mieux sur la couleur choisie. */
export function ink(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#161a35' : '#ffffff'
}

/** Page envoyée au routeur, qui y remplace lui-même les valeurs $(…). */
export async function renderPage(name: string, org: Row, slug: string, look: Look = org.page): Promise<string | undefined> {
  const tpl = TEMPLATES[name]
  if (!tpl) return
  // « $( » serait interprété par le hotspot : il ne doit pas venir d'un texte saisi.
  const safe = (s: string) => esc(s).replaceAll('$', '&#36;')
  const plans = look.plans && name === 'login.html' ? await many(pool, 'select name, price, duration_s from plans where org_id = $1 and archived_at is null order by price, id limit 8', org.id) : []
  const closed = closureText(org)
  const button = look.button ?? DEFAULT.button
  const values: Record<string, string> = {
    NAME: safe(look.title || org.name), PHONE: org.phone ? `<p>Aide : <a href="tel:+${org.phone}">+${org.phone}</a></p>` : '',
    MESSAGE: (look.notice ? `<p class="notice">${safe(look.notice)}</p>` : '') + (closed ? `<p class="notice">Wi-Fi fermé chaque jour ${closed}.</p>` : '') + (org.portal_message ? `<p class="msg">${safe(org.portal_message)}</p>` : ''),
    PORTAL: `${config.publicUrl}/p/${slug}`, BG: look.bg ?? DEFAULT.bg, BTN: button, BTNINK: ink(button),
    LOGO: look.logo ? `<img src="${look.logo}" alt="">` : '',
    PLANS: plans.length ? `<ul class="plans">${plans.map((p) => `<li><span>${safe(p.name)}<small>${safe(duration(p.duration_s))}</small></span><b>${safe(money(p.price, org as any))}</b></li>`).join('')}</ul>` : '',
  }
  return tpl.replace(/%%([A-Z]+)%%/g, (_, k) => values[k] ?? '')
}

/** Aperçu dans un navigateur : les conditions et valeurs du routeur sont retirées. */
export const preview = (page: string) => page.replace(/\$\(if [^)]*\)[\s\S]*?\$\(endif\)/g, '').replace(/\$\([^)]*\)/g, '')
