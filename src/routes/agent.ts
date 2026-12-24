import { readFileSync } from 'node:fs'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { exchange, routerByToken } from '../agent.ts'
import { config } from '../config.ts'
import { sha256, token } from '../crypto.ts'
import { one, pool, run, tx, type Row } from '../db.ts'
import { esc } from '../html.ts'
import { resync } from '../ops.ts'
import { providersFor } from '../payments.ts'
import { installScript } from '../routeros.ts'

const pages: Record<string, string> = Object.fromEntries(['login.html', 'status.html'].map((n) =>
  [n, readFileSync(new URL(`../../routeros/pages/${n}`, import.meta.url), 'utf8')]))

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
      return { country: (await one(db, 'select country from orgs where id = $1', r.org_id))!.country, setup: r.setup }
    })
    if (!ready) return reply.code(200).send(':error "Cette ligne a deja servi ou a expire. Ouvrez a nouveau la page Relier du routeur pour en obtenir une autre."\n')
    return installScript(secret, providersFor(ready.country), ready.setup)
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
    const r: Row | undefined = await one(pool, 'select r.slug, o.name, o.phone, o.portal_message from routers r join orgs o on o.id = r.org_id where r.token_hash = $1 and r.deleted_at is null', tokenOf(req))
    const tpl = pages[(req.params as any).page]
    if (!r || !tpl) return reply.code(r ? 404 : 401).send('')
    // « $( » serait interprété par le hotspot : il ne doit pas venir d'un texte saisi.
    const safe = (s: string) => esc(s).replaceAll('$', '&#36;')
    const values: Record<string, string> = {
      NAME: safe(r.name), PHONE: r.phone ? `<p>Aide : <a href="tel:+${r.phone}">+${r.phone}</a></p>` : '',
      MESSAGE: r.portal_message ? `<p class="msg">${safe(r.portal_message)}</p>` : '', PORTAL: `${config.publicUrl}/p/${r.slug}`,
    }
    return reply.type('text/html; charset=utf-8').send(tpl.replace(/%%([A-Z]+)%%/g, (_, k) => values[k] ?? ''))
  })

  app.get('/sante', async () => { await run(pool, 'select 1'); return { ok: true } })
}
