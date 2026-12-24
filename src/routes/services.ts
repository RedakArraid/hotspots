import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { many, one, pool, run, tx } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money } from '../format.ts'
import { html } from '../html.ts'
import { body, query, text } from '../input.ts'
import { badge, field, flash, guideLink, page } from '../layout.ts'

export const SERVICE_CATALOG: Record<string, { label: string; price: number; detail: string }> = {
  hotspot_setup: { label: 'Configuration Hotspot MikroTik', price: 10000, detail: 'Préparation complète de votre routeur (pont Wi-Fi, serveur DHCP, portail captif, NTP et agent Wifizone).' },
  multi_wan_2: { label: 'MULTI-WAN · 2 box', price: 10000, detail: '2 connexions Internet (fibre, 4G…) avec bascule automatique et répartition.' },
  multi_wan_3: { label: 'MULTI-WAN · 3 box', price: 15000, detail: '3 connexions Internet avec bascule automatique et surveillance.' },
  multi_wan_4: { label: 'MULTI-WAN · 4 box', price: 20000, detail: '4 connexions Internet avec bascule automatique et surveillance.' },
}

const ORDER_STATUS: Record<string, [string, 'ok' | 'wait' | 'bad' | 'off']> = {
  pending: ['En attente', 'wait'],
  in_progress: ['En cours', 'wait'],
  active: ['Actif', 'ok'],
  cancelled: ['Annulé', 'bad'],
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/services', async (req, reply) => {
    const orders = await many(pool, 'select * from service_orders where org_id = $1 order by id desc', req.org.id)
    const u = req.org as any
    return page(req, reply, 'Services', html`
      ${guideLink('services', 3)}
      <p class="muted">Prestations techniques réalisées à distance par notre équipe, avec suivi dans l’onglet Assistance › Services.</p>
      <div class="two">
        <section class="card">
          <h2>Hotspot MikroTik</h2>
          <p>${SERVICE_CATALOG.hotspot_setup!.detail}</p>
          <p><b>${money(SERVICE_CATALOG.hotspot_setup!.price, u)}</b> · prestation unique</p>
          <form method="post" action="/app/services/commander" class="form">
            <input type="hidden" name="kind" value="hotspot_setup">
            ${field('Modèle de routeur', html`<input name="router_name" maxlength="80" placeholder="Ex. RB5009, hAP ax3" required>`)}
            <button class="btn quiet">Commander</button>
          </form>
        </section>
        <section class="card">
          <h2>MULTI-WAN (2, 3 ou 4 box)</h2>
          <p>Branchez 2, 3 ou 4 connexions Internet sur un seul MikroTik. Si une box tombe, les autres prennent le relais automatiquement.</p>
          <p>À partir de <b>${money(10000, u)}</b> · surveillance comprise, sans frais par jour.</p>
          <a class="btn" href="/app/services/multi-wan?wan=2">Découvrir MULTI-WAN</a>
        </section>
      </div>

      ${orders.length ? html`<section class="card">
        <h2>Vos commandes et services</h2>
        <ul class="rows">${orders.map((o) => {
          const st = ORDER_STATUS[o.status] ?? ['En attente', 'wait']
          const info = SERVICE_CATALOG[o.kind]
          return html`<li>
            <div>
              <b>${info?.label ?? o.kind}</b>
              <small>${o.router_name ? `${o.router_name} · ` : ''}Commandé le ${day(o.created_at, req.org.timezone)} · ${money(o.price, u)}</small>
              ${o.support_request_id ? html`<small><a href="/app/aide/${o.support_request_id}">Suivre la demande #${o.support_request_id}</a></small>` : ''}
            </div>
            ${badge(st[1], st[0])}
          </li>`
        })}</ul>
      </section>` : ''}`)
  })

  app.get('/app/services/multi-wan', async (req, reply) => {
    const wan = ['2', '3', '4'].includes(query(req).wan ?? '') ? query(req).wan! : '2'
    const selected = `multi_wan_${wan}`
    const u = req.org as any
    return page(req, reply, 'MULTI-WAN · Plusieurs connexions Internet', html`
      <p class="muted">Services › Configuration › MULTI-WAN</p>
      <p>Branchez 2, 3 ou 4 box (fibre, 4G…). Si l’une tombe, les autres prennent le relais. ${configLabel()}</p>
      <section class="card">
        <h2>Ce que vous gagnez</h2>
        <ul class="guide" style="padding-left:20px">
          <li>Internet continue quand une box tombe (Secours seul)</li>
          <li>Ou connexions réparties sur toutes vos box (Répartition + secours)</li>
          <li>Chaque connexion testée toutes les 10 secondes vers Internet</li>
          <li>Tableau de bord : état de chaque box, pannes et bascules</li>
          <li>Compte administrateur du routeur, à votre nom</li>
        </ul>
      </section>
      <div class="two">
        <section class="card">
          <h2>Offres</h2>
          <div class="pills">
            <a class="pill" href="/app/services/multi-wan?wan=2" aria-current="${wan === '2' ? 'true' : 'false'}">2 WAN · ${money(10000, u)}</a>
            <a class="pill" href="/app/services/multi-wan?wan=3" aria-current="${wan === '3' ? 'true' : 'false'}">3 WAN · ${money(15000, u)}</a>
            <a class="pill" href="/app/services/multi-wan?wan=4" aria-current="${wan === '4' ? 'true' : 'false'}">4 WAN · ${money(20000, u)}</a>
          </div>
          <form method="post" action="/app/services/commander" class="form">
            <input type="hidden" name="kind" value="${selected}">
            ${field('Modèle de votre MikroTik', html`<input name="router_name" required maxlength="80" placeholder="Ex. hEX S, RB5009">`)}
            ${field('Détails (opérateurs, besoins)', html`<textarea name="notes" rows="3" maxlength="500" placeholder="Ex. Orange Fibre + MTN 4G"></textarea>`)}
            <button class="btn">Commander ${wan} WAN · ${money(SERVICE_CATALOG[selected]!.price, u)}</button>
          </form>
          <p class="muted" style="margin-top:10px">Prestation unique, payée une fois, après lecture de votre routeur. Surveillance comprise.</p>
        </section>
        <section class="card">
          <h2>Ce qu’il vous faut</h2>
          <ul class="guide" style="padding-left:20px">
            <li>Un MikroTik avec RouterOS 7.15 ou plus récent et au moins 4 ports ether</li>
            <li>Un routeur réservé au MULTI-WAN, pas celui de votre hotspot</li>
            <li>Une box par connexion, qui donne une adresse automatiquement (DHCP)</li>
            <li>Un ordinateur avec WinBox, un câble par box et un pour l’ordinateur</li>
            <li>30 à 45 minutes au calme : Internet coupe pendant la préparation</li>
          </ul>
        </section>
      </div>`)
  })

  app.post('/app/services/commander', async (req, reply) => {
    const b = body(req)
    const kind = String(b.kind ?? '')
    const info = SERVICE_CATALOG[kind]
    if (!info) throw new UserError('Choisissez un service valide.')
    const routerName = text(b, 'router_name', 'Modèle de routeur', 80)
    const notes = text(b, 'notes', 'Détails', 500, false)
    await tx(async (db) => {
      const sup = (await one(db, `insert into support_requests (org_id, subject, status, kind) values ($1, $2, 'open', 'service') returning id`,
        req.org.id, `${info.label} (${routerName})`))!
      await run(db, `insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)`,
        sup.id, req.user.name, `Commande : ${info.label}\nRouteur : ${routerName}${notes ? `\nDétails : ${notes}` : ''}`)
      await run(db, `insert into service_orders (org_id, kind, price, router_name, notes, support_request_id) values ($1, $2, $3, $4, $5, $6)`,
        req.org.id, kind, info.price, routerName, notes, sup.id)
      await log(db, req.org.id, req.user.email, `Service commandé : ${info.label} (${routerName}).`, { subject: info.label })
    })
    flash(reply, `Commande « ${info.label} » enregistrée. Notre équipe vous répondra dans Assistance › Services.`)
    return reply.redirect('/app/services')
  })
}

const configLabel = () => 'Notre équipe configure tout à distance, puis surveille chaque connexion.'
