import { notify } from './audit.ts'
import { many, run, tx } from './db.ts'
import { plural } from './format.ts'

/** Prévient une fois quand un forfait n'a plus que deux jours de tickets, au rythme des sept derniers jours. */
export const stockAlerts = () => tx(async (db) => {
  const low = await many(db, `select p.id plan_id, r.id router_id, p.org_id, p.name plan, r.name router, count(t.id) filter (where t.status = 'new' and not t.suspended) left_n
    from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id join orgs o on o.id = p.org_id
    where t.payment_id is null and t.gift_of is null and p.archived_at is null and r.deleted_at is null and not o.demo and not o.suspended
    group by p.id, r.id having count(t.id) filter (where t.status = 'new' and not t.suspended) * 7 < 2 * count(t.id) filter (where t.activated_at > now() - interval '7 days')`)
  await run(db, `delete from stock_alerts a where not exists (select 1 from unnest($1::bigint[], $2::bigint[]) x(p, r) where x.p = a.plan_id and x.r = a.router_id)`, low.map((s) => s.plan_id), low.map((s) => s.router_id))
  for (const s of low) {
    if (!await run(db, 'insert into stock_alerts (plan_id, router_id) values ($1, $2) on conflict do nothing', s.plan_id, s.router_id)) continue
    await notify(db, s.org_id, `🎫 Stock bas : ${plural(s.left_n, 'ticket')} « ${s.plan} » sur ${s.router}, moins de deux jours de vente.`, undefined, 'low_stock')
  }
})
