import { log, notify } from './audit.ts'
import { config } from './config.ts'
import { countries } from './countries.ts'
import { open } from './crypto.ts'
import { many, one, pool, run, tx, type Db, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { money } from './format.ts'
import { demo } from './pay/demo.ts'
import { pawapay } from './pay/pawapay.ts'
import type { Account, Provider } from './pay/provider.ts'
import { createPaidTicket } from './tickets.ts'

export const providers: Record<string, Provider> = { pawapay, ...(config.testPayments && { demo }) }

export function providersFor(country: string): string[] {
  return [...(countries[country]?.providers ?? []), 'demo'].filter((p) => providers[p])
}

const account = (org: Row): Account => ({ token: org.pay_token_enc ? open(org.pay_token_enc) : '', live: org.pay_live })

export const PLATFORM_COMMISSION_PCT = 10

export const canSellOnline = (org: Row, router: Row) =>
  org.online_enabled && !org.suspended && router.state === 'online' &&
  (org.online_mode === 'platform' ? !!providers[org.pay_provider ?? (config.testPayments ? 'demo' : '')] : !!providers[org.pay_provider])

export async function platformBalance(db: Db, orgId: number) {
  const row = await one(db, `select
      coalesce((select count(*)::int from payments where org_id = $1 and status = 'paid' and provider = 'demo' or (org_id = $1 and status = 'paid')), 0) as paid_count,
      coalesce((select sum(amount)::bigint from payments where org_id = $1 and status = 'paid'), 0) as gross,
      coalesce((select sum(amount)::bigint from payout_requests where org_id = $1 and status in ('pending','paid','applied_to_credit')), 0) as claimed,
      coalesce((select sum(amount)::bigint from payout_requests where org_id = $1 and status in ('paid','applied_to_credit')), 0) as paid_out`, orgId)
  const gross = Number(row?.gross ?? 0)
  const commission = Math.round(gross * PLATFORM_COMMISSION_PCT / 100)
  const net = gross - commission
  const claimed = Number(row?.claimed ?? 0)
  const available = Math.max(0, net - claimed)
  return {
    paidCount: Number(row?.paid_count ?? 0),
    gross,
    commission,
    net,
    claimed,
    paidOut: Number(row?.paid_out ?? 0),
    available,
  }
}

export async function startPayment(org: Row, router: Row, plan: Row, mac: string | null): Promise<string> {
  if (!canSellOnline(org, router)) throw new UserError('L’achat en ligne est momentanément indisponible ici.')
  const providerName = org.online_mode === 'platform' ? (org.pay_provider && providers[org.pay_provider] ? org.pay_provider : 'demo') : org.pay_provider
  const p = (await one(pool, `insert into payments (org_id, router_id, plan_id, provider, live, amount, currency, mac)
    values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
  org.id, router.id, plan.id, providerName, org.pay_live, plan.price, org.currency, mac))!
  try {
    return await providers[providerName]!.start(account(org), {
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
  const p = await one(pool, `update payments set checked_at = now()
    where id = $1 and status <> 'paid' and (checked_at is null or checked_at <= now() - make_interval(secs => $2)) returning *`, id, minAgeS)
  if (!p) return one(pool, 'select * from payments where id = $1', id)
  const org = (await one(pool, 'select * from orgs where id = $1', p.org_id))!
  const provider = providers[p.provider]
  if (!provider) return p
  const s = await provider.check({ ...account(org), live: p.live }, id, org.decimals)

  return tx(async (db) => {
    const cur = (await one(db, 'select * from payments where id = $1 for update', id))!
    if (cur.status === 'paid') return cur
    const set = async (status: string, detail: string | null = null) =>
      (await one(db, 'update payments set status = $2, detail = $3 where id = $1 returning *', id, status, detail))!
    const ageS = (Date.now() - cur.created_at.getTime()) / 1000
    if (s.state === 'failed') return set('failed', s.detail.slice(0, 300))
    if (s.state === 'unknown') return ageS > 20 * 60 ? set('abandoned') : cur
    if (s.state === 'pending') return ageS > 3 * 86400 ? set('review', 'Toujours en attente chez le prestataire') : cur
    if (s.amount !== cur.amount || s.currency !== cur.currency) {
      if (cur.status !== 'review') await notify(db, org.id, '⚠️ Un paiement en ligne a un montant différent du prix du ticket. Voir la page Vente en ligne.', { kind: 'sale', title: 'Paiement à vérifier', link: '/app/en-ligne' })
      return set('review', `Reçu ${s.amount} ${s.currency} au lieu de ${cur.amount} ${cur.currency}`)
    }
    const paid = (await one(db, `update payments set status = 'paid', detail = null, paid_at = now(), payer_last4 = $2, provider_ref = $3
      where id = $1 returning *`, id, s.last4, s.ref))!
    await createPaidTicket(db, paid)

    // Programme de fidélité : tous les N achats avec la même MAC, notifier (et préparer un bonus).
    if (org.loyalty_enabled && paid.mac && org.loyalty_plan_id) {
      const nRow = await one(db, `select count(*)::int n from payments where org_id = $1 and mac = $2 and status = 'paid'`, org.id, paid.mac)
      const n = nRow?.n ?? 0
      if (n > 0 && n % org.loyalty_every === 0) {
        const bonusPlan = await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', org.loyalty_plan_id, org.id)
        if (bonusPlan) {
          await log(db, org.id, 'Fidélité', `Client ${paid.mac} a atteint ${n} achats : forfait « ${bonusPlan.name} » offert.`, { subject: paid.mac })
          await notify(db, org.id, `🎁 Fidélité : l’appareil ${paid.mac} vient d’atteindre ${n} achats (bonus : ${bonusPlan.name}).`, { kind: 'sale', title: 'Récompense fidélité', link: '/app/reglages#fidelite' })
        }
      }
    }

    const info = (await one(db, 'select r.name router, p.name plan from routers r, plans p where r.id = $1 and p.id = $2', paid.router_id, paid.plan_id))!
    await notify(db, org.id, `💳 Vente en ligne : ${info.plan}, ${money(paid.amount, org as any)}, sur ${info.router}.`, { kind: 'sale', title: 'Vente en ligne', link: '/app/en-ligne' })
    return paid
  })
}

/** Rattrape les paiements dont le client a fermé la page et dont la notification s'est perdue. */
export async function recheckPayments(): Promise<void> {
  const due = await many(pool, `select id from payments where created_at < now() - interval '1 minute' and (
      (status = 'pending' and coalesce(checked_at, created_at) < now() - least(interval '1 hour', greatest(interval '1 minute', (now() - created_at) / 5)))
      or (status = 'abandoned' and created_at > now() - interval '1 day' and checked_at < now() - interval '2 hours'))
    order by checked_at nulls first limit 30`)
  for (const { id } of due) {
    await refreshPayment(id).catch((e) => console.error(`Vérification du paiement ${id} :`, e.message))
  }
}
