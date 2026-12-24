import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { sha256 } from './crypto.ts'
import { one, pool, run } from './db.ts'
import { UserError } from './errors.ts'

declare module 'fastify' {
  interface FastifyRequest { onceKey?: string }
  interface FastifyReply { said?: string }
}

/**
 * L'application mobile s'identifie par un en-tête, jamais par un cookie. Un autre site ne peut pas poser
 * cet en-tête depuis un navigateur : la vérification de l'origine ne la concerne donc pas.
 */
export const fromApp = (req: FastifyRequest) => /^Bearer /.test(req.headers.authorization ?? '')

/** Réponses en JSON : pour l'application, et pour toute adresse de lecture qui lui est réservée. */
export const wantsJson = (req: FastifyRequest) => fromApp(req) || req.url.startsWith('/api/')

/** Jeton de session : celui de l'application, sinon celui du cookie. Jamais un mélange des deux. */
export const sessionToken = (req: FastifyRequest, cookie: string): string | undefined =>
  fromApp(req) ? req.headers.authorization!.slice(7).trim() : req.cookies[cookie]

/** Exécute une seule fois une action de l'application, même si elle la renvoie faute d'avoir reçu la réponse. */
export async function once(req: FastifyRequest, reply: FastifyReply): Promise<unknown> {
  const sent = req.headers['idempotency-key']
  if (!fromApp(req) || req.method !== 'POST' || !sent) return
  const key = sha256(`${req.headers.authorization} ${req.url} ${sent}`)
  if (await run(pool, 'insert into app_requests (key) values ($1) on conflict do nothing', key)) {
    req.onceKey = key
    return
  }
  const before = await one(pool, `select reply, at < now() - interval '2 minutes' as stuck from app_requests where key = $1`, key)
  // 425 : l'application réessaie toute seule. Sans fin connue après deux minutes (arrêt brutal), une personne doit vérifier.
  if (!before?.reply) throw before?.stuck ? new UserError('On ne sait pas si cette demande a abouti. Vérifiez avant de recommencer.', 409) : new UserError('Cette demande est en cours.', 425)
  return reply.send(before.reply)
}

/**
 * Les actions de l'application passent par les mêmes adresses que le site, donc par les mêmes règles.
 * Seule la réponse change : une redirection devient { url, message }.
 */
export function speakToApp(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (!wantsJson(req)) return payload
    const to = reply.getHeader('location')
    if (to) {
      const lost = /^\/(vendeur\/)?connexion$/.test(String(to))
      reply.removeHeader('location')
      reply.removeHeader('content-length')
      reply.removeHeader('set-cookie')
      reply.code(lost ? 401 : 200).type('application/json; charset=utf-8')
      payload = JSON.stringify(lost ? { error: 'Votre session est terminée. Reconnectez-vous.' } : { url: String(to), message: reply.said ?? '' })
    }
    if (req.onceKey) {
      const key = req.onceKey
      req.onceKey = undefined
      if (reply.statusCode < 400 && typeof payload === 'string') await run(pool, 'update app_requests set reply = $2 where key = $1', key, payload)
      else await run(pool, 'delete from app_requests where key = $1', key)
    }
    return payload
  })
}
