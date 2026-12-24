import { config } from '../config.ts'
import { one, pool } from '../db.ts'
import type { Provider } from './provider.ts'

/** Prestataire fictif, disponible seulement avec ALLOW_TEST_PAYMENTS=1. Ne débite rien. */
export const demoResults = new Map<string, 'paid' | 'failed'>()

export const demo: Provider = {
  name: 'Paiement fictif (essais)',
  async start(_a, r) { return `${config.publicUrl}/paiement-fictif/${r.id}` },
  async check(_a, id) {
    const result = demoResults.get(id)
    if (result === 'failed') return { state: 'failed', detail: 'Refusé pendant l’essai' }
    if (result !== 'paid') return { state: 'pending' }
    const p = (await one(pool, 'select amount, currency from payments where id = $1 union all select amount, currency from bills where id = $1', id))!
    return { state: 'paid', amount: p.amount, currency: p.currency, last4: '0000', ref: 'essai' }
  },
  async verify() { return true },
}
