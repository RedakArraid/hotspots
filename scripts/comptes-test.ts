// Comptes de test, un par rôle, dans une activité à part. La plateforme doit déjà tourner.
//   node scripts/comptes-test.ts           crée les comptes, ou change leurs mots de passe
//   node scripts/comptes-test.ts --fermer  ferme tous ces accès
import { hashPassword, sha256, token } from '../src/crypto.ts'
import { config } from '../src/config.ts'
import { one, pool, run, tx, type Row } from '../src/db.ts'
import { resync } from '../src/ops.ts'
import { createBatch } from '../src/tickets.ts'
import { RouterSim } from './router-sim.ts'

// .test n'existe pas sur internet : aucun e-mail ne peut partir vers un inconnu.
const OWNER = 'gerant@wifizone.test'
const USERS = [[OWNER, 'Gérant test', 'owner'], ['gestionnaire@wifizone.test', 'Gestionnaire test', 'manager'],
  ['technicien@wifizone.test', 'Technicien test', 'tech'], ['lecture@wifizone.test', 'Lecture test', 'reader']] as const
const PHONE = '2250700000001'

const known = await one(pool, 'select org_id from users where email = $1', OWNER)

if (process.argv.includes('--fermer')) {
  if (known) await tx(async (db) => {
    await run(db, 'delete from sessions where user_id in (select id from users where org_id = $1)', known.org_id)
    await run(db, 'delete from password_resets where user_id in (select id from users where org_id = $1)', known.org_id)
    await run(db, 'delete from user_invites where org_id = $1', known.org_id)
    await run(db, 'delete from vendor_sessions where vendor_id in (select id from vendors where org_id = $1)', known.org_id)
    await run(db, 'delete from vendor_invites where vendor_id in (select id from vendors where org_id = $1)', known.org_id)
    await run(db, 'update users set pass_hash = $2 where org_id = $1', known.org_id, await hashPassword(token(32)))
    await run(db, 'update vendors set pass_hash = null where org_id = $1', known.org_id)
    await run(db, 'update orgs set suspended = true where id = $1', known.org_id)
  })
  console.log(known ? 'Accès de test fermés.' : 'Aucun compte de test.')
  await pool.end()
  process.exit(0)
}

const passwords = await Promise.all([...USERS, null].map(async () => { const p = token(12); return [p, await hashPassword(p)] as const }))
const sim = new RouterSim(config.publicUrl)

await tx(async (db) => {
  let id = known?.org_id
  if (id) await run(db, 'update orgs set suspended = false where id = $1', id)
  else {
    const org = (await one(db, `insert into orgs (name, country, currency, decimals, timezone, webhook_key)
      values ('Zone de test', 'CI', 'XOF', 0, 'Africa/Abidjan', $1) returning id`, token(18)))!
    id = org.id
    const vendor = (await one(db, `insert into vendors (org_id, name, phone, commission_pct, can_create, daily_limit) values ($1, 'Vendeur test', $2, 10, true, 20) returning id`, id, PHONE))!
    sim.token = token(32)
    const router = (await one(db, `insert into routers (org_id, name, place, timezone, slug, token_hash) values ($1, 'Routeur simulé', 'Abidjan', 'Africa/Abidjan', $2, $3) returning *`, id, token(9), sha256(sim.token)))!
    // Les forfaits d'abord : le routeur doit les recevoir avant les tickets.
    const plans: Row[] = []
    for (const [name, price, hours] of [['2 heures', 100, 2], ['Journée', 200, 24], ['Semaine', 1000, 168]] as const) {
      plans.push((await one(db, 'insert into plans (org_id, name, price, duration_s, up_kbps, down_kbps) values ($1, $2, $3, $4, 2000, 5000) returning *', id, name, price, hours * 3600))!)
    }
    await resync(db, router)
    for (const plan of plans) await createBatch(db, plan, router, vendor.id, 20)
  }
  for (const [i, [email, name, role]] of USERS.entries()) {
    const u = (await one(db, `insert into users (org_id, email, name, pass_hash, role) values ($1, $2, $3, $4, $5)
      on conflict (email) do update set pass_hash = excluded.pass_hash returning id`, id, email, name, passwords[i]![1], role))!
    await run(db, 'delete from sessions where user_id = $1', u.id)
  }
  await run(db, 'update vendors set pass_hash = $3 where org_id = $1 and phone = $2', id, PHONE, passwords.at(-1)![1])
  await run(db, 'delete from vendor_sessions where vendor_id in (select id from vendors where org_id = $1)', id)
})
// Le routeur simulé reçoit ses tickets une fois, puis paraît hors ligne : aucun matériel ne se trouve derrière.
if (sim.token) await sim.sync().catch((e) => console.error(`Routeur simulé non synchronisé : ${e.message}`))

console.log(`Gérants : ${config.webUrl}/connexion`)
for (const [i, [email]] of USERS.entries()) console.log(`  ${email.padEnd(28)} ${passwords[i]![0]}`)
console.log(`Vendeur : ${config.webUrl}/vendeur/connexion (Côte d’Ivoire)\n  ${PHONE.slice(3).padEnd(28)} ${passwords.at(-1)![0]}`)
console.log('Ces mots de passe ne seront plus affichés. Relancer la commande les change. Fermer les accès : --fermer')
await pool.end()
