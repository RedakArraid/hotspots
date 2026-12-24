import { ticketCode } from './crypto.ts'
import { many, one, run, type Db, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { FOREVER } from './format.ts'
import { pushFor, pushTickets, replaceTicket } from './ops.ts'

export const MAX_BATCH = 1000

/** Forme des codes. La longueur ne compte pas le préfixe. */
export interface CodeStyle { length: number; prefix: string; digits: boolean }
export const STYLE: CodeStyle = { length: 7, prefix: '', digits: false }

/** Crée des codes sur un routeur. Les collisions sont simplement retirées au sort. */
async function insertTickets(db: Db, plan: Row, routerId: number, qty: number, code: CodeStyle,
  link: { batch?: number; vendor?: number | null; payment?: string; everywhere?: boolean; handed?: boolean }): Promise<Row[]> {
  const made: Row[] = []
  for (let round = 0; made.length < qty; round++) {
    if (round > 20) throw new UserError('Trop de codes existent déjà avec cette longueur. Choisissez des codes plus longs.')
    const codes = Array.from({ length: qty - made.length }, () => code.prefix + ticketCode(code.length, code.digits))
    made.push(...await many(db, `insert into tickets
        (org_id, router_id, plan_id, batch_id, vendor_id, payment_id, code, price, duration_s, quota_mb, everywhere, handed_at)
      select $1, $2, $3, $4, $5, $6, c, $7, $8, $9, $11, case when $12 then now() end from unnest($10::text[]) c
      on conflict (org_id, code) do nothing returning *`,
    plan.org_id, routerId, plan.id, link.batch ?? null, link.vendor ?? null, link.payment ?? null,
    plan.price, plan.duration_s, plan.quota_mb, codes, link.everywhere ?? false, link.handed ?? false))
  }
  return made
}

export async function createBatch(db: Db, plan: Row, router: Row, vendorId: number | null, qty: number, style: CodeStyle = STYLE, more: { name?: string; everywhere?: boolean } = {}): Promise<Row> {
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_BATCH) throw new UserError(`Choisissez entre 1 et ${MAX_BATCH} tickets.`)
  if (style.length < 6 || style.length > 10) throw new UserError('Un code compte entre 6 et 10 caractères.')
  if (!/^[a-z0-9]{0,4}$/.test(style.prefix)) throw new UserError('Le préfixe compte 4 lettres ou chiffres au plus, sans accent.')
  const batch = (await one(db, `insert into batches (org_id, router_id, plan_id, vendor_id, qty, name, everywhere)
    values ($1, $2, $3, $4, $5, $6, $7) returning *`, plan.org_id, router.id, plan.id, vendorId, qty, more.name ?? '', more.everywhere ?? false))!
  await insertTickets(db, plan, router.id, qty, style, { batch: batch.id, vendor: vendorId, everywhere: more.everywhere })
  await pushTickets(db, 'batch_id', batch.id)
  return batch
}

/** Ticket créé par le vendeur au moment de la vente. Sa dette naît à la première connexion, comme les autres. */
export async function createVendorTicket(db: Db, plan: Row, routerId: number, vendorId: number): Promise<Row> {
  const [t] = await insertTickets(db, plan, routerId, 1, STYLE, { vendor: vendorId, handed: true })
  await pushTickets(db, 'id', t!.id)
  await run(db, `update routers set fast_until = now() + interval '3 minutes' where id = $1`, routerId)
  return t!
}

/** Identifiant permanent d'un client régulier. Sans `code`, il est tiré au sort. */
export async function createCustomerTicket(db: Db, plan: Row, routerId: number, code: string, password: string, everywhere: boolean): Promise<Row> {
  let t: Row | undefined
  if (code) {
    t = await one(db, `insert into tickets (org_id, router_id, plan_id, code, password, price, duration_s, quota_mb, everywhere)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (org_id, code) do nothing returning *`, plan.org_id, routerId, plan.id, code, password || null, plan.price, plan.duration_s, plan.quota_mb, everywhere)
    if (!t) throw new UserError('Cet identifiant est déjà pris. Choisissez-en un autre.')
  } else {
    [t] = await insertTickets(db, plan, routerId, 1, STYLE, { everywhere })
    if (password) await run(db, 'update tickets set password = $2 where id = $1', t!.id, password)
  }
  await pushTickets(db, 'id', t!.id)
  return t!
}

