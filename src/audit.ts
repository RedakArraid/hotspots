import { many, one, run, type Db } from './db.ts'
import { mailReady } from './mail.ts'

/** Ajoute une phrase lisible au journal du compte. */
export async function log(db: Db, orgId: number | null, author: string, what: string): Promise<void> {
  await run(db, 'insert into audit (org_id, author, what) values ($1, $2, $3)', orgId, author, what)
}

async function mailAll(db: Db, users: { email: string }[], subject: string, text: string): Promise<void> {
  if (!mailReady) return
  for (const u of users) await run(db, 'insert into outbox (email, subject, text) values ($1, $2, $3)', u.email, subject, text)
}

/** Alertes que le gérant peut couper sur Telegram. Elles restent dans la page Alertes. */
export const ALERTS = { offline: 'Routeur hors ligne', online: 'Routeur de nouveau en ligne', restart: 'Décrochages et redémarrages répétés', sale: 'Ventes en ligne', low_stock: 'Stock de tickets bas' }

/** Message au gérant dans la page Alertes, et sur Telegram si son compte est relié. Avec un `subject`, il part aussi par e-mail. */
export async function notify(db: Db, orgId: number, text: string, subject?: string, kind?: keyof typeof ALERTS): Promise<void> {
  await run(db, 'insert into notices (org_id, text) values ($1, $2)', orgId, text)
  const org = await one(db, 'select telegram_chat_id, muted from orgs where id = $1', orgId)
  if (org?.telegram_chat_id && !(kind && org.muted.includes(kind))) {
    await run(db, 'insert into outbox (chat_id, text) values ($1, $2)', org.telegram_chat_id, text)
  }
  if (subject) await mailAll(db, await many(db, `select email from users where org_id = $1 and role = 'owner'`, orgId) as any, subject, text)
}

/** Message à l'équipe qui exploite la plateforme, sur Telegram et par e-mail. */
export async function notifyTeam(db: Db, subject: string, text: string): Promise<void> {
  await run(db, 'insert into outbox (chat_id, text) select telegram_chat_id, $1 from platform where telegram_chat_id is not null', text)
  await mailAll(db, await many(db, 'select email from users where is_super') as any, subject, text)
}
