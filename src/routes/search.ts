import type { FastifyInstance } from 'fastify'
import { may } from '../access.ts'
import { requireOrg } from '../auth.ts'
import { many, pool } from '../db.ts'
import { when } from '../format.ts'
import { html } from '../html.ts'
import { query } from '../input.ts'
import { badge, empty, page } from '../layout.ts'
import { stateBadge } from './dashboard.ts'
import { findTickets, statusBadge } from './tickets.ts'

const MOST = 10

/** Cherche partout à la fois. Chaque partie suit les droits de la page qu'elle résume. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/recherche', async (req, reply) => {
    const q = (query(req).q ?? '').trim().toLowerCase().slice(0, 60)
    const form = html`<form method="get" class="filters"><input name="q" type="search" value="${q}" placeholder="Code, adresse MAC, client, vendeur ou routeur" aria-label="Chercher partout" ${q ? '' : html`autofocus`}><button class="btn quiet">Chercher</button></form>`
    if (!q) return page(req, reply, 'Recherche', form)
    const org = req.org.id
    const like = (s: string) => `%${s.replace(/[%_\\]/g, '\\$&')}%`
    // Un numéro se tape avec ou sans espaces, avec ou sans le « + ».
    const text = like(q), phone = like(q.replace(/[\s+.-]/g, '')), mac = like(q.replaceAll('-', ':'))
    const can = (path: string) => may(req.user, path)
    const [live, tickets, clients, vendors, routers, devices] = await Promise.all([
      can('/app/connectes') ? many(pool, `select a->>'code' code, a->>'mac' mac, r.name router, t.id from routers r cross join jsonb_array_elements(r.active_list) a left join tickets t on t.org_id = r.org_id and t.code = a->>'code'
        where r.org_id = $1 and r.state = 'online' and r.deleted_at is null and ($2::bigint[] is null or r.id = any($2)) and (lower(a->>'code') like $3 or lower(a->>'mac') like $4) limit ${MOST}`, org, req.scope, text, mac) : [],
      can('/app/tickets') ? findTickets(req, q.slice(0, 40), { status: '', router: 0, vendor: 0, batch: 0 }, 1) : [],
      can('/app/clients') ? many(pool, `select c.id, c.name, c.phone, t.code from customers c join tickets t on t.id = c.ticket_id where c.org_id = $1 and c.archived_at is null and (lower(c.name) like $2 or lower(t.code) like $2 or (c.phone <> '' and c.phone like $3)) order by c.name limit ${MOST}`, org, text, phone) : [],
      can('/app/vendeurs') ? many(pool, `select id, name, phone, suspended from vendors where org_id = $1 and archived_at is null and (lower(name) like $2 or (phone <> '' and phone like $3)) order by name limit ${MOST}`, org, text, phone) : [],
      can('/app/routeurs') ? many(pool, `select * from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) and (lower(name) like $3 or lower(place) like $3) order by name limit ${MOST}`, org, req.scope, text) : [],
      can('/app/routeurs/appareils') ? many(pool, `select mac, note, allowed from devices where org_id = $1 and (lower(mac) like $2 or lower(note) like $3) order by id desc limit ${MOST}`, org, mac, text) : [],
    ])
    const part = (title: string, rows: unknown[], more?: string) => rows.length ? html`<section class="card"><div class="card-head"><h2>${title}</h2>${more && rows.length >= MOST ? html`<a href="${more}">Tout voir</a>` : ''}</div><ul class="rows">${rows}</ul></section>` : ''
    const found = live.length + tickets.length + clients.length + vendors.length + routers.length + devices.length
    return page(req, reply, 'Recherche', html`${form}${found ? html`
      ${part('Connectés en ce moment', live.map((a) => html`<li><div>${a.id ? html`<a class="code" href="/app/tickets/${a.id}"><b>${a.code}</b></a>` : html`<b class="code">${a.code}</b>`}<small>${a.router}${a.mac ? html` · <span class="code">${a.mac}</span>` : ''}</small></div>${badge('ok', 'Connecté')}</li>`))}
      ${part('Tickets', tickets.slice(0, MOST).map((t) => html`<li><div><a class="code" href="/app/tickets/${t.id}"><b>${t.code}</b></a> <button type="button" class="copy-mini" data-copy-text="${t.code}">Copier</button><small>${t.plan} · ${t.router}${t.expires_at ? ` · fin ${when(t.expires_at, t.timezone)}` : ''}</small></div>${statusBadge(t)}</li>`), `/app/tickets?q=${encodeURIComponent(q)}`)}
      ${part('Clients réguliers', clients.map((c) => html`<li><div><a href="/app/clients/${c.id}"><b>${c.name}</b></a><small>${c.code}${c.phone ? ` · +${c.phone}` : ''}</small></div></li>`), `/app/clients?q=${encodeURIComponent(q)}`)}
      ${part('Vendeurs', vendors.map((v) => html`<li><div><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a>${v.phone ? html`<small>+${v.phone}</small>` : ''}</div>${v.suspended ? badge('bad', 'Suspendu') : ''}</li>`), `/app/vendeurs?q=${encodeURIComponent(q)}`)}
      ${part('Routeurs', routers.map((r) => html`<li><div><a href="/app/routeurs/${r.id}"><b>${r.name}</b></a><small>${r.place}</small></div>${stateBadge(r)}</li>`), '/app/routeurs')}
      ${part('Appareils', devices.map((d) => html`<li><div><a class="code" href="/app/routeurs/appareils"><b>${d.mac}</b></a><small>${d.note}</small></div>${d.allowed ? badge('ok', 'Toujours autorisé') : badge('bad', 'Bloqué')}</li>`), '/app/routeurs/appareils')}`
      : empty('Aucun résultat', `Rien ne correspond à « ${q} ».`)}`)
  })
}
