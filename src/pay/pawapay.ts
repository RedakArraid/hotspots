import { config } from '../config.ts'
import type { Account, PayRequest, PayState, Provider } from './provider.ts'

// API marchande v2 : https://docs.pawapay.io/v2/docs/payment_page
async function call(a: Account, path: string, body?: object): Promise<{ status: number; json: any }> {
  const res = await fetch((a.live ? config.pawapayApi.live : config.pawapayApi.sandbox) + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${a.token}`, ...(body && { 'content-type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) }
}

const reason = (j: any) => String(j?.failureReason?.failureMessage || j?.failureReason?.failureCode || '')

export const pawapay: Provider = {
  name: 'pawaPay',

  async start(a: Account, r: PayRequest) {
    const { status, json } = await call(a, '/v2/paymentpage', {
      depositId: r.id,
      returnUrl: r.returnUrl,
      amountDetails: { amount: String(r.amount / 10 ** r.decimals), currency: r.currency },
      country: r.countryIso3,
      language: 'FR',
      reason: r.label.slice(0, 50),
    })
    if (typeof json.redirectUrl !== 'string') throw new Error(`pawaPay a refusé (${status}) : ${reason(json) || 'sans explication'}`)
    return json.redirectUrl
  },

  async check(a: Account, id: string, decimals: number): Promise<PayState> {
    const { status, json } = await call(a, `/v2/deposits/${id}`)
    if (status !== 200) throw new Error(`pawaPay a répondu ${status}`)
    if (json.status === 'NOT_FOUND') return { state: 'unknown' }
    const d = json.data
    if (json.status !== 'FOUND' || d?.depositId !== id) throw new Error('réponse pawaPay inattendue')
    if (d.status === 'COMPLETED') {
      const phone = String(d.payer?.accountDetails?.phoneNumber ?? '')
      return {
        state: 'paid',
        amount: Math.round(Number(d.amount) * 10 ** decimals),
        currency: String(d.currency),
        last4: /\d{4}$/.exec(phone)?.[0] ?? null,
        ref: d.providerTransactionId ? String(d.providerTransactionId) : null,
      }
    }
    if (d.status === 'FAILED') return { state: 'failed', detail: reason(d) || 'Paiement refusé' }
    return { state: 'pending' }
  },

  async verify(a: Account) {
    const { status } = await call(a, '/v2/deposits/00000000-0000-4000-8000-000000000000')
    if (status === 401 || status === 403) return false
    if (status >= 500) throw new Error(`pawaPay a répondu ${status}`)
    return true
  },
}
