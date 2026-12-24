import { one, run, type Db } from './db.ts'

export interface LogOpts {
  isTeam?: boolean
  subject?: string
}

/** Ajoute une phrase lisible au journal du compte. */
export async function log(db: Db, orgId: number | null, author: string, what: string, opts: LogOpts = {}): Promise<void> {
  const isTeam = opts.isTeam ?? author === 'Équipe'
  await run(db, 'insert into audit (org_id, author, what, is_team, subject) values ($1, $2, $3, $4, $5)',
    orgId, author, what, isTeam, (opts.subject ?? '').slice(0, 120))
}

export interface NotifyOpts {
  kind?: 'offline' | 'online' | 'restart' | 'sale' | 'low_stock' | 'support' | 'info'
  title?: string
  link?: string
}

/** Crée une notification dans l'application et, selon les préférences, un message Telegram. */
export async function notify(db: Db, orgId: number, text: string, opts: NotifyOpts = {}): Promise<void> {
  const kind = opts.kind ?? 'info'
  const title = opts.title ?? defaultTitle(kind, text)
  const link = opts.link ?? ''
  await run(db, 'insert into notifications (org_id, kind, title, body, link) values ($1, $2, $3, $4, $5)',
    orgId, kind, title.slice(0, 120), text.slice(0, 500), link.slice(0, 200))
  const org = await one(db, 'select telegram_chat_id, notif_prefs from orgs where id = $1', orgId)
  if (!org?.telegram_chat_id) return
  const prefs = (org.notif_prefs ?? {}) as Record<string, boolean>
  if (kind !== 'info' && kind !== 'support' && prefs[kind] === false) return
  await run(db, 'insert into outbox (chat_id, text) values ($1, $2)', org.telegram_chat_id, text)
}

function defaultTitle(kind: string, text: string): string {
  if (kind === 'offline') return 'Routeur hors ligne'
  if (kind === 'online') return 'Routeur de nouveau en ligne'
  if (kind === 'restart') return 'Routeur qui redémarre souvent'
  if (kind === 'sale') return 'Vente en ligne'
  if (kind === 'low_stock') return 'Stock de tickets bas'
  if (kind === 'support') return 'Réponse de l’assistance'
  return text.replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 60) || 'Alerte'
}
