// Une base créée par l'ancienne version « premium » (001_init.sql puis sa propre 002_premium.sql) doit se convertir seule.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, test } from 'node:test'
import pg from 'pg'

const admin = process.env.TEST_DATABASE_URL || 'postgres://wz:wz@127.0.0.1:5432/postgres'
const root = new pg.Client({ connectionString: admin })
await root.connect()
const name = `wz_premium_${process.pid}`
const mixed = `${name}_melange`, fresh = `${name}_neuve`
const at = (db: string) => admin.replace(/\/[^/]*$/, `/${db}`)
for (const db of [name, mixed, fresh]) await root.query(`create database ${db}`)
const port = 41000 + process.pid % 10000
Object.assign(process.env, { APP_KEY: '11'.repeat(32), PUBLIC_URL: `http://127.0.0.1:${port}`, PORT: String(port), DATABASE_URL: at(name) })
const { hashPassword } = await import('../src/crypto.ts')
const { migrate, many, one, pool } = await import('../src/db.ts')

const sql = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
const old = async (c: { query(s: string): Promise<unknown> }) => {
  await c.query('create table migrations (name text primary key, at timestamptz not null default now())')
  await c.query(await sql('../migrations/001_init.sql'))
  await c.query(await sql('donnees/002_premium.sql'))
  await c.query(`insert into migrations (name) values ('001_init.sql'), ('002_premium.sql')`)
}
after(async () => {
  await pool.end()
  for (const db of [name, mixed, fresh]) await root.query(`drop database ${db} with (force)`)
  await root.end()
})
/** Colonnes et contraintes du schéma principal. */
const shape = async (c: pg.Client | typeof pool) => ({
  columns: (await c.query(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows,
  constraints: (await c.query(`select conrelid::regclass::text t, pg_get_constraintdef(oid) d from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`)).rows,
  indexes: (await c.query(`select tablename, regexp_replace(indexdef, 'INDEX \\S+ ON', 'INDEX ON') d from pg_indexes where schemaname = 'public' order by 1, 2`)).rows,
})

test('conversion complète, sans perte', async () => {
  await old(pool)
  const hash = await hashPassword('motdepasse-solide')
  await pool.query(`
    insert into orgs (name, country, currency, timezone, webhook_key, referral_code, online_mode, theme, onboarding_dismissed, notif_prefs, outage_schedule, loyalty_enabled, loyalty_every, pay_provider, pay_token_enc, online_enabled, paid_until)
      values ('Zone Awa', 'CI', 'XOF', 'Africa/Abidjan', 'k1', 'WZ-AAAAAA', 'platform', 'dark', true, '{"offline":true,"online":true,"restart":true,"sale":false,"low_stock":true}', '[{"label":"Nuit","from":"23:00","to":"06:00"}]', true, 4, 'pawapay', 'x', true, current_date + 20),
        ('Filleul', 'BJ', 'XOF', 'Africa/Porto-Novo', 'k2', 'WZ-BBBBBB', 'merchant', 'auto', false, '{}', '[]', false, 5, null, null, false, null);
    update orgs set referred_by = 1 where id = 2;
    insert into referrals (referrer_org_id, referred_org_id, status) values (1, 2, 'rewarded');
    insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps, devices, lock_mac) values (1, 'Mois', 5000, 2592000, 2000, 5000, 3, true);
    update orgs set loyalty_plan_id = 1 where id = 1;
    insert into routers (org_id, name, timezone, slug, token_hash, state) values (1, 'Carrefour', 'Africa/Abidjan', 'carrefour', 't', 'offline');
    insert into vendors (org_id, name, suspended) values (1, 'Koffi', false), (1, 'Mariam', true);
    insert into tickets (org_id, router_id, plan_id, code, price, duration_s, status) values (1, 1, 1, 'abc1234', 5000, 2592000, 'new');
    insert into client_accounts (org_id, plan_id, username, password, expires_at, status) values
      (1, 1, 'client1', 'secret', now() + interval '10 days', 'active'), (1, 1, 'client2', 'client2', now() - interval '2 days', 'active'), (1, 1, 'abc1234', 'p', now() + interval '3 days', 'suspended');
    insert into client_recharges (org_id, account_id, plan_id, amount) values (1, 1, 1, 5000), (1, 1, 1, 5000);
    insert into notifications (org_id, kind, title, body) values (1, 'info', 'Titre', 'Corps');
    insert into payout_requests (org_id, amount, method) values (1, 9000, 'wave');
    insert into router_ops (router_id, line) values (1, 'ancien');
    insert into support_requests (org_id, subject, kind, status) values (1, 'Hotspot', 'service', 'to_confirm');
    insert into service_orders (org_id, kind, price, router_name, support_request_id) values (1, 'hotspot_setup', 10000, 'hEX', 1);
    insert into org_invitations (token_hash, org_id, email, name, role, expires_at) values ('i', 1, 'x@exemple.ci', 'X', 'viewer', now() + interval '1 day')`)
  await pool.query(`insert into users (org_id, email, name, pass_hash, role, vendor_id, phone) values (1, 'awa@exemple.ci', 'Awa', $1, 'owner', null, '2250701020301'), (1, 'as@exemple.ci', 'As', $1, 'associate', null, ''),
    (1, 'vu@exemple.ci', 'Vu', $1, 'viewer', null, ''), (1, 'koffi@exemple.ci', 'Koffi', $1, 'vendor', 1, '2250701020304'), (2, 'fil@exemple.bj', 'Fil', $1, 'owner', null, '')`, [hash])

  const done = await migrate()
  assert.deepEqual([done[0], done.at(-1)], ['depuis-premium/avant.sql', 'depuis-premium/apres.sql'])
  assert.deepEqual(await migrate(), [], 'une seule fois')

  const orgs = await many(pool, 'select * from orgs order by id')
  assert.deepEqual([orgs[0]!.ref_code, orgs[0]!.steps_hidden, orgs[0]!.muted, orgs[0]!.closures[0].from, orgs[0]!.loyalty_every, orgs[0]!.loyalty_plan_id], ['WZ-AAAAAA', true, ['sale'], '23:00', 4, 1])
  assert.deepEqual([orgs[1]!.referred_by, orgs[1]!.referral_paid, orgs[1]!.loyalty_every], [1, true, null])
  assert.deepEqual((await many(pool, 'select email, role, theme from users order by id')).map((u) => [u.email, u.role, u.theme]),
    [['awa@exemple.ci', 'owner', 'dark'], ['as@exemple.ci', 'manager', 'dark'], ['vu@exemple.ci', 'reader', 'dark'], ['fil@exemple.bj', 'owner', 'auto']])
  const [koffi, mariam] = await many(pool, 'select * from vendors order by id')
  assert.deepEqual([koffi!.phone, koffi!.pass_hash, mariam!.suspended, mariam!.pass_hash], ['2250701020304', hash, true, null])
  assert.deepEqual((await one(pool, 'select lock_device, devices from plans')), { lock_device: true, devices: 1 })
  assert.ok((await many(pool, 'select enabled from pay_accounts')).every((a) => !a.enabled), 'l’encaissement par la plateforme est arrêté')
  const t = await many(pool, 'select t.code, t.status, t.suspended, t.everywhere, c.name from tickets t join customers c on c.ticket_id = t.id order by c.id')
  assert.deepEqual(t.map((x) => [x.name, x.code, x.status, x.suspended, x.everywhere]), [['client1', 'client1', 'active', false, true], ['client2', 'client2', 'expired', false, true], ['abc1234', 'abc1234-3', 'active', true, true]])
  assert.equal((await one(pool, 'select sum(amount) s from sales'))!.s, 10000)
  assert.equal((await one(pool, 'select count(*) n from premium.payout_requests'))!.n, 1, 'les versements restent dans l’archive')
  assert.equal((await one(pool, 'select count(*) n from router_ops'))!.n, 0)
  assert.equal((await one(pool, 'select request_id, price from service_orders'))!.request_id, 1)
})

test('le schéma obtenu est celui d’une base neuve', async () => {
  const converted = await shape(pool)
  // Une base neuve se construit avec les mêmes fichiers, dans un autre processus.
  const { execFile } = await import('node:child_process')
  await new Promise<void>((ok, no) => execFile(process.execPath, ['src/migrate.ts'], { cwd: new URL('..', import.meta.url), env: { ...process.env, DATABASE_URL: at(fresh) } }, (e) => e ? no(e) : ok()))
  const c = new pg.Client({ connectionString: at(fresh) })
  await c.connect()
  try { assert.deepEqual(converted, await shape(c)) } finally { await c.end() }
})

test('après conversion, les pages s’ouvrent et les accès fonctionnent', async () => {
  const { build } = await import('../src/server.ts')
  const app = await build()
  try {
    const post = (url: string, form: Record<string, string>) => app.inject({ method: 'POST', url, headers: { origin: process.env.PUBLIC_URL!, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() })
    const login = await post('/connexion', { email: '07 01 02 03 01', password: 'motdepasse-solide', code: '' })
    assert.equal(login.headers.location, '/app')
    const cookie = login.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    for (const url of ['/app', '/app/tickets', '/app/vendeurs', '/app/clients', '/app/ventes', '/app/reglages', '/app/services', '/app/alertes', '/app/aide?type=service', '/app/en-ligne', '/app/abonnement', '/app/routeurs/1', '/app/parrainage', '/app/associes']) {
      assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 200, url)
    }
  } finally { await app.close() }
})

test('une base qui mélange les deux versions est refusée, sans rien modifier', async () => {
  const c = new pg.Client({ connectionString: at(mixed) })
  await c.connect()
  await old(c)
  await c.query(`insert into migrations (name) values ('002_abonnements.sql')`)
  const { execFile } = await import('node:child_process')
  const out = await new Promise<string>((ok) => execFile(process.execPath, ['src/migrate.ts'], { cwd: new URL('..', import.meta.url), env: { ...process.env, DATABASE_URL: at(mixed) } }, (e, a, b) => ok(e ? a + b : 'accepté')))
  assert.match(out, /mélange deux versions/)
  assert.equal((await c.query(`select count(*)::int n from information_schema.schemata where schema_name = 'premium'`)).rows[0].n, 0)
  await c.end()
})
