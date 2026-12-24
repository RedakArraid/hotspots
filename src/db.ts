import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'
import { config } from './config.ts'

// bigint et numeric : nos valeurs restent très en dessous de 2^53.
pg.types.setTypeParser(20, Number)
pg.types.setTypeParser(1700, Number)
// date : garder le texte AAAA-MM-JJ, sans passer par un fuseau.
pg.types.setTypeParser(1082, (v) => v)

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 15 })
pool.on('error', (e) => console.error('Connexion PostgreSQL perdue :', e.message))

export type Row = Record<string, any>
export interface Db {
  query(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>
}

export async function many(db: Db, sql: string, ...values: unknown[]): Promise<Row[]> {
  return (await db.query(sql, values)).rows
}

export async function one(db: Db, sql: string, ...values: unknown[]): Promise<Row | undefined> {
  return (await db.query(sql, values)).rows[0]
}

export async function run(db: Db, sql: string, ...values: unknown[]): Promise<number> {
  return (await db.query(sql, values)).rowCount ?? 0
}

export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const out = await fn(client)
    await client.query('commit')
    return out
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

export async function migrate(): Promise<string[]> {
  const dir = new URL('../migrations/', import.meta.url)
  const done: string[] = []
  await tx(async (db) => {
    await db.query('select pg_advisory_xact_lock(7203114)')
    await db.query('create table if not exists migrations (name text primary key, at timestamptz not null default now())')
    const applied = new Set((await many(db, 'select name from migrations')).map((r) => r.name))
    const play = async (name: string) => {
      await db.query(await readFile(new URL(name, dir), 'utf8'))
      await db.query('insert into migrations (name) values ($1)', [name])
      done.push(name)
    }
    // Base créée par la version « premium », qui avait sa propre migration 002.
    const convert = applied.has('002_premium.sql') && !applied.has('depuis-premium/apres.sql')
    if (convert) {
      if (applied.has('002_abonnements.sql')) {
        throw new Error('Cette base mélange deux versions incompatibles de la plateforme. Rien n’a été modifié. Restaurez une sauvegarde d’avant le mélange, ou repartez d’une base vide.')
      }
      await play('depuis-premium/avant.sql')
    }
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) if (!applied.has(name)) await play(name)
    if (convert) await play('depuis-premium/apres.sql')
  })
  return done
}
