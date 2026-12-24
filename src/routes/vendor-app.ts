import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { loadOrg, mustBeActive, throttle } from '../auth.ts'
import { config, secure } from '../config.ts'
import { countries, phoneFor } from '../countries.ts'
import { checkPassword, hashPassword, sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, money, plural, when } from '../format.ts'
import { html, raw, type Raw } from '../html.ts'
import { body, found, id } from '../input.ts'
import { field, icon, options, shell } from '../layout.ts'
import { once, sessionToken } from '../mobile.ts'
import { loginLink, ticketMessage, whatsapp } from '../share.ts'
import { createVendorTicket, VENDOR_TOTALS } from '../tickets.ts'

declare module 'fastify' { interface FastifyRequest { vendor: Row } }

const COOKIE = 'wz_vendeur'
const dummy = hashPassword('comparaison à temps constant')

export const checkVendorPassword = (p: string) => {
  if (p.length < 6 || p.length > 200) throw new UserError('Choisissez un mot de passe d’au moins 6 caractères.')
  return p
}

export async function newVendorSession(vendorId: number): Promise<string> {
  const t = token(32)
  await run(pool, `insert into vendor_sessions (token_hash, vendor_id, expires_at) values ($1, $2, now() + interval '60 days')`, sha256(t), vendorId)
  return t
}
async function openVendorSession(reply: FastifyReply, vendorId: number) {
  const t = await newVendorSession(vendorId)
  reply.setCookie(COOKIE, t, { path: '/vendeur', httpOnly: true, sameSite: 'lax', secure, maxAge: 60 * 86400 })
}

/** Vérifie le téléphone et le mot de passe d'un vendeur. Sert au site et à l'application. */
export async function signInVendor(req: FastifyRequest): Promise<Row> {
  const b = body(req)
  const phone = phoneFor(String(b.country), String(b.phone ?? ''))
  if (!phone) throw new UserError('Ce numéro de téléphone n’est pas valable pour ce pays.')
  const limit = throttle(`vendeur:${req.ip}:${phone}`)
  // Un même vendeur peut travailler pour plusieurs gérants, avec un mot de passe pour chacun.
  const list = await many(pool, 'select id, pass_hash, suspended from vendors where phone = $1 and pass_hash is not null and archived_at is null order by id limit 5', phone)
  let v: Row | undefined
  for (const x of list.length ? list : [{ pass_hash: await dummy, id: 0 } as Row]) if (await checkPassword(String(b.password ?? ''), x.pass_hash) && x.id) v ??= x
  if (!v) { limit.fail(); throw new UserError('Téléphone ou mot de passe incorrect.', 401) }
  if (v.suspended) throw new UserError('Votre accès est suspendu. Contactez votre gérant.', 403)
  limit.clear()
  return v
}

export async function requireVendor(req: FastifyRequest, reply: FastifyReply) {
  const t = sessionToken(req, COOKIE)
  const v = t && await one(pool, `${VENDOR_TOTALS} where v.archived_at is null and not v.suspended and v.pass_hash is not null
    and v.id = (select vendor_id from vendor_sessions where token_hash = $1 and expires_at > now())`, sha256(t))
  if (!v) return reply.redirect('/vendeur/connexion')
  req.vendor = v
  req.org = (await loadOrg(v.org_id))!
  return once(req, reply)
}

const front = (title: string, content: Raw) => shell(title, html`<main id="main" class="portal"><p class="brand">${config.appName}</p><h1>${title}</h1>${content}</main>`, 'client')

