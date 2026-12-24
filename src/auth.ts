import type { FastifyReply, FastifyRequest } from 'fastify'
import { may } from './access.ts'
import { secure } from './config.ts'
import { sha256, token } from './crypto.ts'
import { one, pool, run, type Row } from './db.ts'
import { UserError } from './errors.ts'

declare module 'fastify' {
  interface FastifyRequest {
    user: Row
    org: Row
    /** Routeurs que la personne peut voir. null : tous. */
    scope: number[] | null
  }
}

const COOKIE = 'wz_session'
const DAYS = 30
const cookie = { path: '/', httpOnly: true, sameSite: 'lax', secure } as const

export async function openSession(reply: FastifyReply, userId: number, days = DAYS): Promise<void> {
  const t = token(32)
  await run(pool, `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))`, sha256(t), userId, days)
  reply.setCookie(COOKIE, t, { ...cookie, maxAge: days * 86400 })
}

export async function closeSession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const t = req.cookies[COOKIE]
  if (t) await run(pool, 'delete from sessions where token_hash = $1', sha256(t))
  reply.clearCookie(COOKIE, { path: '/' })
}

/** Compte d'un gérant, avec `unpaid` et `left_d`, les jours d'abonnement restants, et `pay`, ses comptes marchands ouverts. */
export const loadOrg = (id: number) =>
  one(pool, `select *, paid_until < current_date as unpaid, paid_until - current_date as left_d,
    (select coalesce(json_agg(a order by a.id), '[]') from pay_accounts a where a.org_id = orgs.id and a.enabled) as pay from orgs where id = $1`, id)

async function load(req: FastifyRequest): Promise<Row | undefined> {
  const t = req.cookies[COOKIE]
  return t ? one(pool, 'select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()', sha256(t)) : undefined
}

/** Réserve une page aux gérants connectés, et charge leur compte. */
export async function requireOrg(req: FastifyRequest, reply: FastifyReply) {
  const user = await load(req)
  if (!user) return reply.redirect('/connexion')
  if (!user.org_id) return reply.redirect('/equipe')
  req.user = user
  req.org = (await loadOrg(user.org_id))!
  req.scope = user.router_ids
  const path = req.url.split('?')[0]!
  const write = req.method !== 'GET' && req.method !== 'HEAD'
  if (req.org.demo && write) throw new UserError('C’est une démonstration : rien n’y est enregistré. Créez votre compte pour essayer pour de vrai.', 403)
  if (!may(user, path, write)) {
    if (path === '/app') return reply.redirect('/app/routeurs')
    throw new UserError(user.role === 'reader' ? 'Votre accès est en lecture seule.' : 'Votre accès ne couvre pas cette page. Demandez à la personne qui gère le compte.', 403)
  }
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
  if (org.unpaid) throw new UserError('Votre abonnement est terminé. Vos tickets déjà créés continuent de fonctionner. Renouvelez-le depuis la page Abonnement pour en créer d’autres.', 403)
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