/** Ajoute un forfait à un client régulier. La vente compte tout de suite, le volume repart de zéro. */
export async function recharge(db: Db, customer: Row, plan: Row, author: string): Promise<void> {
  const t = (await one(db, 'select * from tickets where id = $1 for update', customer.ticket_id))!
  if (t.status === 'deleted') throw new UserError('Cet identifiant a été supprimé. Créez une nouvelle fiche.')
  const running = t.status === 'active' && t.expires_at > new Date()
  await run(db, `update tickets set plan_id = $2, quota_mb = $3, cut = false, bytes_done = 0, bytes_last = 0,
      status = case when status = 'new' then 'new' else 'active' end,
      duration_s = case when status = 'new' then least(duration_s + $4::bigint, ${FOREVER}) else $4::bigint end,
      activated_at = case when status = 'new' or $5::boolean then activated_at else now() end,
      expires_at = case when status = 'new' then null when $5::boolean then expires_at + make_interval(secs => $4::bigint) else now() + make_interval(secs => $4::bigint) end
    where id = $1`, t.id, plan.id, plan.quota_mb, plan.duration_s, running)
  const r = (await one(db, 'insert into recharges (customer_id, plan_id, amount, author) values ($1, $2, $3, $4) returning id', customer.id, plan.id, plan.price, author))!
  await run(db, `insert into sales (org_id, router_id, plan_id, ticket_id, channel, amount, sold_at, recharge_id) values ($1, $2, $3, $4, 'direct', $5, now(), $6)`,
    t.org_id, t.router_id, plan.id, t.id, plan.price, r.id)
  await replaceTicket(db, t.id, true)
}

/** Ticket acheté en ligne : la vente est enregistrée tout de suite. */
export async function createPaidTicket(db: Db, payment: Row): Promise<Row> {
  const plan = (await one(db, 'select * from plans where id = $1', payment.plan_id))!
  const [t] = await insertTickets(db, { ...plan, price: payment.amount }, payment.router_id, 1, STYLE, { payment: payment.id })
  await run(db, `insert into sales (org_id, router_id, plan_id, ticket_id, channel, amount, sold_at)
    values ($1, $2, $3, $4, 'online', $5, now())`, payment.org_id, payment.router_id, payment.plan_id, t!.id, payment.amount)
  await pushTickets(db, 'id', t!.id)
  await run(db, `update routers set fast_until = now() + interval '5 minutes' where id = $1`, payment.router_id)
  return t!
}

/** Fidélité : offre un ticket quand cet appareil atteint le nombre d'achats en ligne choisi par le gérant. */
export async function giveGift(db: Db, org: Row, payment: Row): Promise<Row | undefined> {
  if (!org.loyalty_every || !org.loyalty_plan_id || !payment.mac) return
  // Deux paiements confirmés en même temps ne doivent pas se manquer l'un l'autre.
  await run(db, 'select pg_advisory_xact_lock(hashtextextended($1, 0))', `${org.id}|${payment.mac}`)
  const n = (await one(db, `select count(*) n from payments where org_id = $1 and mac = $2 and live = $3 and status = 'paid' and paid_at >= $4`, org.id, payment.mac, payment.live, org.loyalty_since))!.n
  if (!n || n % org.loyalty_every) return
  const plan = await one(db, 'select * from plans where id = $1 and archived_at is null', org.loyalty_plan_id)
  if (!plan) return
  const [t] = await insertTickets(db, { ...plan, price: 0 }, payment.router_id, 1, STYLE, {})
  await run(db, 'update tickets set gift_of = $2 where id = $1', t!.id, payment.id)
  await pushTickets(db, 'id', t!.id)
  return t
}

/**
 * Première connexion annoncée par le routeur : le ticket devient actif et la vente est comptée.
 * Peut être rejoué. Un ticket supprimé ici mais déjà utilisé là-bas est rétabli : l'argent est dû.
 */
