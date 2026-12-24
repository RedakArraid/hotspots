import { log, notify, notifyTeam } from './audit.ts'
import { config } from './config.ts'
import { countries } from './countries.ts'
import { many, one, pool, run, tx, type Db, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { day, money, plural } from './format.ts'
import { account, judge, providers, providersFor, type Verdict } from './payments.ts'

export const PERIODS = [1, 3, 6, 12]

export const platform = async (db: Db = pool): Promise<Row> => (await one(db, 'select * from platform'))!
export const priceFor = (currency: string) => one(pool, 'select * from prices where currency = $1', currency)

/** L'abonnement se paie en ligne si un prix existe et si le prestataire de la plateforme sert ce pays. */
export const payableOnline = (p: Row, country: string) => !!p.pay_provider && (p.pay_live || config.testPayments) && providersFor(country).includes(p.pay_provider)

export const billAmount = (price: Row, routers: number, months: number) =>
  price.per_router * routers * (months - (months === 12 ? price.free_months : 0))

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
/** Le 31 janvier plus un mois donne le dernier jour de février. */
export function addMonths(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number) as [number, number, number]
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 + n, Math.min(dd, last))).toISOString().slice(0, 10)
}

/**
 * Nouvelle date de fin. Les jours restants sont gardés. Si le nombre de routeurs change,
 * ils sont convertis à valeur égale : 20 jours pour 1 routeur valent 10 jours pour 2.
 */
export function newEnd(org: Row, routers: number, months: number, today: string): string {
  let left = org.paid_until ? Math.max(0, Math.round((Date.parse(org.paid_until) - Date.parse(today)) / 86400000)) : 0
  if (org.billed) left = Math.floor(left * org.max_routers / routers)
  return addMonths(addDays(today, left), months)
}

export const today = () => new Date().toISOString().slice(0, 10)

export async function startBill(org: Row, routers: number, months: number): Promise<string> {
  const [p, price] = await Promise.all([platform(), priceFor(org.currency)])
  if (!price || !payableOnline(p, org.country)) throw new UserError('Le paiement en ligne de l’abonnement n’est pas encore ouvert. Écrivez à l’équipe depuis la page Aide.')
  const provider = providers[p.pay_provider]!
  const b = (await one(pool, `insert into bills (org_id, routers, months, provider, live, amount, currency) values ($1, $2, $3, $4, $5, $6, $7) returning *`,
    org.id, routers, months, p.pay_provider, p.pay_live, billAmount(price, routers, months), org.currency))!
  try {
    return await provider.start(account(p), {
      id: b.id, amount: b.amount, currency: b.currency, decimals: org.decimals, countryIso3: countries[org.country]!.iso3,
      label: `Abonnement ${config.appName}`, returnUrl: `${config.publicUrl}/app/abonnement/${b.id}`,
    })
  } catch (e) {
    await run(pool, `update bills set status = 'failed', detail = $2 where id = $1`, b.id, String((e as Error).message).slice(0, 300))
    console.error('Abonnement non démarré :', (e as Error).message)
    throw new UserError('Le service de paiement ne répond pas. Aucun montant n’a été débité. Réessayez dans un instant.', 502)
  }
}

