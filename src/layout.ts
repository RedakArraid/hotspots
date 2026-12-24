import type { FastifyReply, FastifyRequest } from 'fastify'
import { may } from './access.ts'
import { config, secure } from './config.ts'
import type { Row } from './db.ts'
import { esc, html, raw, type Raw } from './html.ts'

const VERSION = Date.now().toString(36)

export function flash(reply: FastifyReply, message: string): void {
  reply.said = message
  reply.setCookie('wz_flash', message, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: 60 })
}

/** Page HTML complète, sans menu. */
export function shell(title: string, main: Raw, bodyClass = ''): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.appName)}</title>
<link rel="icon" href="/public/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/public/style.css?${VERSION}">
<script src="/public/app.js?${VERSION}" defer></script></head>
<body class="${bodyClass}">${main}</body></html>`
}

const ICON: Record<string, string> = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ticket: 'M3 7h18v3.5a1.8 1.8 0 0 0 0 3V17H3v-3.5a1.8 1.8 0 0 0 0-3zM14 7v2m0 2v2m0 2v2',
  vendor: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4.400 3.600-7 8-7s8 2.600 8 7',
  sales: 'M4 20V11m6 9V4m6 16v-7m5 7H2',
  router: 'M4 14h16v6H4zM8 17h.01M12 14v-3M8.500 7.500a5 5 0 0 1 7 0M6 5a8.500 8.500 0 0 1 12 0',
  plan: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.500 2',
  online: 'M3 6h18v12H3zM3 10h18M7 15h3',
  log: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  help: 'M4 5h16v11H9l-5 4zM9 10h6',
  gear: 'M4 7h9m5 0h2M4 17h2m5 0h9M15.500 9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM8.500 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  heart: 'M12 20s-7.500-4.600-7.500-10A4.200 4.200 0 0 1 12 7.400 4.200 4.200 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z',
  live: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.500 15.500a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.600 18.400a9 9 0 0 1 0-12.800m12.800 0a9 9 0 0 1 0 12.800',
  team: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c0-3.600 2.900-6 6.500-6s6.500 2.400 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.200.8 3.500 2.800 3.500 5.500',
  bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4',
  page: 'M7 3h10v18H7zM10 8h4M9.500 12h5v3h-5z',
  menu: 'M4 7h16M4 12h16M4 17h16',
}
export const icon = (name: string) =>
  raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[name]}"/></svg>`)

const NAV: [string, string, string][] = [
  ['/app', 'Accueil', 'home'],
  ['/app/tickets', 'Tickets', 'ticket'],
  ['/app/vendeurs', 'Vendeurs', 'vendor'],
  ['/app/clients', 'Clients', 'heart'],
  ['/app/connectes', 'Connectés', 'live'],
  ['/app/ventes', 'Ventes', 'sales'],
  ['/app/routeurs', 'Routeurs', 'router'],
  ['/app/forfaits', 'Forfaits', 'plan'],
  ['/app/page-connexion', 'Page de connexion', 'page'],
  ['/app/en-ligne', 'Vente en ligne', 'online'],
  ['/app/associes', 'Associés', 'team'],
  ['/app/alertes', 'Alertes', 'bell'],
  ['/app/journal', 'Journal', 'log'],
  ['/app/abonnement', 'Abonnement', 'bill'],
  ['/app/aide', 'Aide', 'help'],
  ['/app/reglages', 'Réglages', 'gear'],
]
const TEAM_NAV: typeof NAV = [['/equipe', 'Accueil', 'home'], ['/equipe/comptes', 'Comptes', 'vendor'], ['/equipe/aide', 'Demandes', 'help'], ['/equipe/collegues', 'Collègues', 'team'], ['/equipe/plateforme', 'Plateforme', 'plan'], ['/equipe/securite', 'Sécurité', 'gear']]

