import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { many, pool, run } from '../db.ts'
import { when } from '../format.ts'
import { html } from '../html.ts'
import { id, query } from '../input.ts'
import { empty, flash, page, pager } from '../layout.ts'

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/notifications', async (req, reply) => {
    const q = query(req)
    const unreadOnly = q.filtre === 'non-lues'
    const pageNo = Math.max(1, Number(q.page) || 1)
    const list = await many(pool, `select * from notifications where org_id = $1 and ($2 = false or read_at is null) order by id desc limit 51 offset $3`,
      req.org.id, unreadOnly, (pageNo - 1) * 50)
    const params = new URLSearchParams(unreadOnly ? { filtre: 'non-lues' } : {})

    return page(req, reply, 'Notifications', html`
      <div class="pills">
        <a class="pill" href="/app/notifications" aria-current="${!unreadOnly ? 'true' : 'false'}">Toutes</a>
        <a class="pill" href="/app/notifications?filtre=non-lues" aria-current="${unreadOnly ? 'true' : 'false'}">Non lues</a>
      </div>
      ${list.length ? html`<section class="card"><ul class="rows">${list.slice(0, 50).map((n) => html`<li class="${n.read_at ? '' : 'unread-item'}">
        <div>
          <b>${n.link ? html`<a href="${n.link}">${n.title}</a>` : n.title}</b>
          <small>${n.body}</small>
          <small>${when(n.created_at, req.org.timezone)}</small>
        </div>
        ${n.dismissed_at ? '' : html`<form method="post" action="/app/notifications/${n.id}/fermer"><button class="btn quiet small">Fermer</button></form>`}
      </li>`)}</ul></section>${pager(params, pageNo, list.length > 50)}` : empty('Aucune notification', 'Les alertes routeurs, ventes en ligne et réponses de l’assistance apparaîtront ici.')}`,
    html`<div class="btns">
      <form method="post" action="/app/notifications/tout-lire"><button class="btn quiet small">Tout marquer comme lu</button></form>
      <form method="post" action="/app/notifications/tout-fermer"><button class="btn quiet small">Tout fermer</button></form>
    </div>`)
  })

  app.post('/app/notifications/tout-lire', async (req, reply) => {
    await run(pool, 'update notifications set read_at = now() where org_id = $1 and read_at is null', req.org.id)
    flash(reply, 'Toutes les notifications sont marquées comme lues.')
    return reply.redirect('/app/notifications')
  })

  app.post('/app/notifications/tout-fermer', async (req, reply) => {
    await run(pool, 'update notifications set read_at = coalesce(read_at, now()), dismissed_at = now() where org_id = $1 and dismissed_at is null', req.org.id)
    flash(reply, 'Toutes les alertes sont fermées.')
    const back = String(req.headers.referer ?? '').includes('/app/notifications') ? '/app/notifications' : '/app'
    return reply.redirect(back)
  })

  app.post('/app/notifications/:id/fermer', async (req, reply) => {
    await run(pool, 'update notifications set read_at = coalesce(read_at, now()), dismissed_at = now() where id = $1 and org_id = $2', id((req.params as any).id), req.org.id)
    const back = String(req.headers.referer ?? '').includes('/app/notifications') ? '/app/notifications' : '/app'
    return reply.redirect(back)
  })
}
