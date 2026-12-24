import type { Row } from './db.ts'

/** Durée RouterOS (« 1d », « 4w2d », « 12h30m », « 01:30:00 ») en secondes. */
export function rosSeconds(s: string): number {
  const clock = /(\d+):(\d+):(\d+)$/.exec(s)
  let total = clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : 0
  for (const [, n, u] of s.replace(/\d+:\d+:\d+$/, '').matchAll(/(\d+)([wdhms])/g)) {
    total += Number(n) * { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[u as 'w']
  }
  return total
}

/** « 512k/2M ... » : envoi puis réception du client, en kbit/s. */
export function rosRate(s: string): [up: number, down: number] | null {
  const m = /^(\d+)([kM]?)\/(\d+)([kM]?)/.exec(s)
  if (!m) return null
  const kbps = (n: string, u: string) => Math.max(64, Math.round(Number(n) * ({ k: 1, M: 1000 }[u] ?? 0.001)))
  return [kbps(m[1]!, m[2]!), kbps(m[3]!, m[4]!)]
}

/** Informations que MikhMon range en tête du script on-login : ,mode,prix,validité,prix de vente,,verrou, */
export function mikhmonMeta(meta: string): { price: number; seconds: number; lock: boolean } | null {
  const f = meta.split(',')
  if (f.length < 7) return null
  return { price: Number(f[4]) || Number(f[2]) || 0, seconds: rosSeconds(f[3] ?? ''), lock: /^enable$/i.test(f[6] ?? '') }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Une fois le ticket commencé, MikhMon écrit sa date de fin en commentaire, à l'heure du routeur. */
export function expiryIn(comment: string): string | null {
  let m = /^([a-z]{3})\/(\d\d)\/(\d{4}) (\d\d:\d\d:\d\d)/i.exec(comment)
  if (m) {
    const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1
    return month ? `${m[3]}-${String(month).padStart(2, '0')}-${m[2]} ${m[4]}` : null
  }
  m = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/.exec(comment)
  return m ? m[1]! : null
}

/** Codes que la page de connexion et les scripts savent traiter. */
export const importable = (u: Row) => /^[\w.@+-]{1,64}$/.test(u.name) && /^[^|\s"\\$;]{0,64}$/.test(u.password)

export type Kind = 'new' | 'active' | 'skip'
export function kindOf(u: Row): Kind {
  if (!importable(u)) return 'skip'
  if (expiryIn(u.comment)) return 'active'
  return u.uptime_s > 0 || u.disabled ? 'skip' : 'new'
}
