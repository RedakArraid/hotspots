import { hashPassword, token } from './crypto.ts'
import { many, one, run, tx, type Db, type Row } from './db.ts'
import { createBatch } from './tickets.ts'

/** Compte fictif montré au public : trois routeurs simulés, des vendeurs et deux mois de ventes inventées. */
export async function demoUser(): Promise<Row> {
  return tx(async (db) => {
    await run(db, 'select pg_advisory_xact_lock(7203115)')
    const known = await one(db, 'select u.* from users u join orgs o on o.id = u.org_id where o.demo')
    if (known) return known
    const org = (await one(db, `insert into orgs (name, country, currency, decimals, timezone, webhook_key, demo, phone, portal_message)
      values ('Zone Démo', 'CI', 'XOF', 0, 'Africa/Abidjan', $1, true, '', 'Tickets en vente à la boutique.') returning *`, token(18)))!
    const user = (await one(db, `insert into users (org_id, email, name, pass_hash, role) values ($1, 'demo@demo.invalid', 'Visiteur', $2, 'reader') returning *`, org.id, await hashPassword(token(32))))!
    const routers: Row[] = []
    for (const [name, place, board, state] of [['Boutique du marché', 'Quartier du marché', 'RB5009UG+S+IN', 'online'], ['Maquis de la gare', 'Près de la gare', 'hAP ax^3', 'online'], ['Résidence étudiante', 'Campus', 'hAP ac^2', 'offline']]) {
      routers.push((await one(db, `insert into routers (org_id, name, place, timezone, slug, state, state_since, last_seen, version, board, uptime_s, clock_ok, login_host, agent)
        values ($1, $2, $3, 'Africa/Abidjan', $4, $6, now() - interval '42 minutes', now() - case when $6 = 'offline' then interval '42 minutes' else interval '0' end, '7.21 (stable)', $5, 1200000, true, 'wifizone.lan', 3) returning *`, org.id, name, place, token(9), board, state))!)
    }
    const plans: Row[] = []
    for (const [name, price, seconds, down] of [['1 heure', 100, 3600, 3000], ['Journée', 300, 86400, 4000], ['3 jours', 700, 259200, 4000], ['Semaine', 1500, 604800, 5000], ['Mois', 5000, 2592000, 8000]]) {
      plans.push((await one(db, 'insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps) values ($1, $2, $3, $4, 1000, $5) returning *', org.id, name, price, seconds, down))!)
    }
    const vendors: Row[] = []
    for (const [name, pct] of [['Kiosque A', 10], ['Kiosque B', 10], ['Gardien', 5]]) vendors.push((await one(db, 'insert into vendors (org_id, name, commission_pct) values ($1, $2, $3) returning *', org.id, name, pct))!)
    for (const [i, p] of plans.entries()) for (const r of routers) await createBatch(db, p, r, vendors[i % 3]!.id, i < 2 ? 200 : 60)
    await run(db, 'update tickets set synced_at = now() where org_id = $1', org.id)
    // Ventes passées : plus nombreuses le soir et le week-end.
    await run(db, `with made as (
        insert into tickets (org_id, router_id, plan_id, vendor_id, code, price, duration_s, status, activated_at, expires_at, synced_at, created_at)
        select $1, r, p.id, v, substr(md5(random()::text || i), 1, 8), p.price, p.duration_s, case when at + make_interval(secs => p.duration_s) < now() then 'expired' else 'active' end,
          at, at + make_interval(secs => p.duration_s), at, at - interval '1 day'
        from (select i, date_trunc('day', now()) - make_interval(days => (random() * 59)::int) + make_interval(mins => (420 + 480 * (random() + random()))::int) as at,
            ($2::bigint[])[1 + floor(random() * 3)::int] r, ($3::bigint[])[1 + floor(power(random(), 1.8) * 5)::int] pid,
            case when random() < 0.7 then ($4::bigint[])[1 + floor(random() * 3)::int] end v from generate_series(1, 1500) i) x join plans p on p.id = x.pid where at < now()
        on conflict do nothing returning *)
      insert into sales (org_id, router_id, plan_id, vendor_id, ticket_id, channel, amount, commission, sold_at)
      select org_id, router_id, plan_id, vendor_id, id, case when vendor_id is not null then 'vendor' when id % 3 = 0 then 'online' else 'direct' end, price, case when vendor_id is null then 0 else price / 10 end, activated_at from made`,
    org.id, routers.map((r) => r.id), plans.map((p) => p.id), vendors.map((v) => v.id))
    for (const v of vendors) await run(db, `insert into vendor_payments (org_id, vendor_id, amount, note, created_at)
      select $1, $2, greatest(1, sum(amount - commission) * 9 / 10), 'Versement', now() - interval '2 days' from sales where vendor_id = $2`, org.id, v.id)
    await run(db, `insert into router_hours (router_id, hour, peak) select r, h, greatest(0, 2 + 14 * sin((extract(hour from h) - 9) * pi() / 15) + random() * 5)::int
      from unnest($1::bigint[]) r, generate_series(date_trunc('hour', now()) - interval '28 days', now(), '1 hour') h`, routers.map((r) => r.id))
    await run(db, `update routers set monthly_cost = 25000 where org_id = $1`, org.id)
    // Un tiers des appareils fictifs revient plusieurs fois.
    await run(db, `update tickets set mac = (select '02:00:00:00:' || upper(substr(h, 1, 2) || ':' || substr(h, 3, 2)) from (select lpad(to_hex(floor(power(random(), 1.6) * 1100)::int + (id - id)::int), 4, '0') h) x), bytes_done = (100 + random() * 900)::bigint * 1048576 where org_id = $1 and activated_at is not null`, org.id)
    for (const [i, name] of ['Aminata', 'Bakary', 'Salon Élégance'].entries()) {
      const t = (await one(db, `insert into tickets (org_id, router_id, plan_id, code, price, duration_s, status, activated_at, expires_at, synced_at)
        values ($1, $2, $3, $4, 5000, 2592000, 'active', now() - interval '28 days' + make_interval(days => $5), now() + interval '2 days' + make_interval(days => $5), now()) returning id`, org.id, routers[i % 2]!.id, plans[4]!.id, `client-${i + 1}`, i * 6))!
      await run(db, 'insert into customers (org_id, ticket_id, name) values ($1, $2, $3)', org.id, t.id, name)
    }
    for (const [hours, text] of [[50, '⚠️ « Résidence étudiante » est hors ligne depuis 5 minutes.'], [26, '✅ « Maquis de la gare » est de nouveau en ligne après 12 min.'], [3, '💰 Vente en ligne : Journée, 300 F.']] as const) {
      await run(db, 'insert into notices (org_id, text, at) values ($1, $2, now() - make_interval(hours => $3))', org.id, text, hours)
    }
    for (const [hours, author, what] of [[70, 'visiteur', 'Forfait « Journée » modifié.'], [30, 'visiteur', '100 tickets « 1 heure » créés.'], [5, 'Kiosque A', 'Versement de 15 000 F noté.']] as const) {
      await run(db, 'insert into audit (org_id, author, what, at) values ($1, $2, $3, now() - make_interval(hours => $4))', org.id, author, what, hours)
    }
    await tick(db, org.id)
    return user
  })
}