function screen(req: FastifyRequest, reply: FastifyReply, title: string, content: Raw) {
  const path = req.url.split('?')[0]
  reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
  return shell(title, html`<main id="main" class="portal seller"><p class="brand">${req.org.name}</p>${content}</main>
<nav class="tabs show" aria-label="Menu">${([['/vendeur', 'Vendre', 'ticket'], ['/vendeur/ventes', 'Mes ventes', 'sales'], ['/vendeur/compte', 'Mon compte', 'vendor']] as const).map(([href, label, ic]) =>
    html`<a href="${href}" ${href === path ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span></a>`)}</nav>`, 'client')
}

/** Tickets que ce vendeur peut remettre tout de suite, du plus ancien au plus récent. */
export const STOCK = `from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
  where t.vendor_id = $1 and t.status = 'new' and t.handed_at is null and not t.suspended and t.synced_at is not null and r.deleted_at is null`

export const createdToday = async (db: any, v: Row, tz: string) => (await one(db, `select count(*) n from tickets where vendor_id = $1 and batch_id is null and status <> 'deleted' and (created_at at time zone $2)::date = (now() at time zone $2)::date`, v.id, tz))!.n

export default async function (app: FastifyInstance) {
  app.get('/vendeur/connexion', async (_req, reply) => reply.type('text/html').send(front('Espace vendeur', html`
    <form method="post" class="form">${field('Pays', html`<select name="country">${options(Object.entries(countries).map(([k, c]) => [k, `${c.name} (+${c.dial})`]), 'CI')}</select>`)}
      ${field('Votre téléphone', html`<input name="phone" type="tel" autocomplete="username" required>`)}
      ${field('Mot de passe', html`<input name="password" type="password" autocomplete="current-password" required>`)}<button class="btn">Se connecter</button></form>
    <p class="muted">Pas encore d’accès, ou mot de passe oublié ? Demandez un lien au gérant qui vous confie les tickets.</p>`)))

  app.post('/vendeur/connexion', async (req, reply) => {
    await openVendorSession(reply, (await signInVendor(req)).id)
    return reply.redirect('/vendeur')
  })

  const invite = (t: string) => one(pool, `select i.vendor_id, v.name, o.name org from vendor_invites i join vendors v on v.id = i.vendor_id join orgs o on o.id = v.org_id
    where i.token_hash = $1 and i.expires_at > now() and v.archived_at is null`, sha256(t))
  const expired = () => new UserError('Ce lien a déjà servi ou a expiré. Demandez-en un nouveau à votre gérant.', 404)
  app.get('/vendeur/acces/:token', async (req, reply) => {
    const i = await invite((req.params as any).token)
    if (!i) throw expired()
    return reply.type('text/html').send(front(`Bonjour ${i.name}`, html`<p>${i.org} vous donne un accès pour vendre vos tickets depuis ce téléphone. Choisissez un mot de passe.</p>
      <form method="post" class="form">${field('Mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="6" required>`, '6 caractères au moins.')}<button class="btn">Commencer</button></form>`))
  })
  app.post('/vendeur/acces/:token', async (req, reply) => {
    const hash = await hashPassword(checkVendorPassword(String(body(req).password ?? '')))
    const i = await one(pool, 'delete from vendor_invites where token_hash = $1 and expires_at > now() returning vendor_id', sha256((req.params as any).token))
    if (!i) throw expired()
    await run(pool, 'update vendors set pass_hash = $2 where id = $1', i.vendor_id, hash)
    await run(pool, 'delete from vendor_sessions where vendor_id = $1', i.vendor_id)
    await openVendorSession(reply, i.vendor_id)
    return reply.redirect('/vendeur')
  })

  await app.register(async (own) => {
    own.addHook('preHandler', requireVendor)

    own.get('/vendeur', async (req, reply) => {
      const v = req.vendor
      const u = req.org as any
      const [stock, plans, routers, used] = await Promise.all([
        many(pool, `select p.id, p.name, t.price, t.duration_s, t.everywhere, case when t.everywhere then 0 else r.id end router_id, case when t.everywhere then 'Tous les sites' else r.name end router, count(*) n ${STOCK}
          group by p.id, t.price, t.duration_s, t.everywhere, 6, 7 order by t.price, router`, v.id),
        v.can_create ? many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', v.org_id) : [],
        v.can_create ? many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and token_hash is not null order by name', v.org_id) : [],
        createdToday(pool, v, req.org.timezone),
      ])
      return screen(req, reply, 'Vendre', html`<h1>Vendre un ticket</h1>
        ${stock.length ? html`<div class="plans">${stock.map((s) => html`<form method="post" action="/vendeur/vendre"><input type="hidden" name="plan" value="${s.id}"><input type="hidden" name="router" value="${s.router_id}"><input type="hidden" name="price" value="${s.price}">
          <button class="ticket"><strong>${money(s.price, u)}</strong><b>${s.name}</b><span>${duration(s.duration_s)} · ${s.router}</span><span>${plural(s.n, 'ticket')} en main</span><em>Vendre</em></button></form>`)}</div>`
          : html`<p>${v.can_create ? 'Vous n’avez pas de ticket en main. Créez-en un ci-dessous.' : 'Vous n’avez plus de ticket en main. Demandez un nouveau lot à votre gérant.'}</p>`}
        ${v.can_create && plans.length && routers.length ? html`<form method="post" action="/vendeur/creer" class="form card"><h2>Créer un ticket</h2>
          ${field('Forfait', html`<select name="plan">${options(plans.map((p) => [p.id, `${p.name}, ${money(p.price, u)}, ${duration(p.duration_s)}`]))}</select>`)}
          ${field('Site', html`<select name="router">${options(routers.map((r) => [r.id, r.name]))}</select>`)}
          <button class="btn">Créer et vendre</button>${v.daily_limit ? html`<p class="muted">${used} créés sur ${v.daily_limit} permis aujourd’hui.</p>` : ''}</form>` : ''}`)
    })

    own.post('/vendeur/vendre', async (req, reply) => {
      const b = body(req)
      // L'application choisit elle-même le ticket : elle a pu le remettre pendant une coupure de réseau, à l'heure `at`.
      if (b.ticket) {
        const at = new Date(Number(b.at) || Date.now())
        if (Number.isNaN(at.getTime())) throw new UserError('Date de vente non valable.')
        const sold = await one(pool, `update tickets set handed_at = least(now(), greatest(created_at, $3::timestamptz)) where id = $1 and vendor_id = $2 and handed_at is null and status <> 'deleted' returning id`, id(b.ticket), req.vendor.id, at)
        if (!sold) throw new UserError('Ce ticket a déjà été remis à un autre client, ou votre gérant l’a repris.', 409)
        return reply.redirect(`/vendeur/tickets/${sold.id}`)
      }
      const t = await one(pool, `update tickets set handed_at = now() where id = (select t.id ${STOCK} and p.id = $2 and t.price = $4 and (($3 = 0 and t.everywhere) or (t.router_id = $3 and not t.everywhere))
        order by t.id limit 1 for update of t skip locked) returning id`, req.vendor.id, id(b.plan), Number(b.router) || 0, Number(b.price) || 0)
      if (!t) throw new UserError('Il n’y a plus de ticket de ce type en main.')
      return reply.redirect(`/vendeur/tickets/${t.id}`)
    })

    own.post('/vendeur/creer', async (req, reply) => {
      const b = body(req)
      mustBeActive(req.org)
      const t = await tx(async (db) => {
        // Verrou : deux ventes en même temps ne doivent pas dépasser la limite.
        await one(db, 'select id from vendors where id = $1 for update', req.vendor.id)
        const v = (await one(db, `${VENDOR_TOTALS} where v.id = $1`, req.vendor.id))!
        if (!v.can_create || v.suspended) throw new UserError('Votre gérant ne vous a pas donné ce droit.', 403)
        const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), v.org_id))
        const router = found(await one(db, 'select * from routers where id = $1 and org_id = $2 and deleted_at is null and token_hash is not null', id(b.router), v.org_id))
        if (v.daily_limit && await createdToday(db, v, req.org.timezone) >= v.daily_limit) throw new UserError(`Vous avez atteint votre limite de ${plural(v.daily_limit, 'ticket')} pour aujourd’hui.`)
        if (v.credit_limit && v.debt + v.stock + plan.price > v.credit_limit) throw new UserError(`Vous atteignez votre plafond de ${money(v.credit_limit, req.org as any)}. Versez une partie de votre dette au gérant pour continuer.`)
        return createVendorTicket(db, plan, router.id, v.id)
      })
      return reply.redirect(`/vendeur/tickets/${t.id}`)
    })

    const mine = async (req: FastifyRequest) => found(await one(pool, `select t.*, p.name plan, r.name router, r.login_host, r.timezone from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
      where t.id = $1 and t.vendor_id = $2 and t.status <> 'deleted' and (t.handed_at is not null or t.status <> 'new')`, id((req.params as any).id), req.vendor.id))

    own.get('/vendeur/tickets/:id', async (req, reply) => {
      const t = await mine(req)
      const link = loginLink(t.login_host, t.code)
      return screen(req, reply, 'Ticket', html`<h1>${t.status === 'new' ? 'Ticket à remettre' : 'Ticket utilisé'}</h1>
        <div class="stub big"><strong>${t.code}</strong><span>${t.plan} · ${duration(t.duration_s)} · ${money(t.price, req.org as any)}</span></div>
        ${t.status === 'new' && !t.synced_at ? html`<div data-poll="/vendeur/tickets/${t.id}/etat" data-state="0"><p class="waiting" role="status">Activation sur le Wi-Fi, moins d’une minute…</p></div>` : ''}
        ${t.status === 'new' ? html`<a class="btn" target="_blank" rel="noopener" href="${whatsapp(ticketMessage(req.org, t, t.login_host))}">Envoyer par WhatsApp</a>
          ${link ? html`<details><summary>Montrer un QR code</summary><div class="qrcode">${raw(await QRCode.toString(link, { type: 'svg', margin: 2 }))}</div><p class="muted">Le client le scanne une fois connecté au Wi-Fi.</p></details>` : ''}
          <form method="post" action="/vendeur/tickets/${t.id}/annuler" data-confirm="Reprendre ce ticket ? Faites-le seulement si le client ne l’a pas pris."><button class="btn quiet">Le client ne l’a pas pris</button></form>`
        : html`<p>Première connexion : ${when(t.activated_at, t.timezone)}. Fin : ${when(t.expires_at, t.timezone)}.</p>`}
        <p><a href="/vendeur">Vendre un autre ticket</a></p>`)
    })
    own.get('/vendeur/tickets/:id/etat', async (req) => ({ state: (await mine(req)).synced_at ? '1' : '0' }))
    own.post('/vendeur/tickets/:id/annuler', async (req, reply) => {
      await run(pool, `update tickets set handed_at = null where id = $1 and vendor_id = $2 and status = 'new'`, id((req.params as any).id), req.vendor.id)
      return reply.redirect('/vendeur')
    })

    own.get('/vendeur/ventes', async (req, reply) => {
      const v = req.vendor
      const u = req.org as any
      const [list, sums] = await Promise.all([
        many(pool, `select t.id, t.code, t.status, t.handed_at, t.activated_at, t.price, p.name plan, r.timezone from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
          where t.vendor_id = $1 and t.status <> 'deleted' and (t.handed_at is not null or t.activated_at is not null) order by coalesce(t.handed_at, t.activated_at) desc limit 60`, v.id),
        one(pool, `select coalesce(sum(amount) filter (where d = today), 0)::bigint today, count(*) filter (where d = today) today_n, coalesce(sum(amount) filter (where date_trunc('month', d) = date_trunc('month', today)), 0)::bigint this_month
          from (select amount, (sold_at at time zone $2)::date d, (now() at time zone $2)::date today from sales where vendor_id = $1 and sold_at > now() - interval '33 days') x`, v.id, req.org.timezone),
      ])
      return screen(req, reply, 'Mes ventes', html`<h1>Mes ventes</h1><section class="card"><dl class="facts"><div><dt>Aujourd’hui</dt><dd><b>${money(sums!.today, u)}</b>, ${plural(sums!.today_n, 'ticket')}</dd></div><div><dt>Ce mois-ci</dt><dd><b>${money(sums!.this_month, u)}</b></dd></div></dl></section>
        <p class="muted">Une vente compte quand le client se connecte pour la première fois.</p>
        ${list.length ? html`<section class="card"><ul class="rows">${list.map((t) => html`<li><div><a href="/vendeur/tickets/${t.id}"><b class="code">${t.code}</b></a><small>${t.plan} · ${when(t.handed_at ?? t.activated_at, t.timezone)}${t.status === 'new' ? ' · pas encore utilisé' : ''}</small></div><span>${money(t.price, u)}</span></li>`)}</ul></section>` : html`<p>Aucune vente pour le moment.</p>`}`)
    })

    own.get('/vendeur/compte', async (req, reply) => {
      const v = req.vendor
      const u = req.org as any
      const pays = await many(pool, 'select * from vendor_payments where vendor_id = $1 and cancelled_at is null order by id desc limit 20', v.id)
      return screen(req, reply, 'Mon compte', html`<h1>${v.name}</h1><section class="card"><dl class="facts"><div><dt>${v.debt < 0 ? 'Votre avance' : 'À verser au gérant'}</dt><dd><b>${money(Math.abs(v.debt), u)}</b></dd></div><div><dt>Votre commission</dt><dd>${money(v.commission, u)} (${v.commission_pct.toLocaleString('fr-FR')} %)</dd></div>
          <div><dt>Tickets en main</dt><dd>${v.stock_n}, soit ${money(v.stock, u)}</dd></div>${v.credit_limit ? html`<div><dt>Votre plafond</dt><dd>${money(v.credit_limit, u)}</dd></div>` : ''}</dl></section>
        ${pays.length ? html`<section class="card"><h2>Vos versements</h2><ul class="rows">${pays.map((p) => html`<li><span>${when(p.created_at, req.org.timezone)}</span><b>${money(p.amount, u)}</b></li>`)}</ul></section>` : ''}
        ${req.org.phone ? html`<a class="btn quiet" href="tel:+${req.org.phone}">Appeler le gérant</a>` : ''}
        <form method="post" action="/vendeur/deconnexion"><button class="btn quiet">Se déconnecter</button></form>`)
    })
    own.post('/vendeur/deconnexion', async (req, reply) => {
      await run(pool, 'delete from vendor_sessions where token_hash = $1', sha256(sessionToken(req, COOKIE)!))
      reply.clearCookie(COOKIE, { path: '/vendeur' })
      return reply.redirect('/vendeur/connexion')
    })
  })
}
