import { config } from '../config.ts'
import type { Account, PayState, Provider } from './provider.ts'

// https://docs.fedapay.com : une transaction, puis un lien de paiement. merchant_reference porte notre numéro.
async function call(a: Account, path: string, body?: object): Promise<{ status: number; json: any }> {
  const res = await fetch((a.live ? config.fedapayApi.live : config.fedapayApi.sandbox) + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) }
}
/** Selon la version, la réponse est rangée sous « v1/transaction » ou donnée telle quelle. */
const inner = (j: any) => j?.['v1/transaction'] ?? j

const CLOSED: Record<string, string> = { declined: 'Paiement refusé', canceled: 'Paiement annulé', refunded: 'Paiement remboursé', expired: 'Demande expirée' }

export const fedapay: Provider = {
  name: 'FedaPay',
  async start(a, r) {
    const made = await call(a, '/v1/transactions', { description: r.label, amount: r.amount / 10 ** r.decimals, currency: { iso: r.currency }, callback_url: r.returnUrl, merchant_reference: r.id })
    const t = inner(made.json)
    if (!t?.id) throw new Error(`FedaPay a refusé (${made.status}) : ${made.json?.message ?? 'sans explication'}`)
    const link = await call(a, `/v1/transactions/${t.id}/token`, {})
    if (typeof link.json?.url !== 'string') throw new Error(`FedaPay n’a pas donné de lien (${link.status})`)
    return link.json.url
  },
  async check(a, id, decimals): Promise<PayState> {
    const { status, json } = await call(a, `/v1/transactions/merchant/${id}`)
    if (status === 404) return { state: 'unknown' }
    if (status !== 200) throw new Error(`FedaPay a répondu ${status}`)
    const t = inner(json)
    if (t?.merchant_reference !== id) throw new Error('réponse FedaPay inattendue')
    if (t.status === 'approved' || t.status === 'transferred') {
      const phone = String(t.payment_method?.number ?? t.customer?.phone_number?.number ?? '')
      return {
        state: 'paid', amount: Math.round(Number(t.amount) * 10 ** decimals),
        // La devise peut n'être donnée que par son numéro : le compte n'en a alors qu'une seule possible.
        currency: String(t.currency?.iso ?? (/^GN/i.test(String(t.currency_iso)) ? 'GNF' : t.currency_iso ?? 'XOF')),
        last4: /\d{4}$/.exec(phone)?.[0] ?? null, ref: t.reference ? String(t.reference) : null,
      }
    }
    if (CLOSED[t.status]) return { state: 'failed', detail: CLOSED[t.status]! }
    return { state: Date.now() - Date.parse(t.created_at) > 20 * 60000 ? 'unknown' : 'pending' }
  },
  async verify(a) {
    const { status } = await call(a, '/v1/transactions/merchant/00000000-0000-4000-8000-000000000000')
    if (status === 401 || status === 403) return false
    if (status >= 500) throw new Error(`FedaPay a répondu ${status}`)
    return true
  },
}
