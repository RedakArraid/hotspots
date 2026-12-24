import { config } from '../config.ts'
import type { Account, PayState, Provider } from './provider.ts'

// https://paystack.com/docs/api/transaction/ : les montants sont toujours multipliés par 100, même en francs CFA.
async function call(a: Account, path: string, body?: object): Promise<{ status: number; json: any }> {
  const res = await fetch(config.paystackApi + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) }
}

export const paystack: Provider = {
  name: 'Paystack',
  async start(a, r) {
    const { status, json } = await call(a, '/transaction/initialize', {
      amount: String(Math.round(r.amount / 10 ** r.decimals * 100)), currency: r.currency, reference: r.id, callback_url: r.returnUrl,
      // Paystack exige une adresse. Le client n'en donne pas : celle-ci ne reçoit rien.
      email: `achat-${r.id}@${new URL(config.publicUrl).hostname.replace(/^[^.]*$/, 'exemple.com')}`,
    })
    if (typeof json?.data?.authorization_url !== 'string') throw new Error(`Paystack a refusé (${status}) : ${json?.message ?? 'sans explication'}`)
    return json.data.authorization_url
  },
  async check(a, id, decimals): Promise<PayState> {
    const { status, json } = await call(a, `/transaction/verify/${id}`)
    if (status === 400 || status === 404) return { state: 'unknown' }
    if (status !== 200) throw new Error(`Paystack a répondu ${status}`)
    const t = json.data
    if (t?.reference !== id) throw new Error('réponse Paystack inattendue')
    if (t.status === 'success') {
      const phone = String(t.authorization?.mobile_money_number ?? t.customer?.phone ?? '')
      return { state: 'paid', amount: Math.round(Number(t.amount) / 100 * 10 ** decimals), currency: String(t.currency), last4: /\d{4}$/.exec(phone)?.[0] ?? null, ref: t.id ? String(t.id) : null }
    }
    if (t.status === 'failed' || t.status === 'reversed') return { state: 'failed', detail: String(t.gateway_response || 'Paiement refusé') }
    // « abandoned » veut seulement dire que la page est ouverte et pas encore payée.
    return { state: t.status === 'abandoned' ? 'unknown' : 'pending' }
  },
  async verify(a) {
    // Une même adresse sert aux deux modes : le début de la clé dit lequel.
    if (!a.token.startsWith(a.live ? 'sk_live_' : 'sk_test_')) return false
    const { status } = await call(a, '/transaction?perPage=1')
    if (status === 401 || status === 403) return false
    if (status >= 500) throw new Error(`Paystack a répondu ${status}`)
    return true
  },
}
