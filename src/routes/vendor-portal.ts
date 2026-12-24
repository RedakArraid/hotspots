import type { FastifyInstance } from 'fastify'
import { requireVendor } from '../auth.ts'
import { many, one, pool } from '../db.ts'
import { money, plural, when } from '../format.ts'
import { html } from '../html.ts'
import { badge, empty, page } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireVendor)

  app.get('/vendeur', async (req, reply) => {
    const v = (await one(pool, `${VENDOR_TOTALS} where v.id = $1`, req.vendor!.id))!
    const u = req.org as any
    return page(req, reply, `Bonjour ${v.name}`, html`
      <section class="today">
        <div class="hero">
          <span>${v.debt < 0 ? 'Votre avance' : 'À verser'}</span>
          <strong>${money(Math.abs(v.debt), u)}</strong>
          <p>${plural(v.sold_n, 'ticket vendu', 'tickets vendus')} · ${money(v.commission, u)} de commission gagnée</p>
        </div>
        <dl>
          <div><dt>Tickets en main</dt><dd><a href="/vendeur/tickets">${v.stock_n}</a></dd></div>
          <div><dt>Valeur du stock</dt><dd>${money(v.stock, u)}</dd></div>
          <div><dt>Déjà versé</dt><dd>${money(v.paid, u)}</dd></div>
        </dl>
      </section>
      <div class="two">
        <section class="card"><h2>Votre commission</h2><p>Vous gardez <b>${v.commission_pct.toLocaleString('fr-FR')} %</b> sur chaque ticket vendu.</p><a class="btn quiet" href="/vendeur/tickets">Voir mes tickets</a></section>
        <section class="card"><h2>Suivi</h2><p>Consultez vos dernières ventes et vos versements.</p><div class="btns"><a class="btn quiet" href="/vendeur/ventes">Mes ventes</a><a class="btn quiet" href="/vendeur/versements">Mes versements</a></div></section>
      </div>`)
  })

  app.get('/vendeur/tickets', async (req, reply) => {
    const list = await many(pool, `select t.code, t.price, p.name plan, r.name router
      from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
      where t.vendor_id = $1 and t.status = 'new' order by t.id desc limit 200`, req.vendor!.id)
    const u = req.org as any
    return page(req, reply, 'Mes tickets', list.length ? html`<section class="card scroll"><table>
      <thead><tr><th>Code</th><th>Forfait</th><th>Routeur</th><th class="n">Prix</th><th></th></tr></thead>
      <tbody>${list.map((t) => html`<tr>
        <td class="code"><b>${t.code}</b></td>
        <td>${t.plan}</td>
        <td>${t.router}</td>
        <td class="n">${money(t.price, u)}</td>
        <td class="acts"><button type="button" class="copy-mini" data-copy-text="${t.code}">Copier</button></td>
      </tr>`)}</tbody>
    </table></section>` : empty('Aucun ticket en main', 'Demandez un nouveau lot à votre gérant.'))
  })

  app.get('/vendeur/ventes', async (req, reply) => {
    const list = await many(pool, `select s.sold_at, s.amount, s.commission, p.name plan, r.name router, r.timezone, t.code
      from sales s join plans p on p.id = s.plan_id join routers r on r.id = s.router_id join tickets t on t.id = s.ticket_id
      where s.vendor_id = $1 order by s.sold_at desc limit 100`, req.vendor!.id)
    const u = req.org as any
    return page(req, reply, 'Mes ventes', list.length ? html`<section class="card scroll"><table>
      <thead><tr><th>Date</th><th>Ticket</th><th>Forfait</th><th>Routeur</th><th class="n">Montant</th><th class="n">Commission</th></tr></thead>
      <tbody>${list.map((s) => html`<tr>
        <td>${when(s.sold_at, s.timezone)}</td>
        <td class="code">${s.code}</td>
        <td>${s.plan}</td>
        <td>${s.router}</td>
        <td class="n">${money(s.amount, u)}</td>
        <td class="n">${money(s.commission, u)}</td>
      </tr>`)}</tbody>
    </table></section>` : empty('Aucune vente', 'Vos ventes apparaîtront dès qu’un client se connecte avec un de vos tickets.'))
  })

  app.get('/vendeur/versements', async (req, reply) => {
    const list = await many(pool, 'select * from vendor_payments where vendor_id = $1 order by id desc limit 100', req.vendor!.id)
    const u = req.org as any
    return page(req, reply, 'Mes versements', list.length ? html`<section class="card"><ul class="rows">${list.map((p) => html`<li class="${p.cancelled_at ? 'void' : ''}">
      <div><b>${money(p.amount, u)}</b><small>${when(p.created_at, req.org.timezone)}${p.note ? ` · ${p.note}` : ''}</small></div>
      ${p.cancelled_at ? badge('bad', 'Annulé') : badge('ok', 'Enregistré')}
    </li>`)}</ul></section>` : empty('Aucun versement', 'Vos versements enregistrés par votre gérant apparaîtront ici.'))
  })
}
