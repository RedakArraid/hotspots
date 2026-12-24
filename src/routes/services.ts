import type { FastifyInstance } from 'fastify'
import { log, notifyTeam } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { many, one, pool, run, tx } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money } from '../format.ts'
import { html } from '../html.ts'
import { body, text } from '../input.ts'
import { badge, field, flash, guideLink, options, page } from '../layout.ts'

/** Prix en F CFA. Ailleurs, le prix est convenu avec l'équipe. */
export const SERVICES: Record<string, { label: string; price: number }> = {
  hotspot_setup: { label: 'Installation du hotspot', price: 10000 },
  multi_wan_2: { label: 'Plusieurs box : 2 connexions', price: 10000 },
  multi_wan_3: { label: 'Plusieurs box : 3 connexions', price: 15000 },
  multi_wan_4: { label: 'Plusieurs box : 4 connexions', price: 20000 },
}
export const ORDER: Record<string, [string, 'ok' | 'wait' | 'bad' | 'off']> = {
  pending: ['Demandé', 'wait'], in_progress: ['En cours', 'wait'], active: ['Terminé', 'ok'], cancelled: ['Annulé', 'off'],
}

/** Prestations faites par l'équipe, à la demande du gérant. Rien n'est débité ici. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/services', async (req, reply) => {
    const u = req.org as any
    const cfa = ['XOF', 'XAF'].includes(u.currency)
    const price = (kind: string) => cfa ? money(SERVICES[kind]!.price, u) : 'prix à convenir'
    const orders = await many(pool, 'select * from service_orders where org_id = $1 order by id desc limit 100', req.org.id)
    return page(req, reply, 'Services', html`${guideLink('services')}
      <p>L’équipe fait l’installation à distance avec vous. Votre demande n’engage à rien : l’équipe vous répond, confirme le prix et convient d’une date.</p>
      <div class="two">
        <form method="post" class="form card"><h2>Installer mon hotspot</h2><input type="hidden" name="kind" value="hotspot_setup">
          <p>Réseau Wi-Fi des clients, page de connexion, heure exacte et liaison avec la plateforme.</p><p><b>${price('hotspot_setup')}</b>, une seule fois.</p>
          ${field('Modèle du routeur', html`<input name="router" maxlength="80" placeholder="RB5009, hAP ax3" required>`)}
          ${field('Précisions', html`<textarea name="notes" rows="2" maxlength="500"></textarea>`, 'Facultatif : le lieu, vos horaires.')}<button class="btn">Envoyer la demande</button></form>
        <form method="post" class="form card"><h2>Brancher plusieurs box</h2>
          <p>Deux à quatre connexions internet sur un seul MikroTik. Si l’une tombe, les autres prennent le relais. Avec deux box, vous pouvez aussi le faire vous-même depuis la page du routeur, dans « Réglages à distance ».</p>
          ${field('Nombre de connexions', html`<select name="kind">${options([2, 3, 4].map((n) => [`multi_wan_${n}`, `${n} connexions, ${price(`multi_wan_${n}`)}`]))}</select>`)}
          ${field('Modèle du routeur', html`<input name="router" maxlength="80" placeholder="hEX S, RB5009" required>`, 'Un routeur réservé à cet usage, avec un port par box et un pour la sortie.')}
          ${field('Précisions', html`<textarea name="notes" rows="2" maxlength="500" placeholder="Orange Fibre et MTN 4G"></textarea>`)}<button class="btn">Envoyer la demande</button></form>
      </div>
      ${orders.length ? html`<section class="card"><h2>Vos demandes</h2><ul class="rows">${orders.map((o) => html`<li><div><b>${SERVICES[o.kind]?.label ?? o.kind}</b><small>${o.router_name} · ${day(o.created_at, req.org.timezone)} · ${o.price === null ? 'prix à convenir' : money(o.price, u)}${o.request_id ? html` · <a href="/app/aide/${o.request_id}">Suivre la discussion</a>` : ''}</small></div>${badge(ORDER[o.status]![1], ORDER[o.status]![0])}</li>`)}</ul></section>` : ''}`)
  })

  app.post('/app/services', async (req, reply) => {
    const b = body(req)
    const kind = String(b.kind ?? '')
    if (!Object.hasOwn(SERVICES, kind)) throw new UserError('Choisissez un service dans la liste.')
    const { label, price } = SERVICES[kind]!
    const router = text(b, 'router', 'Modèle du routeur', 80), notes = text(b, 'notes', 'Précisions', 500, false)
    await tx(async (db) => {
      const s = (await one(db, `insert into support_requests (org_id, subject, kind) values ($1, $2, 'service') returning id`, req.org.id, `${label} (${router})`.slice(0, 120)))!
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', s.id, req.user.name, `Demande : ${label}\nRouteur : ${router}${notes ? `\nPrécisions : ${notes}` : ''}`)
      await run(db, 'insert into service_orders (org_id, kind, price, router_name, notes, request_id) values ($1, $2, $3, $4, $5, $6)', req.org.id, kind, ['XOF', 'XAF'].includes(req.org.currency) ? price : null, router, notes, s.id)
      await log(db, req.org.id, req.user.email, `Service demandé : ${label} (${router}).`)
      await notifyTeam(db, 'Demande de service', `🛠️ ${req.org.name} demande : ${label} (${router}). ${config.webUrl}/equipe/aide/${s.id}`)
    })
    flash(reply, 'Demande envoyée. La réponse de l’équipe arrivera dans Aide.')
    return reply.redirect('/app/services')
  })
}
