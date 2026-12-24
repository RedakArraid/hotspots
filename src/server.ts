import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { fileURLToPath } from 'node:url'
import { config } from './config.ts'
import { migrate, pool } from './db.ts'
import { UserError } from './errors.ts'
import { html } from './html.ts'
import { shell } from './layout.ts'
import { fromApp, speakToApp, wantsJson } from './mobile.ts'
import agent from './routes/agent.ts'
import api from './routes/api.ts'
import associates from './routes/associates.ts'
import auth from './routes/auth.ts'
import backoffice from './routes/backoffice.ts'
import billing from './routes/billing.ts'
import connected from './routes/connected.ts'
import comfort from './routes/comfort.ts'
import customers from './routes/customers.ts'
import dashboard from './routes/dashboard.ts'
import importer from './routes/import.ts'
import legal from './routes/legal.ts'
import loginEditor from './routes/login-editor.ts'
import plans from './routes/plans.ts'
import platform from './routes/platform.ts'
import portal from './routes/portal.ts'
import remote from './routes/remote.ts'
import reports from './routes/reports.ts'
import routers from './routes/routers.ts'
import sales from './routes/sales.ts'
import search from './routes/search.ts'
import services from './routes/services.ts'
import settings, { teamSecurity } from './routes/settings.ts'
import site from './routes/site.ts'
import start from './routes/start.ts'
import support, { team } from './routes/support.ts'
import tickets from './routes/tickets.ts'
import vendorApp from './routes/vendor-app.ts'
import vendors from './routes/vendors.ts'
import { startWorker } from './worker.ts'

const origin = new URL(config.publicUrl).origin
const origins = new Set([origin, new URL(config.webUrl).origin, ...config.extraOrigins])
// Appelés par des routeurs, des prestataires ou des navigateurs captifs, jamais avec une session.
const NO_SESSION = /^\/(agent|api\/|notifications\/|p\/|paiement-fictif\/)/

export async function build(): Promise<FastifyInstance> {
  const app = Fastify({ trustProxy: config.trustProxy || false, bodyLimit: 256 * 1024, logger: process.env.LOG === '1', forceCloseConnections: true })
  await app.register(cookie)
  await app.register(formbody)
  await app.register(rateLimit, { global: false })
  await app.register(fastifyStatic, { root: fileURLToPath(new URL('../public/', import.meta.url)), prefix: '/public/', maxAge: '7d' })

  app.addHook('onRequest', async (req) => {
    if (req.method !== 'POST' || NO_SESSION.test(req.url) || fromApp(req)) return
    // Un autre site ne doit pas pouvoir agir au nom d'une personne connectée.
    if (req.headers.origin ? !origins.has(req.headers.origin) : req.headers['sec-fetch-site'] !== 'same-origin') {
      throw new UserError(`Demande refusée : ouvrez la plateforme à l’adresse ${origin}.`, 403)
    }
  })
  app.addHook('onSend', async (req, reply) => {
    const frame = req.url.startsWith('/app/page-connexion/apercu')
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'same-origin').header('x-frame-options', frame ? 'SAMEORIGIN' : 'DENY')
    const type = String(reply.getHeader('content-type') ?? '')
    if (type.startsWith('text/html') && !req.url.startsWith('/agent/')) {
      reply.header('content-security-policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors ${frame ? "'self'" : "'none'"}; base-uri 'none'`)
    }
  })
  speakToApp(app)
  const failure = (status: number, message: string) => shell('Un problème est survenu', html`<main id="main" class="portal"><h1>${status === 404 ? 'Introuvable' : status < 500 ? 'Vérifiez votre demande' : 'Un problème est survenu'}</h1><p>${message}</p><p><a class="btn" href="/" data-back>Revenir en arrière</a></p></main>`, 'client')
  app.setErrorHandler((err: any, req, reply) => {
    const status = err instanceof UserError ? err.status : err.statusCode ?? 500
    if (status >= 500 && !(err instanceof UserError)) console.error(req.method, req.url.split('?')[0]!.replace(/^\/(i|mot-de-passe|invitation|notifications|vendeur\/acces)\/.*/, '/$1/…'), err)
    const message = err instanceof UserError ? err.message : status === 429 ? 'Trop de demandes. Attendez quelques minutes.' : status < 500 ? 'Cette demande n’est pas valable.' : 'L’erreur a été enregistrée. Réessayez dans un instant.'
    if (wantsJson(req)) return reply.code(status).send({ error: message })
    return reply.code(status).type('text/html').send(failure(status, message))
  })
  app.setNotFoundHandler((req, reply) => wantsJson(req) ? reply.code(404).send({ error: 'Cette page n’existe pas.' }) : reply.code(404).type('text/html').send(failure(404, 'Cette page n’existe pas.')))

  for (const routes of [agent, auth, portal, dashboard, routers, remote, plans, tickets, vendors, sales, settings, support, team, teamSecurity, start, billing, platform, legal, vendorApp, importer, associates, site, customers, connected, reports, comfort, search, services, loginEditor, backoffice, api]) await app.register(routes)
  return app
}

if (import.meta.main) {
  // La base peut démarrer après l'application.
  for (let i = 1; ; i++) {
    try { await migrate(); break } catch (e: any) {
      if (i >= 30 || !['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', '57P03'].includes(e.code)) throw e
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
  const app = await build()
  const stopWorker = startWorker()
  await app.listen({ port: config.port, host: config.host })
  console.log(`${config.appName} : ${config.publicUrl} (port ${config.port})`)
  for (const s of ['SIGTERM', 'SIGINT'] as const) {
    process.once(s, async () => { stopWorker(); await app.close(); await pool.end(); process.exit(0) })
  }
}
