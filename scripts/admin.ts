// Crée ou promeut un membre de l'équipe : npm run admin -- adresse@exemple.com "Nom"
import { hashPassword, sha256, token } from '../src/crypto.ts'
import { config } from '../src/config.ts'
import { migrate, one, pool, run } from '../src/db.ts'

const [email = '', name = 'Équipe'] = process.argv.slice(2)
if (!/^\S+@\S+\.\S+$/.test(email)) {
  console.error('Usage : npm run admin -- adresse@exemple.com "Nom"')
  process.exit(1)
}
await migrate()
const user = (await one(pool, `insert into users (email, name, pass_hash, is_super) values ($1, $2, $3, true)
  on conflict (email) do update set is_super = true returning id`, email.toLowerCase(), name, await hashPassword(token())))!
const t = token()
await run(pool, `insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + interval '24 hours')`, sha256(t), user.id)
console.log(`Choisissez le mot de passe de ${email} ici (lien valable 24 heures) :\n${config.publicUrl}/mot-de-passe/${t}`)
await pool.end()
