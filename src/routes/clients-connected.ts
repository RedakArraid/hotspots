import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, pool, run, tx, type Row } from '../db.ts'
import { duration, roughly } from '../format.ts'
import { html } from '../html.ts'
import { body, mac, query, text } from '../input.ts'
import { badge, empty, flash, guideLink, options, page, pager } from '../layout.ts'
import { pushAll } from '../ops.ts'

const PER_PAGE = 25
const mega = (bytes: number) => `${(bytes / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: bytes < 10485760 ? 1 : 0 })} Mo`

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/clients-connectes', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 64)
    const routerFilter = Number(q.routeur) || 0
    const pageNo = Math.max(1, Number(q.page) || 1)

    const [routers, tickets, accounts] = await Promise.all([
      many(pool, `select id, name, state, active_count, active_list, timezone from routers where org_id = $1 and deleted_at is null order by name`, req.org.id),
      many(pool, `select code, expires_at from tickets where org_id = $1 and status = 'active'`, req.org.id),
      many(pool, `select username, expires_at from client_accounts where org_id = $1 and status = 'active'`, req.org.id),
    ])

    const ticketMap = new Map(tickets.map((t) => [t.code, t]))
    const accountMap = new Map(accounts.map((a) => [a.username, a]))

    interface ActiveRow {
      routerId: number
      router: string
      code: string
      kind: 'Ticket' | 'Compte'
      mac: string
      ip: string
      s: number
      up: number
      down: number
      expiresAt: Date | null
    }

    const all: ActiveRow[] = []
    for (const r of routers) {
      if (routerFilter && r.id !== routerFilter) continue
      const list = Array.isArray(r.active_list) ? (r.active_list as Row[]) : []
      for (const a of list) {
        const code = String(a.code ?? '')
        const acct = accountMap.get(code)
        const tkt = ticketMap.get(code)
        const row: ActiveRow = {
          routerId: r.id,
          router: r.name,
          code,
          kind: acct ? 'Compte' : 'Ticket',
          mac: String(a.mac ?? ''),
          ip: String(a.ip ?? ''),
          s: Number(a.s ?? 0),
          up: Number(a.up ?? 0),
          down: Number(a.down ?? 0),
          expiresAt: (acct?.expires_at ?? tkt?.expires_at) ? new Date(acct?.expires_at ?? tkt?.expires_at) : null,
        }
        if (search) {
          const hay = `${row.code} ${row.mac} ${row.ip} ${row.router}`.toLowerCase()
          if (!hay.includes(search)) continue
        }
        all.push(row)
      }
    }

    const start = (pageNo - 1) * PER_PAGE
    const slice = all.slice(start, start + PER_PAGE)
    const more = all.length > start + PER_PAGE
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])

    return page(req, reply, 'Clients connectés', html`
      ${guideLink('clients-connectes', 2)}
      <div data-refresh>
        <form class="filters" method="get">
          <input name="q" type="search" value="${search}" placeholder="Code, compte, IP ou MAC" aria-label="Rechercher un client">
          <select name="routeur" aria-label="Routeur">${options([['', 'Tous les routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])], routerFilter || '')}</select>
          <button class="btn quiet">Filtrer</button>
          ${search || routerFilter ? html`<a href="/app/clients-connectes">Effacer</a>` : ''}
          <span class="muted" style="margin-left:auto">${all.length.toLocaleString('fr-FR')} appareil${all.length > 1 ? 's' : ''} affiché${all.length > 1 ? 's' : ''}</span>
        </form>
        ${slice.length ? html`<section class="card scroll"><table>
          <thead><tr><th>Utilisateur</th><th>Routeur</th><th>IP / MAC</th><th>Durée / Restant</th><th class="n">Consommation</th><th></th></tr></thead>
          <tbody>${slice.map((a) => {
            const leftS = a.expiresAt ? Math.round((a.expiresAt.getTime() - Date.now()) / 1000) : null
            return html`<tr>
              <td><span class="code"><b>${a.code}</b></span> <button type="button" class="copy-mini" data-copy-text="${a.code}">Copier</button><br><small>${badge(a.kind === 'Compte' ? 'ok' : 'off', a.kind)}</small></td>
              <td><a href="/app/routeurs/${a.routerId}">${a.router}</a></td>
              <td class="code">${a.ip || '—'}<br><small>${a.mac || '—'}</small></td>
              <td>${duration(a.s)}<br><small>${leftS !== null ? (leftS > 0 ? `Reste ${roughly(leftS)}` : 'Expiré') : 'Sans limite'}</small></td>
              <td class="n"><b>${mega(a.up + a.down)}</b><br><small>↓ ${mega(a.down)} · ↑ ${mega(a.up)}</small></td>
              <td class="acts">
                <form method="post" action="/app/routeurs/${a.routerId}/deconnecter"><input type="hidden" name="code" value="${a.code}"><button class="btn quiet small">Déconnecter</button></form>
                ${a.mac ? html`<form method="post" action="/app/clients-connectes/bloquer" data-confirm="Bloquer ${a.mac} sur tous vos routeurs ?"><input type="hidden" name="mac" value="${a.mac}"><input type="hidden" name="note" value="Bloqué depuis ${a.router}, ${a.code}"><button class="linkish bad">Bloquer</button></form>` : ''}
              </td>
            </tr>`
          })}</tbody>
        </table></section>${pager(params, pageNo, more)}` : empty('Aucun client connecté', 'Les appareils actifs sur vos routeurs en ligne apparaîtront ici automatiquement.')}
      </div>`)
  })

  app.post('/app/clients-connectes/bloquer', async (req, reply) => {
    const b = body(req)
    const m = mac(text(b, 'mac', 'Adresse MAC', 30))
    const note = text(b, 'note', 'Note', 120, false)
    await tx(async (db) => {
      await run(db, 'insert into blocked_devices (org_id, mac, note) values ($1, $2, $3) on conflict (org_id, mac) do update set note = excluded.note', req.org.id, m, note)
      await pushAll(db, req.org.id, `B|${m}|`)
      await log(db, req.org.id, req.user.email, `Appareil ${m} bloqué depuis Clients connectés.`)
    })
    flash(reply, `L’appareil ${m} est bloqué sur tous vos routeurs.`)
    return reply.redirect('/app/clients-connectes')
  })
}
