// Ventes du vendeur gardées sur le téléphone jusqu'à leur arrivée sur la plateforme. Aucun accès au réseau ici : voir vendor.tsx.
export interface Stock { id: number; code: string; plan_id: number; plan: string; price: number; duration_s: number; everywhere: boolean; router_id: number; router: string; host: string | null; n: number }
export interface Sold { id: number; code: string; plan: string; price: number; duration_s: number; router: string; host: string | null; timezone: string; status: string; ready: boolean; handed_at: string | null; activated_at: string | null; expires_at: string | null }

export interface Pending {
  /** Répété à chaque renvoi : la plateforme n'enregistre l'ordre qu'une fois. */
  key: string
  kind: 'sell' | 'cancel'
  ticket: Sold
  at: number
  /** Heure de la confirmation par la plateforme. */
  sent?: number
  /** Refus définitif, à montrer au vendeur. */
  refused?: string
}
export interface Group { id: string; plan: string; price: number; duration_s: number; router: string; left: number; next: Stock | undefined }

const groupOf = (s: Stock) => `${s.plan_id}/${s.price}/${s.duration_s}/${s.router_id}`

/** Tickets à vendre, sans ceux que ce téléphone a déjà remis. */
export function groups(stock: Stock[], pending: Pending[]): Group[] {
  const gone = new Set(pending.map((p) => p.ticket.id))
  const out = new Map<string, Group>()
  for (const s of stock) {
    const id = groupOf(s)
    let g = out.get(id)
    if (!g) out.set(id, g = { id, plan: s.plan, price: s.price, duration_s: s.duration_s, router: s.router, left: s.n, next: undefined })
    if (gone.has(s.id)) g.left--
    else g.next ??= s
  }
  return [...out.values()].filter((g) => g.next)
}

/** Dernières ventes : celles de ce téléphone d'abord, puis celles que la plateforme connaît. */
export function history(known: Sold[], pending: Pending[]): (Sold & { waiting?: boolean })[] {
  const cancelled = new Set(pending.filter((p) => p.kind === 'cancel').map((p) => p.ticket.id))
  const ids = new Set(known.map((t) => t.id))
  const own = pending.filter((p) => p.kind === 'sell' && !p.refused && !ids.has(p.ticket.id)).reverse()
  return [...own.map((p) => ({ ...p.ticket, waiting: !p.sent })), ...known].filter((t) => !cancelled.has(t.id))
}

export const asSold = (s: Stock, timezone: string, at: number): Sold =>
  ({ id: s.id, code: s.code, plan: s.plan, price: s.price, duration_s: s.duration_s, router: s.router, host: s.host, timezone, status: 'new', ready: true, handed_at: new Date(at).toISOString(), activated_at: null, expires_at: null })

/** Ajoute un ordre. Reprendre un ticket remplace sa vente encore en attente. */
export const add = (pending: Pending[], p: Pending) => [...pending.filter((x) => x.ticket.id !== p.ticket.id), p]

/** Après une lecture commencée à `since` : la plateforme sait déjà tout ce qui était confirmé avant. */
export const settle = (pending: Pending[], since: number) => pending.filter((p) => !p.sent || p.sent >= since)
