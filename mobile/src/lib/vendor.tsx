import { siteOf } from './address'
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppState } from 'react-native'
import { ApiError, newKey } from './api'
import type { Unit } from './format'
import { add, asSold, groups, history, settle, type Group, type Pending, type Sold, type Stock } from './pending'
import { useSession } from './session'
import { CACHE, load, save } from './storage'

export interface Org extends Unit { name: string; phone: string; timezone: string; country: string; demo: boolean; suspended: boolean; unpaid: boolean; left_d: number | null }
export interface VendorRow {
  id: number; name: string; phone: string; commission_pct: number; debt: number; sold: number; sold_n: number; commission: number; paid: number; stock: number; stock_n: number
  suspended: boolean; archived: boolean; access: boolean; can_create: boolean; daily_limit: number | null; credit_limit: number | null
}
interface Payload {
  org: Org; vendor: VendorRow; stock: Stock[]; plans: { id: number; name: string; price: number; duration_s: number }[]; routers: { id: number; name: string }[]
  created_today: number; history: Sold[]; sales: { today: number; today_n: number; this_month: number }; payments: { id: number; amount: number; note: string; created_at: string }[]
}
interface Value {
  data: Payload | undefined; at: number; error: ApiError | null; busy: boolean
  groups: Group[]; history: (Sold & { waiting?: boolean })[]; waiting: number; refused: Pending[]
  refresh: () => Promise<void>
  sell: (group: Group) => Promise<number>
  cancel: (ticket: Sold) => Promise<void>
  forget: (key: string) => void
}

const Context = createContext<Value>(null as never)
export const useVendor = () => use(Context)
const PATH = '/api/v1/vendeur'
/** Hors du cache : ces ventes survivent à une déconnexion, jusqu'au retour du même vendeur, par le site ou par l'API. */
const box = (server: string, vendor: number) => `ventes:${siteOf(server)}:${vendor}`

export function VendorProvider({ children }: { children: ReactNode }) {
  const { api, session } = useSession()
  const server = session!.server
  const [state, setState] = useState<{ data?: Payload; at: number; error: ApiError | null }>({ at: 0, error: null })
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending[]>([])
  // La file fait foi ici ; l'état React n'en est que la copie affichée.
  const queue = useRef<{ box: string; list: Pending[] } | null>(null)
  const line = useRef<Promise<unknown>>(Promise.resolve())

  const open = useCallback(async (vendor: number) => {
    const name = box(server, vendor)
    if (queue.current?.box === name) return
    const list = await load<Pending[]>(name) ?? []
    if (queue.current?.box === name) return
    queue.current = { box: name, list }
    setPending(list)
  }, [server])

  const change = useCallback(async (fn: (list: Pending[]) => Pending[]) => {
    const q = queue.current
    if (!q) throw new Error('Données du vendeur pas encore lues.')
    q.list = fn(q.list)
    setPending(q.list)
    await save(q.box, q.list)
  }, [])

  /** Envoie un ordre. Vrai s'il est réglé, accepté ou refusé ; faux s'il faut réessayer plus tard. */
  const push = useCallback(async (p: Pending, timeout: number): Promise<boolean> => {
    const mark = (m: Partial<Pending>) => change((l) => l.map((x) => (x.key === p.key ? { ...x, ...m } : x)))
    const now = queue.current?.list.find((x) => x.key === p.key)
    if (!now || now.sent || now.refused) return true
    try {
      if (p.kind === 'sell') await api('/vendeur/vendre', { form: { ticket: String(p.ticket.id), at: String(p.at) }, key: p.key, timeout })
      else await api(`/vendeur/tickets/${p.ticket.id}/annuler`, { form: {}, key: p.key, timeout })
      await mark({ sent: Date.now() })
      return true
    } catch (e) {
      const err = e as ApiError
      if (err.retry || err.status === 401) return false
      await mark({ refused: err.message })
      return true
    }
  }, [api, change])

  /** Un seul envoi à la fois, dans l'ordre. */
  const inLine = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = line.current.then(fn, fn)
    line.current = next.catch(() => {})
    return next
  }, [])

  const flush = useCallback(() => inLine(async () => {
    for (;;) {
      const p = queue.current?.list.find((x) => !x.sent && !x.refused)
      if (!p || !await push(p, 10000)) return
    }
  }), [inLine, push])

  const refresh = useCallback(async () => {
    setBusy(true)
    try {
      await flush()
      const since = Date.now()
      const data = await api<Payload>(PATH)
      await open(data.vendor.id)
      await change((l) => settle(l, since))
      setState({ data, at: Date.now(), error: null })
      await save(CACHE + PATH, { data, at: Date.now() })
      // Après une reconnexion, la file de ce vendeur vient seulement d'être retrouvée.
      await flush()
    } catch (e) {
      if (e instanceof ApiError) setState((s) => ({ ...s, error: e }))
    } finally {
      setBusy(false)
    }
  }, [api, change, flush, open])

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    let live = true
    void (async () => {
      const old = await load<{ data: Payload; at: number }>(CACHE + PATH)
      if (old) { await open(old.data.vendor.id); if (live) setState((s) => (s.data ? s : { ...old, error: s.error })) }
      if (!live) return
      await refresh()
      if (live) timer = setInterval(() => { if (AppState.currentState === 'active') void refresh() }, 20000)
    })()
    const back = AppState.addEventListener('change', (s) => { if (s === 'active') void refresh() })
    return () => { live = false; clearInterval(timer); back.remove() }
  }, [open, refresh])

  /** Le vendeur a un client devant lui : il n'attend jamais plus de quelques secondes. */
  const soon = useCallback((p: Pending) => Promise.race([inLine(() => push(p, 6000)), new Promise<false>((r) => { setTimeout(() => r(false), 7000) })]), [inLine, push])

  const sell = useCallback(async (group: Group) => {
    const { stock, org } = state.data!
    for (;;) {
      const next = groups(stock, queue.current!.list).find((x) => x.id === group.id)?.next
      if (!next) throw new Error('Il n’y a plus de ticket de ce type sur ce téléphone.')
      const at = Date.now()
      const p: Pending = { key: newKey(), kind: 'sell', ticket: asSold(next, org.timezone, at), at }
      // Écrit sur le téléphone avant tout envoi : une coupure ne fait pas perdre la vente.
      await change((l) => add(l, p))
      const settled = await soon(p)
      if (!settled || !queue.current!.list.find((x) => x.key === p.key)?.refused) return p.ticket.id
      // Déjà remis depuis un autre téléphone, et le client n'a pas encore vu le code : on prend le suivant.
      // Ce ticket reste écarté jusqu'à la prochaine lecture du stock.
      await change((l) => l.map((x) => (x.key === p.key ? { ...x, kind: 'cancel', refused: undefined, sent: Date.now() } : x)))
    }
  }, [change, soon, state.data])

  const cancel = useCallback(async (ticket: Sold) => {
    const p: Pending = { key: newKey(), kind: 'cancel', ticket, at: Date.now() }
    await change((l) => add(l, p))
    await soon(p)
  }, [change, soon])

  const forget = useCallback((key: string) => { void change((l) => l.filter((p) => p.key !== key)) }, [change])

  const value = useMemo<Value>(() => ({
    ...state, data: state.data, busy, refresh, sell, cancel, forget,
    groups: groups(state.data?.stock ?? [], pending), history: history(state.data?.history ?? [], pending),
    waiting: pending.filter((p) => !p.sent && !p.refused).length, refused: pending.filter((p) => p.refused),
  }), [state, busy, refresh, sell, cancel, forget, pending])
  return <Context value={value}>{children}</Context>
}
