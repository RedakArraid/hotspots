import type { FastifyInstance } from 'fastify'
import { may } from '../access.ts'
import { newSession, requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { sha256 } from '../crypto.ts'
import { many, one, pool, run, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { body, query } from '../input.ts'
import { sessionToken } from '../mobile.ts'
import { greetDevice, signIn } from './auth.ts'
import { homeData } from './dashboard.ts'
import { getRouter } from './routers.ts'
import { CHANNEL, filters, salesData } from './sales.ts'
import { findBatches, findTickets, getBatch, getTicket, PER_PAGE, routerOf, STATUS } from './tickets.ts'
import { createdToday, newVendorSession, requireVendor, signInVendor, STOCK } from './vendor-app.ts'
import { getVendor } from './vendors.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

/** Ne garde que les champs utiles : une ligne de la base contient aussi des empreintes et des clés. */
const pick = <K extends string>(r: Row, ...keys: K[]) => Object.fromEntries(keys.map((k) => [k, r[k]])) as Record<K, any>
const orgFor = (o: Row) => pick(o, 'name', 'phone', 'currency', 'decimals', 'timezone', 'country', 'demo', 'suspended', 'unpaid', 'left_d')
const routerFor = (r: Row) => pick(r, 'id', 'name', 'place', 'state', 'state_since', 'last_seen', 'active_count', 'timezone')
const vendorFor = (v: Row) => ({
  ...pick(v, 'id', 'name', 'phone', 'commission_pct', 'debt', 'sold', 'sold_n', 'commission', 'paid', 'stock', 'stock_n', 'suspended', 'can_create', 'daily_limit', 'credit_limit'),
  access: !!v.pass_hash, archived: !!v.archived_at,
})
const ticketFor = (t: Row) => ({
  ...pick(t, 'id', 'code', 'status', 'plan', 'price', 'duration_s', 'suspended', 'activated_at', 'expires_at', 'created_at', 'handed_at', 'timezone', 'everywhere'),
  router: routerOf(t), seller: t.payment_id ? 'En ligne' : t.vendor ?? 'Vente directe', ready: !!t.synced_at,
})
const batchFor = (b: Row) => ({ ...pick(b, 'id', 'name', 'qty', 'plan', 'vendor', 'left_n', 'created_at', 'timezone'), router: b.everywhere ? 'Tous les routeurs' : b.router })

/**
 * Lecture des données pour l'application mobile. Les actions passent par les adresses du site : voir mobile.ts.
 * `as` indique la page du site dont chaque adresse suit les droits.
 */
export default async function (app: FastifyInstance) {
  app.addHook('onSend', async (_req, reply) => { reply.header('cache-control', 'no-store') })

  app.get('/api/v1', async () => ({
    service: 'wifizone', name: config.appName, signup: config.signup, contact: config.supportContact,
    countries: Object.entries(countries).map(([code, c]) => ({ code, name: c.name, dial: c.dial })),
  }))

  app.post('/api/v1/connexion', async (req) => {
    const user = await signIn(req)
    if (!user.org_id) throw new UserError('L’application sert aux gérants et aux vendeurs. L’espace équipe s’ouvre dans un navigateur.', 403)
    const device = String(body(req).device ?? '').slice(0, 100)
    if (device) await greetDevice(req, undefined as never, user, device)
    return { token: await newSession(user.id, 90) }
  })
  app.post('/api/v1/vendeur/connexion', async (req) => ({ token: await newVendorSession((await signInVendor(req)).id) }))
  app.post('/api/v1/deconnexion', async (req) => {
    const t = sha256(sessionToken(req, '') ?? '')
    await run(pool, 'delete from sessions where token_hash = $1', t)
    await run(pool, 'delete from vendor_sessions where token_hash = $1', t)
    return { message: '' }
  })

  await app.register(async (own) => {
    own.addHook('preHandler', requireVendor)

    // Tout en un seul échange : l'application doit rester utilisable ensuite sans réseau.
    own.get('/api/v1/vendeur', async (req) => {
      const v = req.vendor
      const [stock, plans, routers, used, history, sums, payments] = await Promise.all([
        many(pool, `select * from (select t.id, t.code, t.plan_id, p.name plan, t.price, t.duration_s, t.everywhere, case when t.everywhere then 0 else r.id end router_id, case when t.everywhere then 'Tous les sites' else r.name end router, r.login_host host,
            count(*) over w n, row_number() over (w order by t.id) rank ${STOCK} window w as (partition by t.plan_id, t.price, t.duration_s, t.everywhere, case when t.everywhere then 0 else r.id end)) x
          where rank <= 60 order by price, router, id`, v.id),
        v.can_create ? many(pool, 'select id, name, price, duration_s from plans where org_id = $1 and archived_at is null order by price', v.org_id) : [],
        v.can_create ? many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and token_hash is not null order by name', v.org_id) : [],
        createdToday(pool, v, req.org.timezone),
        many(pool, `select t.id, t.code, t.status, t.handed_at, t.activated_at, t.expires_at, t.price, t.duration_s, t.synced_at is not null ready, p.name plan, r.name router, r.login_host host, r.timezone from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
          where t.vendor_id = $1 and t.status <> 'deleted' and (t.handed_at is not null or t.activated_at is not null) order by coalesce(t.handed_at, t.activated_at) desc limit 60`, v.id),
        one(pool, `select coalesce(sum(amount) filter (where d = today), 0)::bigint today, count(*) filter (where d = today) today_n, coalesce(sum(amount) filter (where date_trunc('month', d) = date_trunc('month', today)), 0)::bigint this_month
          from (select amount, (sold_at at time zone $2)::date d, (now() at time zone $2)::date today from sales where vendor_id = $1 and sold_at > now() - interval '33 days') x`, v.id, req.org.timezone),
        many(pool, 'select id, amount, note, created_at from vendor_payments where vendor_id = $1 and cancelled_at is null order by id desc limit 20', v.id),
      ])
      return { org: orgFor(req.org), vendor: vendorFor(v), stock, plans, routers, created_today: used, history, sales: sums, payments }
    })
  })

  await app.register(async (own) => {
    own.addHook('preHandler', requireOrg)
    const as = (path: string) => ({ config: { as: path } })

    own.get('/api/v1/moi', as('/app/profil'), async (req) => {
      const can = (path: string, write = false) => may(req.user, path, write)
      return {
        name: req.user.name, email: req.user.email, org: orgFor(req.org), unseen: req.unseen,
        can: { home: can('/app'), sales: can('/app/ventes'), tickets: can('/app/tickets'), createTickets: can('/app/tickets/nouveau', true), routers: can('/app/routeurs'), actRouters: can('/app/routeurs/1/redemarrer', true), vendors: can('/app/vendeurs'), actVendors: can('/app/vendeurs/1/encaisser', true), notices: can('/app/alertes') },
      }
    })

    own.get('/api/v1/accueil', as('/app/ventes'), async (req) => {
      const h = await homeData(req.org, req.scope, 14)
      return {
        ...h.totals, days: h.days, to_collect: req.scope ? null : h.vendors.reduce((n, v) => n + v.debt, 0),
        connected: h.routers.reduce((n, r) => n + r.active_count, 0), routers: h.routers.map(routerFor), low: h.low, last: h.last,
      }
    })

    own.get('/api/v1/ventes', as('/app/ventes'), async (req) => {
      const q = query(req)
      const f = filters(req, q)
      const pageNo = Math.max(1, Number(q.page) || 1)
      const s = await salesData(req, f, pageNo)
      return {
        from: f.from, to: f.to, total: s.sum, by_router: s.byRouter, by_vendor: s.byVendor, by_plan: s.byPlan, more: s.list.length > 50,
        list: s.list.slice(0, 50).map((x) => ({ ...pick(x, 'id', 'ticket_id', 'code', 'plan', 'router', 'amount', 'sold_at', 'timezone'), seller: x.vendor ?? CHANNEL[x.channel] })),
      }
    })

    own.get('/api/v1/tickets', as('/app/tickets'), async (req) => {
      const q = query(req)
      const pageNo = Math.max(1, Number(q.page) || 1)
      const list = await findTickets(req, (q.q ?? '').trim().toLowerCase().slice(0, 40), {
        status: Object.hasOwn(STATUS, q.etat ?? '') ? q.etat! : '', router: 0, vendor: Number(q.vendeur) || 0, batch: Number(q.lot) || 0,
      }, pageNo)
      return { list: list.slice(0, PER_PAGE).map(ticketFor), more: list.length > PER_PAGE }
    })
    own.get('/api/v1/tickets/:id', as('/app/tickets'), async (req) => {
      const t = await getTicket(req)
      const live = t.status === 'active' ? await one(pool, `select r.name from routers r, jsonb_array_elements(r.active_list) a where r.org_id = $1 and a->>'code' = $2 limit 1`, req.org.id, t.code) : undefined
      return { ...ticketFor(t), host: t.login_host, password: t.password, mac: t.mac, bytes: t.bytes_done + t.bytes_last, batch_id: t.batch_id, live: live?.name ?? null }
    })
    own.get('/api/v1/lots', as('/app/tickets'), async (req) => {
      const list = await findBatches(req, Math.max(1, Number(query(req).page) || 1))
      return { list: list.slice(0, 20).map(batchFor), more: list.length > 20 }
    })
    own.get('/api/v1/lots/choix', as('/app/tickets/nouveau'), async (req) => {
      const [plans, routers, vendors] = await Promise.all([
        many(pool, 'select id, name, price, duration_s from plans where org_id = $1 and archived_at is null order by price', req.org.id),
        many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by name', req.org.id, req.scope),
        many(pool, 'select id, name from vendors where org_id = $1 and archived_at is null order by name', req.org.id),
      ])
      return { plans, routers, vendors, everywhere: routers.length > 1 && !req.scope }
    })
    own.get('/api/v1/lots/:id', as('/app/tickets'), async (req) => {
      const b = await getBatch(req)
      const [tickets, waiting] = await Promise.all([
        findTickets(req, '', { status: '', router: 0, vendor: 0, batch: b.id }, 1),
        one(pool, `select count(*) n from tickets where batch_id = $1 and status = 'new' and synced_at is null`, b.id),
      ])
      return { ...batchFor(b), used_n: b.used_n, waiting: waiting!.n, tickets: tickets.slice(0, PER_PAGE).map(ticketFor), more: tickets.length > PER_PAGE }
    })

    own.get('/api/v1/routeurs', as('/app/routeurs'), async (req) =>
      (await many(pool, `select * from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by state <> 'offline', name`, req.org.id, req.scope)).map(routerFor))
    own.get('/api/v1/routeurs/:id', as('/app/routeurs'), async (req) => {
      const r = await getRouter(req)
      const [events, ops] = await Promise.all([
        many(pool, 'select id, kind, at, gap_s from router_events where router_id = $1 order by at desc limit 12', r.id),
        one(pool, 'select count(*) n from router_ops where router_id = $1 and acked_at is null', r.id),
      ])
      return { ...routerFor(r), ...pick(r, 'board', 'version', 'uptime_s', 'clock_ok', 'active_list'), events, waiting: ops!.n }
    })

    own.get('/api/v1/vendeurs', as('/app/vendeurs'), async (req) =>
      (await many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where archived_at is null or debt <> 0 order by debt desc, name`, req.org.id)).map(vendorFor))
    own.get('/api/v1/vendeurs/:id', as('/app/vendeurs'), async (req) => {
      const v = await getVendor(req)
      const [payments, sales] = await Promise.all([
        many(pool, 'select id, amount, note, created_at, cancelled_at from vendor_payments where vendor_id = $1 order by id desc limit 30', v.id),
        many(pool, `select s.id, s.ticket_id, s.sold_at, s.amount, p.name plan, t.code, r.name router, r.timezone from sales s join plans p on p.id = s.plan_id join tickets t on t.id = s.ticket_id join routers r on r.id = s.router_id
          where s.vendor_id = $1 order by s.sold_at desc limit 20`, v.id),
      ])
      return { ...vendorFor(v), payments, sales }
    })

    own.get('/api/v1/alertes', as('/app/alertes'), async (req) => {
      const list = await many(pool, 'select id, text, at from notices where org_id = $1 order by id desc limit 100', req.org.id)
      if (list[0] && !req.org.demo) await run(pool, 'update users set seen_notice = greatest(seen_notice, $2) where id = $1', req.user.id, list[0].id)
      return list.map((n) => ({ ...n, fresh: n.id > req.user.seen_notice }))
    })
  })
}
