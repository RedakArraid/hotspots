import { one, run, type Db } from './db.ts'

/** Ajoute une phrase lisible au journal du compte. */
export async function log(db: Db, orgId: number | null, author: string, what: string): Promise<void> {
  await run(db, 'insert into audit (org_id, author, what) values ($1, $2, $3)', orgId, author, what)
}

/** Message Telegram au gérant, si son compte est relié. Envoyé par la tâche de fond. */
export async function notify(db: Db, orgId: number, text: string): Promise<void> {
  const org = await one(db, 'select telegram_chat_id from orgs where id = $1', orgId)
  if (org?.telegram_chat_id) {
    await run(db, 'insert into outbox (chat_id, text) values ($1, $2)', org.telegram_chat_id, text)
  }
}
