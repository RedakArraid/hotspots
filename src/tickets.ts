import { ticketCode } from './crypto.ts'
import { many, one, run, type Db, type Row } from './db.ts'
import { UserError } from './errors.ts'
import { push, pushTickets } from './ops.ts'

export const MAX_BATCH = 1000

/** Crée des codes sur un routeur. Les collisions sont simplement retirées au sort. */
async function insertTickets(db: Db, plan: Row, routerId: number, qty: number, length: number,
  link: { batch?: number; vendor?: number | null; payment?: string }): Promise<Row[]> {
  const made: Row[] = []
  for (let round = 0; made.length < qty; round++) {
    if (round > 20) throw new UserError('Trop de codes existent déjà avec cette longueur. Choisissez des codes plus longs.')
    const codes = Array.from({ length: qty - made.length }, () => ticketCode(length))
    made.push(...await many(db, `insert into tickets
        (org_id, router_id, plan_id, batch_id, vendor_id, payment_id, code, price, duration_s, quota_mb)
      select $1, $2, $3, $4, $5, $6, c, $7, $8, $9 from unnest($10::text[]) c
      on conflict (org_id, code) do nothing returning *`,
    plan.org_id, routerId, plan.id, link.batch ?? null, link.vendor ?? null, link.payment ?? null,
    plan.price, plan.duration_s, plan.quota_mb, codes))
  }
  return made
}

export async function createBatch(db: Db, plan: Row, router: Row, vendorId: number | null, qty: number, length: number): Promise<Row> {
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_BATCH) throw new UserError(`Choisissez entre 1 et ${MAX_BATCH} tickets.`)
  if (length < 6 || length > 10) throw new UserError('Un code compte entre 6 et 10 caractères.')
  const batch = (await one(db, `insert into batches (org_id, router_id, plan_id, vendor_id, qty)
    values ($1, $2, $3, $4, $5) returning *`, plan.org_id, router.id, plan.id, vendorId, qty))!
  await insertTickets(db, plan, router.id, qty, length, { batch: batch.id, vendor: vendorId })
  if (router.token_hash) await pushTickets(db, 'batch_id', batch.id)
  return batch
}

/** Ticket acheté en ligne : la vente est enregistrée tout de suite. */
export async function createPaidTicket(db: Db, payment: Row): Promise<Row> {
  const plan = (await one(db, 'select * from plans where id = $1', payment.plan_id))!
  const [t] = await insertTickets(db, { ...plan, price: payment.amount }, payment.router_id, 1, 7, { payment: payment.id })
  await run(db, `insert into sales (org_id, router_id, plan_id, ticket_id, channel, amount, sold_at)
    values ($1, $2, $3, $4, 'online', $5, now())`, payment.org_id, payment.router_id, payment.plan_id, t!.id, payment.amount)
  await pushTickets(db, 'id', t!.id)
  await run(db, `update routers set fast_until = now() + interval '5 minutes' where id = $1`, payment.router_id)
  return t!
}

/**
 * Première connexion annoncée par le routeur : le ticket devient actif et la vente est comptée.
 * Peut être rejoué. Un ticket supprimé ici mais déjà utilisé là-bas est rétabli : l'argent est dû.
 */
export async function activate(db: Db, routerId: number, code: string, start: number, end: number, mac: string): Promise<void> {
  const t = await one(db, `update tickets set
      status = 'active',
      activated_at = greatest(created_at, least(now(), to_timestamp($3::bigint))),
      expires_at = to_timestamp($4::bigint), mac = nullif($5, '')
    where router_id = $1 and code = $2 and status in ('new','deleted') returning *`, routerId, code, start, end, mac)
  if (!t) return
  await run(db, `insert into sales (org_id, router_id, plan_id, vendor_id, ticket_id, channel, amount, commission, sold_at)
    select $1, $2, $3, $4, $5, case when $4::bigint is null then 'direct' else 'vendor' end, $6::bigint,
      coalesce((select floor($6::bigint * commission_pct / 100) from vendors where id = $4), 0), $7
    on conflict (ticket_id) do nothing`,
  t.org_id, t.router_id, t.plan_id, t.vendor_id, t.id, t.price, t.activated_at)
}

/** Supprime les tickets jamais utilisés parmi `ids`. Renvoie le nombre supprimé. */
export async function removeUnused(db: Db, orgId: number, ids: number[]): Promise<number> {
  const gone = await many(db, `update tickets set status = 'deleted'
    where org_id = $1 and id = any($2::bigint[]) and status = 'new' and payment_id is null
    returning id, router_id, code`, orgId, ids)
  // Un ordre d'ajout encore en attente devient inutile.
  await run(db, 'delete from router_ops where ticket_id = any($1::bigint[]) and sent_batch is null', gone.map((g) => g.id))
  await run(db, `insert into router_ops (router_id, line)
    select r, 'D|' || c || '|' from unnest($1::bigint[], $2::text[]) x(r, c)`,
  gone.map((g) => g.router_id), gone.map((g) => g.code))
  return gone.length
}

/** Coupe un ticket en cours, définitivement. */
export async function cut(db: Db, orgId: number, id: number): Promise<Row> {
  const t = await one(db, `update tickets set status = 'expired', expires_at = now()
    where org_id = $1 and id = $2 and status = 'active' returning *`, orgId, id)
  if (!t) throw new UserError('Ce ticket n’est pas en cours d’utilisation.')
  await push(db, t.router_id, `C|${t.code}|`)
  return t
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
