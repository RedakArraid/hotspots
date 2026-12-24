import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { many, pool, type Row } from '../db.ts'
import { duration, FOREVER, plural, roughly, volume } from '../format.ts'
import { html, raw } from '../html.ts'
import { query } from '../input.ts'
import { guideLink, options, page } from '../layout.ts'

const SORT: Record<string, [string, string]> = {
  fin: ['Fin la plus proche', 't.expires_at nulls last'], donnees: ['Plus gros volume', "(a->>'down')::bigint + (a->>'up')::bigint desc"], duree: ['Connectés depuis longtemps', "(a->>'s')::bigint desc"],
}

/** Clients en ligne sur tous les routeurs, et plus gros consommateurs. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/connectes', async (req, reply) => {
    const q = query(req)
    const sort = Object.hasOwn(SORT, q.tri ?? '') ? q.tri! : 'fin'
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 40)
    const only = Number(q.routeur) || 0
    const [list, heavy, routers] = await Promise.all([
      many(pool, `select a->>'code' code, a->>'mac' mac, (a->>'s')::bigint s, (a->>'up')::bigint up, (a->>'down')::bigint down, a->>'ip' ip, r.id router_id, r.name router, t.id, t.expires_at, t.duration_s, t.quota_mb, t.bytes_done + t.bytes_last used, p.name plan, p.lock_device, c.name customer, c.id customer_id
        from routers r cross join jsonb_array_elements(r.active_list) a left join tickets t on t.org_id = r.org_id and t.code = a->>'code' left join plans p on p.id = t.plan_id left join customers c on c.ticket_id = t.id
        where r.org_id = $1 and r.state = 'online' and r.deleted_at is null and ($2::bigint[] is null or r.id = any($2)) and ($3 = '' or lower(a->>'code' || ' ' || (a->>'mac') || ' ' || coalesce(c.name, '') || ' ' || coalesce(a->>'ip', '')) like '%' || $3 || '%') and ($4 = 0 or r.id = $4)
        order by ${SORT[sort]![1]} limit 500`, req.org.id, req.scope, search.replace(/[%_\\]/g, '\\$&'), only),
      many(pool, `select t.mac, sum(t.bytes_done + t.bytes_last)::bigint used, count(*) n, max(t.activated_at) last from tickets t
        where t.org_id = $1 and t.activated_at > now() - interval '7 days' and t.mac is not null and ($2::bigint[] is null or t.router_id = any($2)) group by t.mac having sum(t.bytes_done + t.bytes_last) > 0 order by used desc limit 10`, req.org.id, req.scope),
      many(pool, `select id, name, active_count, jsonb_array_length(active_list) shown from routers where org_id = $1 and state = 'online' and deleted_at is null and ($2::bigint[] is null or id = any($2))`, req.org.id, req.scope),
    ])
    const total = routers.reduce((n, r) => n + r.active_count, 0)
    const hidden = routers.some((r) => r.active_count > r.shown)
    const left = (c: Row) => !c.id ? 'Hors plateforme' : c.duration_s >= FOREVER ? 'Sans limite' : c.expires_at ? roughly(Math.max(0, (c.expires_at.getTime() - Date.now()) / 1000)) : duration(c.duration_s)
    return page(req, reply, 'Clients connectés', html`
      <form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Code, nom, adresse MAC ou IP" aria-label="Chercher un client connecté">${routers.length > 1 ? html`<select name="routeur" aria-label="Routeur">${options([['', 'Tous les routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])], only || '')}</select>` : ''}<select name="tri" aria-label="Trier">${options(Object.entries(SORT).map(([k, v]) => [k, v[0]]), sort)}</select><button class="btn quiet">Afficher</button></form>
      ${guideLink('connectes')}<div data-refresh><section class="card"><h2>${plural(total, 'client')} en ligne <span class="muted">sur ${plural(routers.length, 'routeur')}</span></h2>
      ${list.length ? html`<div class="scroll"><table><thead><tr><th>Ticket</th><th>Routeur</th><th>Temps restant</th><th>Connecté depuis</th><th class="n">Volume</th><th>Appareil</th><th></th></tr></thead><tbody>
        ${list.map((c) => html`<tr><td class="code">${c.id ? html`<a href="/app/tickets/${c.id}"><b>${c.code}</b></a>` : c.code}<br><small>${c.customer ?? c.plan}</small></td><td>${c.router}</td><td>${left(c)}</td><td>${roughly(c.s)}</td><td class="n">${volume(c.down + c.up)}${c.quota_mb ? html`<br><small>${volume(c.used)} sur ${volume(c.quota_mb * 1048576)}</small>` : ''}</td><td class="code">${c.mac}${c.ip ? html`<br><small>${c.ip}</small>` : ''}</td>
          <td class="acts"><form method="post" action="/app/routeurs/${c.router_id}/deconnecter"><input type="hidden" name="code" value="${c.code}"><button class="linkish">Déconnecter</button></form>
          ${c.id && c.lock_device ? html`<form method="post" action="/app/tickets/${c.id}/liberer" data-confirm="Libérer l’appareil du ticket ${c.code} ?"><button class="linkish">Libérer l’appareil</button></form>` : ''}
          ${c.mac && !req.scope ? html`<form method="post" action="/app/routeurs/appareils" data-confirm="Bloquer ${c.mac} sur tous vos routeurs ?"><input type="hidden" name="mac" value="${c.mac}"><input type="hidden" name="note" value="Bloqué depuis ${c.router}, ticket ${c.code}"><button class="linkish bad">Bloquer</button></form>` : ''}</td></tr>`)}</tbody></table></div>`
        : html`<p class="muted">${search || only ? 'Aucun client connecté ne correspond.' : 'Personne n’est connecté en ce moment.'}</p>`}
      ${hidden ? html`<p class="muted">Seuls les 200 premiers de chaque routeur sont listés.</p>` : ''}</section></div>
      <section class="card"><h2>Plus gros consommateurs <span class="muted">7 derniers jours</span></h2>${heavy.length ? html`<table><thead><tr><th>Appareil</th><th class="n">Tickets</th><th class="n">Volume</th></tr></thead><tbody>${heavy.map((h) => html`<tr><td class="code"><a href="/app/tickets?q=${h.mac}">${h.mac}</a></td><td class="n">${h.n}</td><td class="n"><b>${volume(h.used)}</b></td></tr>`)}</tbody></table>` : html`<p class="muted">Le volume est relevé pendant les connexions. Rien à montrer pour le moment.</p>`}</section>`,
    html`<a class="btn quiet" href="/app/routeurs/appareils" ${req.scope ? raw('hidden') : ''}>Appareils bloqués ou autorisés</a>`)
  })
}
