import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { many, pool, type Row } from '../db.ts'
import { money, when } from '../format.ts'
import { html } from '../html.ts'
import { query } from '../input.ts'
import { badge, empty, page } from '../layout.ts'

const STATUS: Record<string, [string, 'ok' | 'bad' | 'wait' | 'off']> = {
  new: ['Pas utilisé', 'off'], active: ['En cours', 'ok'], expired: ['Terminé', 'wait'], deleted: ['Supprimé', 'bad'],
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/recherche', async (req, reply) => {
    const q = (query(req).q ?? '').trim().slice(0, 80)
    if (!q) {
      return page(req, reply, 'Recherche', html`
        <form method="get" class="filters card" style="margin-bottom:0">
          <input name="q" type="search" placeholder="Code ticket, compte client, adresse MAC, IP, vendeur ou routeur…" autofocus style="flex:1;min-width:240px">
          <button class="btn">Chercher</button>
        </form>`)
    }

    const like = `%${q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`
    const macLike = `%${q.replaceAll('-', ':').toUpperCase().replace(/[%_\\]/g, '\\$&')}%`

    const [tickets, accounts, vendors, routers, blocked, allRouters] = await Promise.all([
      many(pool, `select t.id, t.code, t.status, t.price, t.mac, t.expires_at, p.name plan, r.name router, r.timezone
        from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
        where t.org_id = $1 and (lower(t.code) like $2 or upper(coalesce(t.mac, '')) like $3)
        order by t.id desc limit 10`, req.org.id, like, macLike),
      many(pool, `select a.id, a.username, a.status, a.mac, p.name plan, r.name router
        from client_accounts a join plans p on p.id = a.plan_id left join routers r on r.id = a.router_id
        where a.org_id = $1 and (lower(a.username) like $2 or upper(coalesce(a.mac, '')) like $3)
        order by a.id desc limit 10`, req.org.id, like, macLike),
      many(pool, `select id, name, phone, suspended from vendors where org_id = $1 and (lower(name) like $2 or phone like $2) order by name limit 10`, req.org.id, like),
      many(pool, `select id, name, place, state, active_count from routers where org_id = $1 and deleted_at is null and (lower(name) like $2 or lower(place) like $2) order by name limit 10`, req.org.id, like),
      many(pool, `select id, mac, note from blocked_devices where org_id = $1 and upper(mac) like $2 limit 10`, req.org.id, macLike),
      many(pool, `select id, name, active_list from routers where org_id = $1 and deleted_at is null and state = 'online'`, req.org.id),
    ])

    const needle = q.toLowerCase()
    const macNeedle = q.replaceAll('-', ':').toUpperCase()
    const live: Row[] = allRouters.flatMap((r) =>
      ((Array.isArray(r.active_list) ? r.active_list : []) as Row[])
        .filter((a) => String(a.code ?? '').toLowerCase().includes(needle) || String(a.mac ?? '').toUpperCase().includes(macNeedle) || String(a.ip ?? '').includes(needle))
        .map((a) => ({ ...a, routerId: r.id, router: r.name }))
    ).slice(0, 10)

    const total = tickets.length + accounts.length + vendors.length + routers.length + blocked.length + live.length
    const u = req.org as any

    return page(req, reply, `Recherche : « ${q} »`, html`
      <form method="get" class="filters">
        <input name="q" type="search" value="${q}" placeholder="Code, compte, MAC, vendeur, routeur…" style="flex:1;min-width:240px">
        <button class="btn quiet">Chercher</button>
      </form>
      ${total === 0 ? empty('Aucun résultat', `Rien ne correspond à « ${q} » dans vos tickets, comptes, appareils, vendeurs ou routeurs.`) : html`
        ${live.length ? html`<section class="card"><h2>Connectés en ce moment</h2><ul class="rows">${live.map((a) => html`<li>
          <div><b class="code">${a.code}</b><small>${a.router} · ${a.ip || '—'} · <span class="code">${a.mac || '—'}</span></small></div>
          <div class="acts">
            <form method="post" action="/app/routeurs/${a.routerId}/deconnecter"><input type="hidden" name="code" value="${a.code}"><button class="btn quiet small">Déconnecter</button></form>
            ${a.mac ? html`<form method="post" action="/app/clients-connectes/bloquer" data-confirm="Bloquer ${a.mac} sur tous vos routeurs ?"><input type="hidden" name="mac" value="${a.mac}"><input type="hidden" name="note" value="Bloqué depuis la recherche"><button class="linkish bad">Bloquer</button></form>` : ''}
          </div>
        </li>`)}</ul></section>` : ''}

        ${blocked.length ? html`<section class="card"><h2>Appareils bloqués</h2><ul class="rows">${blocked.map((b) => html`<li>
          <div><b class="code">${b.mac}</b><small>${b.note || 'Bloqué sur tous vos routeurs'}</small></div>
          <form method="post" action="/app/routeurs/appareils/${b.id}/debloquer"><button class="btn quiet small">Débloquer</button></form>
        </li>`)}</ul></section>` : ''}

        ${tickets.length ? html`<section class="card"><h2>Tickets</h2><ul class="rows">${tickets.map((t) => html`<li>
          <div><b class="code">${t.code}</b> <button type="button" class="copy-mini" data-copy-text="${t.code}">Copier</button>
            <small>${t.plan} · ${t.router} · ${money(t.price, u)}${t.expires_at ? ` · fin ${when(t.expires_at, t.timezone)}` : ''}</small></div>
          <div class="acts">${badge(STATUS[t.status]![1], STATUS[t.status]![0])}
            ${t.status === 'active' ? html`<form method="post" action="/app/tickets/${t.id}/couper" data-confirm="Couper le ticket ${t.code} ?"><button class="linkish bad">Couper</button></form>` : ''}</div>
        </li>`)}</ul></section>` : ''}

        ${accounts.length ? html`<section class="card"><h2>Comptes clients</h2><ul class="rows">${accounts.map((a) => html`<li>
          <div><a href="/app/comptes-clients/${a.id}"><b>${a.username}</b></a><small>${a.plan} · ${a.router ?? 'Tous les routeurs'}</small></div>
          ${badge(a.status === 'active' ? 'ok' : a.status === 'suspended' ? 'bad' : 'wait', a.status === 'active' ? 'Actif' : a.status === 'suspended' ? 'Suspendu' : 'Expiré')}
        </li>`)}</ul></section>` : ''}

        ${vendors.length ? html`<section class="card"><h2>Vendeurs</h2><ul class="rows">${vendors.map((v) => html`<li>
          <div><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a>${v.phone ? html`<small>+${v.phone}</small>` : ''}</div>
          ${v.suspended ? badge('bad', 'Suspendu') : badge('ok', 'Actif')}
        </li>`)}</ul></section>` : ''}

        ${routers.length ? html`<section class="card"><h2>Routeurs</h2><ul class="rows">${routers.map((r) => html`<li>
          <div><a href="/app/routeurs/${r.id}"><b>${r.name}</b></a><small>${r.place || '—'} · ${r.active_count} connecté${r.active_count > 1 ? 's' : ''}</small></div>
          ${badge(r.state === 'online' ? 'ok' : r.state === 'offline' ? 'bad' : 'wait', r.state === 'online' ? 'En ligne' : r.state === 'offline' ? 'Hors ligne' : 'À relier')}
        </li>`)}</ul></section>` : ''}
      `}`)
  })
}