export function page(req: FastifyRequest, reply: FastifyReply, title: string, content: Raw, action?: Raw): string {
  const message = req.cookies.wz_flash
  if (message) reply.clearCookie('wz_flash', { path: '/' })
  const team = !req.org
  const nav = team ? TEAM_NAV : NAV.filter(([href]) => may(req.user, href))
  const path = req.url.split('?')[0]!
  const current = nav.filter(([href]) => path === href || path.startsWith(`${href}/`)).sort((a, b) => b[0].length - a[0].length)[0]?.[0]
  const link = ([href, label, ic]: (typeof NAV)[number]) =>
    html`<a href="${href}" ${href === current ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span>${(href === '/app/alertes' || href === '/equipe/aide') && req.unseen ? html`<b class="count">${req.unseen > 99 ? '99+' : req.unseen}</b>` : ''}</a>`
  const org: Row | undefined = req.org
  reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
  return shell(title, html`
<a class="skip" href="#main">Aller au contenu</a>
<header class="side">
  <a class="brand" href="${team ? '/equipe' : '/app'}">${config.appName}</a>
  <nav class="links" aria-label="Menu principal">${nav.map(link)}</nav>
  <div class="who"><span>${org?.name ?? 'Équipe'}</span>
    ${org ? html`<a href="/app/profil">${req.user.name}</a>` : ''}
    ${org && req.user.is_super ? html`<a href="/equipe">Espace équipe</a>` : ''}
    <form method="post" action="/deconnexion"><button class="linkish">Se déconnecter</button></form></div>
</header>
<nav class="tabs" aria-label="Menu mobile">
  ${nav.filter((n) => ['Accueil', 'Tickets', 'Vendeurs', 'Routeurs', 'Comptes', 'Demandes', 'Collègues'].includes(n[1])).map(link)}
  <button type="button" data-menu aria-expanded="false">${icon('menu')}<span>Menu</span></button>
</nav>
<main id="main">
  ${org && req.user.is_super ? html`<p class="note wait">Vous êtes dans le compte de ${org.name}, avec son accord. Chaque action est notée dans son journal. <a href="/equipe">Revenir à l’équipe</a></p>` : ''}
  ${org?.demo ? html`<p class="note wait">Démonstration : routeurs, clients et ventes sont inventés, et rien n’est enregistré. <a href="/inscription">Créer mon compte</a></p>` : ''}
  ${org?.suspended ? html`<p class="note bad">Ce compte est suspendu. Les tickets déjà vendus fonctionnent, mais vous ne pouvez pas en créer.</p>` : ''}
  ${org?.unpaid && !org.suspended ? html`<p class="note bad">Votre abonnement est terminé. Les tickets déjà créés fonctionnent. La vente en ligne est arrêtée. <a href="/app/abonnement">Renouveler</a></p>` : ''}
  ${org && !org.unpaid && !org.suspended && org.left_d !== null && org.left_d <= 7 && path === '/app' ? html`<p class="note wait">Votre abonnement se termine ${org.left_d === 0 ? 'ce soir' : org.left_d === 1 ? 'demain' : `dans ${org.left_d} jours`}. <a href="/app/abonnement">Renouveler</a></p>` : ''}
  ${message ? html`<p class="note ok" role="status">${message}</p>` : ''}
  <div class="head"><h1>${title}</h1>${action ?? ''}</div>
  ${content}
</main>`, 'app')
}

export const field = (label: string, control: Raw, hint?: string | Raw) =>
  html`<label class="field"><span>${label}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</label>`

export const options = (list: [string | number, string][], selected?: unknown) =>
  list.map(([v, l]) => html`<option value="${v}" ${String(v) === String(selected ?? '') ? raw('selected') : ''}>${l}</option>`)

export const badge = (kind: 'ok' | 'bad' | 'wait' | 'off', label: string) => html`<span class="badge ${kind}">${label}</span>`

export const empty = (title: string, help: string, action?: Raw) =>
  html`<div class="empty"><h2>${title}</h2><p>${help}</p>${action ?? ''}</div>`

export const pager = (base: URLSearchParams, pageNo: number, more: boolean) => {
  if (pageNo === 1 && !more) return ''
  const to = (n: number) => { const p = new URLSearchParams(base); p.set('page', String(n)); return `?${p}` }
  return html`<nav class="pager" aria-label="Pages">${pageNo > 1 ? html`<a class="btn quiet" href="${to(pageNo - 1)}">Précédents</a>` : ''}
    ${more ? html`<a class="btn quiet" href="${to(pageNo + 1)}">Suivants</a>` : ''}</nav>`
}
