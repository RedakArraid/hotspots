const SYMBOL: Record<string, string> = { XOF: 'F', XAF: 'F', EUR: '€' }

export interface MoneyUnit { currency: string; decimals: number }

export function money(amount: number, u: MoneyUnit): string {
  const n = (amount / 10 ** u.decimals).toLocaleString('fr-FR', {
    minimumFractionDigits: amount % 10 ** u.decimals ? u.decimals : 0,
    maximumFractionDigits: u.decimals,
  })
  return `${n} ${SYMBOL[u.currency] ?? u.currency}`
}

/** Durée enregistrée pour un forfait sans limite de temps : dix ans. */
export const FOREVER = 315_360_000

export function duration(s: number): string {
  if (s >= FOREVER) return 'Sans limite de temps'
  if (s % 86400 === 0) return s === 86400 ? '24 heures' : `${s / 86400} jours`
  if (s % 3600 === 0) return s === 3600 ? '1 heure' : `${s / 3600} heures`
  if (s > 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  return `${Math.max(1, Math.floor(s / 60))} min`
}

/** Durée approximative, pour une attente ou une coupure. */
export function roughly(s: number): string {
  if (s < 60) return 'moins d’une minute'
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  const d = Math.floor(s / 86400)
  return `${d} jour${d > 1 ? 's' : ''}`
}

export function speed(kbps: number): string {
  return kbps >= 1000 ? `${(kbps / 1000).toLocaleString('fr-FR')} Mbit/s` : `${kbps} kbit/s`
}

export function when(d: Date | string | null | undefined, tz: string): string {
  if (!d) return ''
  return new Date(d).toLocaleString('fr-FR', {
    timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
}

export function day(d: Date | string, tz: string): string {
  return new Date(d).toLocaleDateString('fr-FR', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' })
}

export const volume = (bytes: number) => bytes >= 1073741824 ? `${(bytes / 1073741824).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go`
  : `${(bytes / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: bytes < 10485760 ? 1 : 0 })} Mo`

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('fr-FR')} ${Math.abs(n) < 2 ? one : many}`
