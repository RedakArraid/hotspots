import { notify } from './audit.ts'
import { config } from './config.ts'
import { closedUntil } from './closures.ts'
import { countries } from './countries.ts'
import { open } from './crypto.ts'
import { many, one, pool, run, tx, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { money } from './format.ts'
import { demo } from './pay/demo.ts'
import { fedapay } from './pay/fedapay.ts'
import { pawapay } from './pay/pawapay.ts'
import { paystack } from './pay/paystack.ts'
import type { Account, PayState, Provider } from './pay/provider.ts'
import { createPaidTicket, giveGift } from './tickets.ts'

export const providers: Record<string, Provider> = { pawapay, fedapay, paystack, ...(config.testPayments && { demo }) }

export function providersFor(country: string): string[] {
  return [...(countries[country]?.providers ?? []), 'demo'].filter((p) => providers[p])
}

export const account = (r: Row): Account => ({ token: r.pay_token_enc ? open(r.pay_token_enc) : '', live: r.pay_live })

/** Comptes marchands où ce client peut payer. Rien n'est vendu si le compte est suspendu ou son abonnement terminé, ni pendant une fermeture. */
export const payChoices = (org: Row, router: Row): Row[] =>
  org.suspended || org.unpaid || router.state !== 'online' || closedUntil(org, router.timezone) ? [] : org.pay.filter((a: Row) => providers[a.provider])

export type Verdict = { status: 'paid' | 'pending'; detail?: null } | { status: 'failed' | 'abandoned' | 'review'; detail: string | null }

/** Ce que la réponse du prestataire change pour un paiement ou un abonnement enregistré. */
export function judge(s: PayState, cur: Row): Verdict {
  const ageS = (Date.now() - cur.created_at.getTime()) / 1000
  if (s.state === 'failed') return { status: 'failed', detail: s.detail.slice(0, 300) }
  if (s.state === 'unknown') return ageS > 20 * 60 ? { status: 'abandoned', detail: null } : { status: 'pending' }
  if (s.state === 'pending') return ageS > 3 * 86400 ? { status: 'review', detail: 'Toujours en attente chez le prestataire' } : { status: 'pending' }
  if (s.amount !== cur.amount || s.currency !== cur.currency) {
    return { status: 'review', detail: `Reçu ${s.amount} ${s.currency} au lieu de ${cur.amount} ${cur.currency}` }
  }
  return { status: 'paid' }
}

export async function startPayment(org: Row, router: Row, plan: Row, mac: string | null, pay: Row | undefined): Promise<string> {
  if (!pay) throw new UserError('L’achat en ligne est momentanément indisponible ici.')
  const p = (await one(pool, `insert into payments (org_id, router_id, plan_id, provider, live, amount, currency, mac)
    values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
  org.id, router.id, plan.id, pay.provider, pay.pay_live, plan.price, org.currency, mac))!
  try {
    return await providers[pay.provider]!.start(account(pay), {
      id: p.id, amount: plan.price, currency: org.currency, decimals: org.decimals,
      countryIso3: countries[org.country]!.iso3, label: `Wi-Fi ${plan.name}`, returnUrl: `${config.publicUrl}/achat/${p.id}`,
    })
  } catch (e) {
    await run(pool, `update payments set status = 'failed', detail = $2 where id = $1`, p.id, String((e as Error).message).slice(0, 300))
    console.error('Paiement non démarré :', (e as Error).message)
    throw new UserError('Le service de paiement ne répond pas. Aucun montant n’a été débité. Réessayez dans un instant.', 502)
  }
}

/**
 * Demande l'état réel au prestataire, puis crée le ticket si l'argent est arrivé.
 * Ni le retour du client, ni la notification reçue ne sont crus sur parole.
 */
export async function refreshPayment(id: string, minAgeS = 0): Promise<Row | undefined> {
  // Réserver la vérification évite que plusieurs pages ouvertes interrogent le prestataire en même temps.
  const p = await one(pool, `update payments set checked_at = now()
    where id = $1 and status <> 'paid' and (checked_at is null or checked_at <= now() - make_interval(secs => $2)) returning *`, id, minAgeS)
  if (!p) return one(pool, 'select * from payments where id = $1', id)
  const org = (await one(pool, 'select * from orgs where id = $1', p.org_id))!
  const provider = providers[p.provider]
  const merchant = await one(pool, 'select * from pay_accounts where org_id = $1 and provider = $2', p.org_id, p.provider)
  if (!provider || !merchant) return p
  const s = await provider.check({ ...account(merchant), live: p.live }, id, org.decimals)

  return tx(async (db) => {
    const cur = (await one(db, 'select * from payments where id = $1 for update', id))!
    if (cur.status === 'paid') return cur
    const v = judge(s, cur)
    if (v.status === 'pending') return cur
    if (v.status !== 'paid' || s.state !== 'paid') {
      if (v.status === 'review' && cur.status !== 'review') await notify(db, org.id, '⚠️ Un paiement en ligne est à vérifier. Voir la page Vente en ligne.')
      return (await one(db, 'update payments set status = $2, detail = $3 where id = $1 returning *', id, v.status, v.detail ?? null))!
    }
    const paid = (await one(db, `update payments set status = 'paid', detail = null, paid_at = now(), payer_last4 = $2, provider_ref = $3
      where id = $1 returning *`, id, s.last4, s.ref))!
    await createPaidTicket(db, paid)
    const gift = await giveGift(db, org, paid)
    const info = (await one(db, 'select r.name router, p.name plan from routers r, plans p where r.id = $1 and p.id = $2', paid.router_id, paid.plan_id))!
    await notify(db, org.id, `💳 Vente en ligne : ${info.plan}, ${money(paid.amount, org as any)}, sur ${info.router}.${gift ? ' Un ticket de fidélité a été offert.' : ''}`, undefined, 'sale')
    return paid
  })
}

/** Rattrape les paiements dont le client a fermé la page et dont la notification s'est perdue. */
export async function recheckPayments(table: 'payments' | 'bills' = 'payments', refresh: (id: string) => Promise<unknown> = refreshPayment): Promise<void> {
  const due = await many(pool, `select id from ${table} where created_at < now() - interval '1 minute' and (
      (status = 'pending' and coalesce(checked_at, created_at) < now() - least(interval '1 hour', greatest(interval '1 minute', (now() - created_at) / 5)))
      or (status = 'abandoned' and created_at > now() - interval '1 day' and checked_at < now() - interval '2 hours'))
    order by checked_at nulls first limit 30`)
  for (const { id } of due) {
    await refresh(id).catch((e) => console.error(`Vérification du paiement ${id} :`, e.message))
  }
}
