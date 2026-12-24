import type { FastifyInstance, FastifyRequest } from 'fastify'
import { exchange, routerByToken } from '../agent.ts'
import { sha256, token } from '../crypto.ts'
import { one, pool, run, tx } from '../db.ts'
import { renderPage } from '../loginpage.ts'
import { resync } from '../ops.ts'
import { providersFor } from '../payments.ts'
import { installScript } from '../routeros.ts'

const tokenOf = (req: FastifyRequest) => sha256(String(req.headers['x-router-token'] ?? ''))

/** Échanges avec les routeurs. Ils ouvrent toujours la connexion eux-mêmes. */
export default async function (app: FastifyInstance) {
  app.get('/i/:token', async (req, reply) => {
    reply.type('text/plain; charset=utf-8').header('cache-control', 'no-store')
    const secret = token(32)
    const ready = await tx(async (db) => {
      const r = await one(db, `update routers set enroll_hash = null, token_hash = $2 where enroll_hash = $1 and enroll_expires > now() and deleted_at is null returning *`, sha256((req.params as any).token), sha256(secret))
      if (!r) return null
      await resync(db, r)
      return { country: (await one(db, 'select country from orgs where id = $1', r.org_id))!.country, setup: r.setup, far: r.far_wanted }
    })
    if (!ready) return reply.code(200).send(':error "Cette ligne a deja servi ou a expire. Ouvrez a nouveau la page Relier du routeur pour en obtenir une autre."\n')
    return installScript(secret, providersFor(ready.country), ready.setup, ready.far)
  })

  app.post('/agent', { bodyLimit: 128 * 1024 }, async (req, reply) => {
    const out = await tx(async (db) => {
      const r = await routerByToken(db, tokenOf(req))
      return r && exchange(db, r, String(req.body ?? ''))
    })
    if (!out) return reply.code(401).send('jeton inconnu')
    return reply.type('text/plain; charset=utf-8').send(out)
  })

  app.get('/agent/:page', async (req, reply) => {
    const r = await one(pool, 'select r.slug, o.* from routers r join orgs o on o.id = r.org_id where r.token_hash = $1 and r.deleted_at is null', tokenOf(req))
    if (!r) return reply.code(401).send('')
    const out = await renderPage((req.params as any).page, r, r.slug)
    return out ? reply.type('text/html; charset=utf-8').send(out) : reply.code(404).send('')
  })

  app.get('/sante', async () => { await run(pool, 'select 1'); return { ok: true } })
}
