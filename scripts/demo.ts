// Compte de démonstration avec des ventes inventées et trois routeurs simulés.
// La plateforme doit déjà tourner : npm run demo. Refuse une base qui contient des comptes.
import { hashPassword, sha256, token } from '../src/crypto.ts'
import { config } from '../src/config.ts'
import { many, one, pool, run, tx, type Row } from '../src/db.ts'
import { resync } from '../src/ops.ts'
import { createBatch } from '../src/tickets.ts'
import { RouterSim } from './router-sim.ts'

if (await one(pool, 'select 1 from orgs limit 1')) {
  console.error('Cette base contient déjà des comptes. Utilisez une base vide pour la démonstration.')
  process.exit(1)
}
const password = token(9)
const org = (await one(pool, `insert into orgs (name, country, currency, decimals, timezone, webhook_key, phone, portal_message, pay_provider, online_enabled, online_mode, referral_code, paid_until)
  values ('Zone du Carrefour', 'CI', 'XOF', 0, 'Africa/Abidjan', $1, '2250700000000', 'Tickets aussi en vente à la boutique.', 'demo', $2, 'platform', 'WZ-DEMO01', current_date + 7) returning *`, token(), config.testPayments))!
await run(pool, `insert into users (org_id, email, name, pass_hash) values ($1, 'demo@exemple.ci', 'Démo', $2)`, org.id, await hashPassword(password))

const plans: Row[] = []
for (const [name, price, hours, down] of [['2 heures', 100, 2, 4000], ['Journée', 200, 24, 5000], ['Semaine', 1000, 168, 5000], ['Mois', 4000, 720, 8000]] as const) {
  plans.push((await one(pool, `insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps) values ($1, $2, $3, $4, 2000, $5) returning *`, org.id, name, price, hours * 3600, down))!)
}
const vendors: Row[] = []
for (const [name, phone, pct] of [['Boutique Adjoua', '2250700000001', 10], ['Kiosque Moussa', '2250700000002', 10], ['Cyber Plateau', '2250700000003', 15]] as const) {
  vendors.push((await one(pool, 'insert into vendors (org_id, name, phone, commission_pct) values ($1, $2, $3, $4) returning *', org.id, name, phone, pct))!)
}
const sims: RouterSim[] = []
for (const [i, name] of ['Carrefour', 'Marché', 'Gare routière'].entries()) {
  const secret = token(32)
  const r = (await one(pool, `insert into routers (org_id, name, place, timezone, slug, token_hash) values ($1, $2, 'Abidjan', 'Africa/Abidjan', $3, $4) returning *`, org.id, name, token(9), sha256(secret)))!
  await tx((db) => resync(db, r))
  for (const [j, p] of plans.entries()) await tx((db) => createBatch(db, p, r, j === 3 ? null : vendors[(i + j) % 3]!.id, [120, 220, 60, 20][j]!, 7))
  const sim = new RouterSim(config.publicUrl)
  sim.token = secret
  await sim.sync()
  sims.push(sim)
}
// Deux semaines de ventes passées.
await run(pool, `with picked as (
    select t.*, now() - random() * interval '14 days' as at, row_number() over (partition by plan_id, router_id order by random()) n,
      count(*) over (partition by plan_id, router_id) total from tickets t),
  used as (update tickets t set status = case when p.at + make_interval(secs => t.duration_s) < now() then 'expired' else 'active' end,
      created_at = now() - interval '15 days', activated_at = p.at, expires_at = p.at + make_interval(secs => t.duration_s), mac = '02:00:00:00:00:01'
    from picked p where p.id = t.id and p.n < p.total * 0.8 returning t.*)
  insert into sales (org_id, router_id, plan_id, vendor_id, ticket_id, channel, amount, commission, sold_at)
  select u.org_id, router_id, plan_id, vendor_id, u.id, case when vendor_id is null then 'direct' else 'vendor' end, price, coalesce(floor(price * v.commission_pct / 100), 0), activated_at
  from used u left join vendors v on v.id = u.vendor_id`)
for (const v of vendors) {
  await run(pool, `insert into vendor_payments (org_id, vendor_id, amount, note, created_at)
    select $1, $2, floor(sum(amount - commission) * 0.7 / 500) * 500, 'Espèces', now() - interval '2 days' from sales where vendor_id = $2 having sum(amount - commission) > 1000`, org.id, v.id)
}
for (const [i, sim] of sims.entries()) {
  const mine = await many(pool, `select code from tickets where status = 'active' and router_id = (select id from routers where token_hash = $1) limit $2`, sha256(sim.token), [7, 4, 0][i])
  for (const [j, t] of mine.entries()) sim.active.set(t.code, { mac: `6C:3B:6B:${i}0:00:${String(j + 10)}`, since: sim.now() - 600 * (j + 1) })
}
await sims[2]!.sync()
await run(pool, `insert into client_accounts (org_id, plan_id, username, password, status, expires_at)
  values ($1, $2, 'bijou', 'wifi2026', 'active', null), ($1, $3, 'ladji', 'wifi2026', 'active', now() + interval '30 days')`, org.id, plans[3]!.id, plans[3]!.id)
await run(pool, `insert into notifications (org_id, kind, title, body, link)
  values ($1, 'online', 'Routeur de nouveau en ligne', 'Le routeur « Carrefour » est revenu en ligne après 7 min.', '/app/routeurs'),
         ($1, 'info', 'Bienvenue sur Wifizone', 'Découvrez les nouveaux outils : Clients connectés, Comptes clients, Mon crédit et Parrainage.', '/app/guides')`, org.id)
const reqId = (await one(pool, `insert into support_requests (org_id, subject, status, kind) values ($1, 'Vérification de mon routeur', 'open', 'support') returning id`, org.id))!
await run(pool, `insert into support_messages (request_id, from_team, author, body) values ($1, false, 'Démo', 'Bonjour, pouvez-vous vérifier la configuration NTP de mon routeur ?')`, reqId.id)
console.log(`Démonstration prête : ${config.publicUrl}/connexion\n  demo@exemple.ci\n  ${password}\nLes routeurs simulés tournent tant que ce programme reste ouvert (Ctrl+C pour arrêter).`)
for (;;) {
  for (const sim of sims.slice(0, 2)) { sim.uptime += 5; sim.tick(); await sim.sync().catch((e) => console.error(e.message)) }
  await new Promise((r) => setTimeout(r, 5000))
}
