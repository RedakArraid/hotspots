// Mêmes textes que le site (src/format.ts et src/share.ts à la racine), calculés sur le téléphone pour marcher sans réseau.
const SYMBOL: Record<string, string> = { XOF: 'F', XAF: 'F', EUR: '€' }
export interface Unit { currency: string; decimals: number }

const group = (n: number) => String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')

export function money(amount: number, u: Unit): string {
  const unit = 10 ** u.decimals
  const abs = Math.abs(amount)
  const cents = abs % unit
  return `${amount < 0 ? '-' : ''}${group(abs / unit)}${cents ? `,${String(cents).padStart(u.decimals, '0')}` : ''}\u00a0${SYMBOL[u.currency] ?? u.currency}`
}

export const FOREVER = 315_360_000

export function duration(s: number): string {
  if (s >= FOREVER) return 'Sans limite de temps'
  if (s % 86400 === 0) return s === 86400 ? '24 heures' : `${s / 86400} jours`
  if (s % 3600 === 0) return s === 3600 ? '1 heure' : `${s / 3600} heures`
  if (s > 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  return `${Math.max(1, Math.floor(s / 60))} min`
}

/** « Journée · 24 heures », ou seulement « 2 heures » quand le forfait porte le nom de sa durée. */
export const planLine = (plan: string, s: number) => (plan === duration(s) ? plan : `${plan} · ${duration(s)}`)

export function roughly(s: number): string {
  if (s < 60) return 'moins d’une minute'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  const d = Math.floor(s / 86400)
  return `${d} jour${d > 1 ? 's' : ''}`
}

export const volume = (bytes: number) =>
  bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1).replace('.', ',')} Go` : `${Math.round(bytes / 1048576)} Mo`

export const plural = (n: number, one: string, many = `${one}s`) => `${group(n)} ${Math.abs(n) < 2 ? one : many}`

type Moment = string | number | Date | null | undefined
const formats = new Map<string, Intl.DateTimeFormat>()
function show(d: Moment, tz: string | undefined, o: Intl.DateTimeFormatOptions): string {
  if (!d) return ''
  const key = `${tz}${JSON.stringify(o)}`
  let f = formats.get(key)
  if (!f) formats.set(key, f = new Intl.DateTimeFormat('fr-FR', { ...o, timeZone: tz }))
  return f.format(new Date(d))
}
export const when = (d: Moment, tz?: string) => show(d, tz, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const dayLabel = (day: string, o: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' }) => show(`${day}T12:00:00Z`, 'UTC', o)
/** Jour AAAA-MM-JJ dans un fuseau, décalé de `back` jours. */
export function isoDay(tz: string, back = 0): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]))
  const d = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) - back))
  return d.toISOString().slice(0, 10)
}

export const whatsapp = (text: string, phone = '') => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`
export const loginLink = (host: string | null, code: string) => host && `http://${host}/login?wz=${encodeURIComponent(code)}`
export function ticketMessage(org: string, t: { code: string; duration_s: number; host: string | null; password?: string | null }): string {
  const link = !t.password && loginLink(t.host, t.code)
  return [`${org} : votre ticket Wi-Fi`, `Code : ${t.code}`, t.password && `Mot de passe : ${t.password}`,
    `Durée : ${duration(t.duration_s)}, à partir de la première connexion`, link && `Connectez-vous au Wi-Fi, puis ouvrez ${link}`].filter(Boolean).join('\n')
}
