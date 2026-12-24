import type { FastifyReply, FastifyRequest } from 'fastify'
import { secure } from './config.ts'
import { sha256, token } from './crypto.ts'
import { one, pool, run, type Row } from './db.ts'
import { UserError } from './errors.ts'

declare module 'fastify' {
  interface FastifyRequest { user: Row; org: Row; vendor?: Row }
}

const COOKIE = 'wz_session'
const DAYS = 30
const cookie = { path: '/', httpOnly: true, sameSite: 'lax', secure } as const

export async function openSession(reply: FastifyReply, userId: number): Promise<void> {
  const t = token(32)
  await run(pool, `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`, sha256(t), userId, DAYS)
  reply.setCookie(COOKIE, t, { ...cookie, maxAge: DAYS * 86400 })
}

export async function closeSession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const t = req.cookies[COOKIE]
  if (t) await run(pool, 'delete from sessions where token_hash = $1', sha256(t))
  reply.clearCookie(COOKIE, { path: '/' })
}

async function load(req: FastifyRequest): Promise<Row | undefined> {
  const t = req.cookies[COOKIE]
  return t ? one(pool, 'select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()', sha256(t)) : undefined
}

/** Réserve une page aux gérants connectés, et charge leur compte. */
export async function requireOrg(req: FastifyRequest, reply: FastifyReply) {
  const user = await load(req)
  if (!user) return reply.redirect('/connexion')
  if (!user.org_id) return reply.redirect('/equipe')
  if (user.role === 'vendor') return reply.redirect('/vendeur')
  if (req.method === 'POST' && user.role === 'viewer' && !req.url.startsWith('/deconnexion')) {
    throw new UserError('Votre rôle en lecture seule ne permet pas cette action.', 403)
  }
  req.user = user
  req.org = (await one(pool, `select *, paid_until < current_date as unpaid,
      (select count(*)::int from notifications n where n.org_id = orgs.id and n.read_at is null and n.dismissed_at is null) as unread_notifs
    from orgs where id = $1`, user.org_id))!
}

/** Réserve une action au propriétaire du compte. */
export function requireOwner(req: FastifyRequest): void {
  if (req.user.role !== 'owner') {
    throw new UserError('Seul le propriétaire du compte peut effectuer cette action.', 403)
  }
}

/** Réserve une page aux vendeurs connectés. */
export async function requireVendor(req: FastifyRequest, reply: FastifyReply) {
  const user = await load(req)
  if (!user) return reply.redirect('/connexion')
  if (!user.org_id) return reply.redirect('/equipe')
  if (user.role !== 'vendor' || !user.vendor_id) return reply.redirect('/app')
  const vendor = await one(pool, 'select * from vendors where id = $1 and org_id = $2', user.vendor_id, user.org_id)
  if (!vendor || vendor.suspended) {
    throw new UserError('Votre accès vendeur est suspendu. Contactez votre gérant.', 403)
  }
  req.user = user
  req.vendor = vendor
  req.org = (await one(pool, `select *, paid_until < current_date as unpaid, 0::int as unread_notifs from orgs where id = $1`, user.org_id))!
}

/** Réserve une page à l'équipe de la plateforme. */
export async function requireTeam(req: FastifyRequest, reply: FastifyReply) {
  const user = await load(req)
  if (!user) return reply.redirect('/connexion')
  if (!user.is_super) throw new UserError('Page introuvable.', 404)
  req.user = user
}

export const currentUser = load

/** Suspendu ou impayé : on garde l'accès aux données et les tickets vendus, sans rien créer. */
export function mustBeActive(org: Row): void {
  if (org.suspended) throw new UserError('Votre compte est suspendu. Contactez l’équipe depuis la page Aide.', 403)
  if (org.unpaid) throw new UserError('Votre abonnement est terminé. Vos tickets déjà créés continuent de fonctionner. Renouvelez-le pour en créer d’autres.', 403)
}

const fails = new Map<string, { n: number; until: number }>()

/** Bloque 15 minutes après 8 échecs, par compte et par adresse. */
export function throttle(key: string): { fail(): void; clear(): void } {
  const now = Date.now()
  if (fails.size > 10000) for (const [k, v] of fails) if (v.until < now) fails.delete(k)
  const f = fails.get(key)
  if (f && f.until > now && f.n >= 8) throw new UserError('Trop d’essais. Attendez 15 minutes avant de recommencer.', 429)
  return {
    fail() { fails.set(key, { n: f && f.until > now ? f.n + 1 : 1, until: now + 15 * 60000 }) },
    clear() { fails.delete(key) },
  }
}