/** Même prudence que pour un ticket : seul le prestataire dit si l'argent est arrivé. */
export async function refreshBill(id: string, minAgeS = 0): Promise<Row | undefined> {
  const b = await one(pool, `update bills set checked_at = now()
    where id = $1 and status <> 'paid' and (checked_at is null or checked_at <= now() - make_interval(secs => $2)) returning *`, id, minAgeS)
  if (!b) return one(pool, 'select * from bills where id = $1', id)
  const provider = providers[b.provider]
  if (!provider) return b
  const org0 = (await one(pool, 'select decimals from orgs where id = $1', b.org_id))!
  const state = await provider.check({ ...account(await platform()), live: b.live }, id, org0.decimals)
  return tx(async (db) => {
    const org = (await one(db, 'select * from orgs where id = $1 for update', b.org_id))!
    const cur = (await one(db, 'select * from bills where id = $1 for update', id))!
    if (cur.status === 'paid') return cur
    const v: Verdict = judge(state, cur)
    if (v.status === 'pending') return cur
    if (v.status !== 'paid') {
      if (v.status === 'review' && cur.status !== 'review') await notifyTeam(db, 'Abonnement à vérifier', `⚠️ Paiement d’abonnement à vérifier pour « ${org.name} » : ${v.detail}`)
      return one(db, 'update bills set status = $2, detail = $3 where id = $1 returning *', id, v.status, v.detail)
    }
    // Un compte sans limite le reste : l'équipe l'a voulu ainsi.
    const until = org.paid_until && newEnd(org, cur.routers, cur.months, today())
    await run(db, 'update orgs set paid_until = $2, max_routers = $3, billed = true, reminded = null where id = $1', org.id, until, cur.routers)
    await log(db, org.id, 'Plateforme', `Abonnement payé : ${plural(cur.routers, 'routeur')}, ${cur.months} mois, ${money(cur.amount, org as any)}${until ? `, jusqu’au ${day(until, 'UTC')}` : ''}.`)
    if (until) await notify(db, org.id, `✅ Abonnement payé. Il court jusqu’au ${day(until, 'UTC')} pour ${plural(cur.routers, 'routeur')}. Merci !`, 'Abonnement payé')
    const days = (await platform(db)).referral_days
    if (days && org.referred_by && !org.referral_paid) {
      await run(db, 'update orgs set referral_paid = true where id = $1', org.id)
      const sponsor = await one(db, `update orgs set paid_until = greatest(paid_until, current_date) + $2::int, reminded = null where id = $1 and paid_until is not null returning id`, org.referred_by, days)
      if (sponsor) await notify(db, sponsor.id, `🎁 « ${org.name} » s’est abonné grâce à vous : ${plural(days, 'jour')} d’abonnement en plus.`)
    }
    await notifyTeam(db, 'Abonnement payé', `💰 « ${org.name} » a payé ${money(cur.amount, org as any)} : ${plural(cur.routers, 'routeur')}, ${cur.months} mois.`)
    return one(db, `update bills set status = 'paid', detail = null, paid_at = now(), provider_ref = $2, paid_until = $3 where id = $1 returning *`, id, state.state === 'paid' ? state.ref : null, until)
  })
}

/** Rappels 7, 3 et 1 jours avant la fin, puis une fois après. Envoyés en journée, chez le gérant. */
export async function remind(db: Db): Promise<number> {
  const due = await many(db, `select o.*, paid_until - current_date as left_d from orgs o
    where paid_until between current_date - 3 and current_date + 7 and not suspended
      and extract(hour from now() at time zone timezone) between 8 and 19 for update skip locked`)
  let sent = 0
  for (const o of due) {
    const step = o.left_d < 0 ? 'fin' : o.left_d <= 1 ? '1' : o.left_d <= 3 ? '3' : '7'
    const key = `${o.paid_until}:${step}`
    if (o.reminded === key) continue
    await run(db, 'update orgs set reminded = $2 where id = $1', o.id, key)
    const link = `${config.publicUrl}/app/abonnement`
    const text = o.left_d < 0
      ? `🔔 Votre abonnement est terminé depuis le ${day(o.paid_until, 'UTC')}. Vos tickets déjà créés fonctionnent toujours, mais la création de tickets et la vente en ligne sont arrêtées. Renouveler : ${link}`
      : `🔔 Votre abonnement se termine ${o.left_d === 0 ? 'ce soir' : o.left_d === 1 ? 'demain soir' : `dans ${o.left_d} jours`}. Renouvelez-le pour continuer à créer des tickets et à vendre en ligne : ${link}`
    await notify(db, o.id, text, o.left_d < 0 ? 'Votre abonnement est terminé' : 'Votre abonnement se termine bientôt')
    sent++
  }
  return sent
}