export async function activate(db: Db, router: Row, code: string, start: number, end: number, mac: string): Promise<void> {
  const t = await one(db, `update tickets set
      status = 'active', router_id = $1,
      activated_at = greatest(created_at, least(now(), to_timestamp($3::bigint))),
      expires_at = to_timestamp(greatest($4::bigint, $3::bigint + duration_s)), mac = nullif($5, '')
    where org_id = $6 and code = $2 and (router_id = $1 or everywhere) and status in ('new','deleted') returning *`, router.id, code, start, end, mac, router.org_id)
  if (!t) {
    // Déjà commencé sur un autre routeur, pendant que celui-ci était coupé : une seule fin fait foi.
    const other = await one(db, `select id from tickets where org_id = $1 and code = $2 and everywhere and status = 'active' and abs(extract(epoch from expires_at) - $3) > 60`, router.org_id, code, end)
    if (other) await replaceTicket(db, other.id)
    return
  }
  if (t.everywhere || t.expires_at.getTime() / 1000 - end > 60) await replaceTicket(db, t.id)
  await run(db, `insert into sales (org_id, router_id, plan_id, vendor_id, ticket_id, channel, amount, commission, sold_at)
    select $1, $2, $3, $4, $5, case when $4::bigint is null then 'direct' else 'vendor' end, $6::bigint,
      coalesce((select floor($6::bigint * commission_pct / 100) from vendors where id = $4), 0), $7
    on conflict (ticket_id) where recharge_id is null do nothing`,
  t.org_id, t.router_id, t.plan_id, t.vendor_id, t.id, t.price, t.activated_at)
}

/** Supprime les tickets jamais utilisés parmi `ids`. Renvoie le nombre supprimé. */
export async function removeUnused(db: Db, orgId: number, ids: number[]): Promise<number> {
  const gone = await many(db, `update tickets set status = 'deleted'
    where org_id = $1 and id = any($2::bigint[]) and status = 'new' and payment_id is null and gift_of is null
    returning id`, orgId, ids)
  // Un ordre d'ajout encore en attente devient inutile.
  await run(db, 'delete from router_ops where ticket_id = any($1::bigint[]) and sent_batch is null', gone.map((g) => g.id))
  await pushFor(db, gone.map((g) => g.id), 'D')
  return gone.length
}

/** Coupe un ticket en cours, définitivement. */
export async function cut(db: Db, orgId: number, id: number): Promise<Row> {
  const t = await one(db, `update tickets set status = 'expired', cut = true, expires_at = now()
    where org_id = $1 and id = $2 and status = 'active' returning *`, orgId, id)
  if (!t) throw new UserError('Ce ticket n’est pas en cours d’utilisation.')
  await pushFor(db, [t.id], 'C')
  return t
}

/** Suspend ou rétablit des tickets. Le temps d'un ticket déjà commencé continue de courir. */
export async function suspend(db: Db, orgId: number, ids: number[], on: boolean): Promise<number> {
  const done = await many(db, `update tickets set suspended = $3 where org_id = $1 and id = any($2::bigint[]) and suspended <> $3 and status in ('new','active') returning id`, orgId, ids, on)
  await pushFor(db, done.map((t) => t.id), 'S', on ? '1' : '0')
  return done.length
}

/** Ventes moins commissions moins versements : positif si le vendeur doit de l'argent. */
export const VENDOR_TOTALS = `
  select v.*,
    coalesce(s.n, 0) sold_n, coalesce(s.amount, 0)::bigint sold, coalesce(s.commission, 0)::bigint commission,
    coalesce(p.paid, 0)::bigint paid, (coalesce(s.amount - s.commission, 0) - coalesce(p.paid, 0))::bigint debt,
    coalesce(t.n, 0) stock_n, coalesce(t.amount, 0)::bigint stock
  from vendors v
  left join (select vendor_id, count(*) n, sum(amount) amount, sum(commission) commission from sales group by 1) s on s.vendor_id = v.id
  left join (select vendor_id, sum(amount) paid from vendor_payments where cancelled_at is null group by 1) p on p.vendor_id = v.id
  left join (select vendor_id, count(*) n, sum(price) amount from tickets where status = 'new' group by 1) t on t.vendor_id = v.id`