async function tick(db: Db, orgId: number): Promise<void> {
  // Une vente toutes les dix minutes environ, prise dans les lots.
  if (Math.random() < 0.1) {
    const t = await one(db, `update tickets set status = 'active', activated_at = now(), expires_at = now() + make_interval(secs => duration_s)
      where id = (select t.id from tickets t join routers r on r.id = t.router_id where t.org_id = $1 and t.status = 'new' and r.state = 'online' order by random() limit 1) returning *`, orgId)
    if (t) await run(db, `insert into sales (org_id, router_id, plan_id, vendor_id, ticket_id, channel, amount, commission, sold_at) values ($1, $2, $3, $4, $5, 'vendor', $6, $7, now())`, orgId, t.router_id, t.plan_id, t.vendor_id, t.id, t.price, Math.floor(t.price / 10))
    else for (const p of await many(db, 'select p.*, (select min(id) from routers where org_id = $1) router, (select min(id) from vendors where org_id = $1) vendor from plans p where p.org_id = $1', orgId)) {
      await createBatch(db, p, { id: p.router }, p.vendor, 40)
    }
  }
  await run(db, `update routers r set last_seen = now(), uptime_s = r.uptime_s + 60, active_count = coalesce(jsonb_array_length(l.list), 0), active_list = coalesce(l.list, '[]')
    from routers x left join lateral (select jsonb_agg(jsonb_build_object('code', code, 'mac', '02:00:00:' || upper(substr(h, 1, 2) || ':' || substr(h, 3, 2) || ':' || substr(h, 5, 2)), 'ip', '10.20.0.' || (10 + id % 240),
        's', s, 'up', s * 4000, 'down', s * 38000)) list
      from (select code, id, md5(code) h, least(extract(epoch from now() - activated_at)::bigint, 3600 + id % 9000) s from tickets where router_id = x.id and status = 'active' and expires_at > now() order by activated_at desc limit 24) t) l on true
    where x.id = r.id and r.org_id = $1 and r.state = 'online'`, orgId)
  await run(db, `update routers set last_seen = now() - interval '42 minutes', state_since = now() - interval '42 minutes' where org_id = $1 and state = 'offline'`, orgId)
}

/** Fait vivre la démonstration, si quelqu'un l'a déjà ouverte. */
export const demoTick = () => tx(async (db) => {
  const org = await one(db, 'select id from orgs where demo')
  if (org) await tick(db, org.id)
})
