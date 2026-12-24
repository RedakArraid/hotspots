import { migrate, pool } from './db.ts'

const done = await migrate()
console.log(done.length ? `Migrations appliquées : ${done.join(', ')}` : 'Base déjà à jour.')
await pool.end()
