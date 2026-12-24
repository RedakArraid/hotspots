import type { FastifyInstance } from 'fastify'
import { may } from '../access.ts'
import { requireOrg } from '../auth.ts'
import { countries } from '../countries.ts'
import { many, one, pool, run, type Row } from '../db.ts'
import { money, plural, roughly, when } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { badge, flash, page } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

/** Barres d'une seule série : une teinte, le détail au survol, et un tableau équivalent. La journée en cours est hachurée. */
export function salesChart(days: Row[], org: Row): Raw {
  const max = Math.max(...days.map((d) => d.amount), 1)
  const last = days.length - 1
  const label = (d: Row, o: Intl.DateTimeFormatOptions) => new Date(`${d.day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...o })
  return html`<figure class="chart">
    <figcaption>Ventes des ${days.length} derniers jours<span class="muted"> · meilleur jour : ${money(Math.max(...days.map((d) => d.amount)), org as any)}</span></figcaption>
    <div class="bars" aria-hidden="true">${days.map((d, i) => html`<div class="slot ${i === last ? 'current' : ''}" tabindex="-1" data-tip="${label(d, { weekday: 'long', day: 'numeric', month: 'long' })}${i === last ? ', en cours' : ''} : ${money(d.amount, org as any)}, ${plural(d.n, 'ticket')}"><i style="height:${(d.amount / max * 100).toFixed(1)}%"></i>${(last - i) % 7 === 0 ? html`<b>${i === last ? 'auj.' : label(d, { day: 'numeric', month: 'short' })}</b>` : ''}</div>`)}</div>
    <details><summary>Voir les chiffres</summary><table><thead><tr><th>Jour</th><th class="n">Tickets</th><th class="n">Montant</th></tr></thead>
    <tbody>${days.toReversed().map((d) => html`<tr><td>${label(d, { weekday: 'short', day: 'numeric', month: 'short' })}</td><td class="n">${d.n}</td><td class="n">${money(d.amount, org as any)}</td></tr>`)}</tbody></table></details>
  </figure>`
}

/** Chiffres de l'accueil, pour le site et pour l'application. */
export async function homeData(org: Row, scope: number[] | null, span: number) {
  const [routers, plans, days, totals, vendors, stock, last] = await Promise.all([
    many(pool, 'select * from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2)) order by state <> \'offline\', name', org.id, scope),
    one(pool, 'select count(*) n from plans where org_id = $1 and archived_at is null', org.id),
    many(pool, `select d::date::text as day, count(s.id) n, coalesce(sum(s.amount), 0)::bigint amount
      from generate_series((now() at time zone $2)::date - $4::int, (now() at time zone $2)::date, '1 day') d
      left join (select s.id, s.amount, (s.sold_at at time zone r.timezone)::date as on_day from sales s join routers r on r.id = s.router_id
        where s.org_id = $1 and ($3::bigint[] is null or s.router_id = any($3)) and s.sold_at > now() - interval '33 days') s on s.on_day = d::date
      group by d order by d`, org.id, org.timezone, scope, span - 1),
    one(pool, `select
        coalesce(sum(amount) filter (where local::date = today), 0)::bigint today,
        count(*) filter (where local::date = today) today_n,
        coalesce(sum(amount) filter (where local::date = today - 1), 0)::bigint yesterday,
        coalesce(sum(amount) filter (where local::date = today - 7 and local <= at_now - interval '7 days'), 0)::bigint last_week,
        coalesce(sum(amount) filter (where date_trunc('month', local) = date_trunc('month', at_now)), 0)::bigint this_month
      from (select s.amount, s.sold_at at time zone r.timezone as local, now() at time zone r.timezone as at_now, (now() at time zone r.timezone)::date as today
        from sales s join routers r on r.id = s.router_id where s.org_id = $1 and ($2::bigint[] is null or s.router_id = any($2)) and s.sold_at > now() - interval '33 days') x`, org.id, scope),
    scope ? [] : many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where debt > 0 order by debt desc`, org.id),
    many(pool, `select p.id, p.name, r.name as router, r.id as router_id, count(t.id) filter (where t.status = 'new') as left_n,
        count(t.id) filter (where t.activated_at > now() - interval '7 days') as week_n
      from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
      where t.org_id = $1 and ($2::bigint[] is null or t.router_id = any($2)) and t.payment_id is null and t.gift_of is null and p.archived_at is null and r.deleted_at is null
      group by p.id, r.id having count(t.id) filter (where t.activated_at > now() - interval '7 days') > 0`, org.id, scope),
    many(pool, `select s.amount, s.sold_at, s.ticket_id, p.name plan, r.name router, r.timezone, coalesce(v.name, case s.channel when 'online' then 'En ligne' else 'Vente directe' end) by from sales s join plans p on p.id = s.plan_id join routers r on r.id = s.router_id left join vendors v on v.id = s.vendor_id
      where s.org_id = $1 and ($2::bigint[] is null or s.router_id = any($2)) order by s.sold_at desc limit 6`, org.id, scope),
  ])
  const low = stock.map((s) => ({ ...s, days: s.left_n / (s.week_n / 7) }) as Row).filter((s) => s.days < 5).sort((a, b) => a.days - b.days).slice(0, 5)
  return { routers, plans: plans!.n as number, days, totals: totals!, vendors, low, last }
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.post('/app/premiers-pas/masquer', async (req, reply) => {
    await run(pool, 'update orgs set steps_hidden = true where id = $1', req.org.id)
    flash(reply, 'Premiers pas masqués. Tout reste expliqué dans les guides.')
    return reply.redirect('/app')
  })

  app.get('/app', async (req, reply) => {
    const org = req.org
    const u = org as any
    const can = (path: string, write = false) => may(req.user, path, write)
    const [{ routers, plans, days, totals: t, vendors, low, last }, made, stock, leader, alerts] = await Promise.all([
      homeData(org, req.scope, 30),
      one(pool, 'select 1 from batches where org_id = $1 limit 1', org.id),
      one(pool, `select count(*) n from tickets where org_id = $1 and status = 'new' and not suspended and payment_id is null and gift_of is null and ($2::bigint[] is null or router_id = any($2))`, org.id, req.scope),
      one(pool, `select r.id, r.name, sum(s.amount)::bigint amount from sales s join routers r on r.id = s.router_id
        where s.org_id = $1 and ($2::bigint[] is null or r.id = any($2)) and s.sold_at > now() - interval '2 days' and (s.sold_at at time zone r.timezone)::date = (now() at time zone r.timezone)::date
        group by r.id having sum(s.amount) > 0 order by amount desc limit 1`, org.id, req.scope),
      can('/app/alertes') ? many(pool, 'select id, text, at from notices where org_id = $1 and id > $2 order by id desc limit 4', org.id, req.user.seen_notice) : [],
    ])
    const steps: [boolean, string, string][] = [
      [routers.length > 0, 'Ajouter un routeur', '/app/routeurs/nouveau'],
      [plans > 0, 'Créer un premier forfait', '/app/forfaits/nouveau'],
      [!!made, 'Créer des tickets', '/app/tickets/nouveau'],
      [!!org.telegram_chat_id, 'Recevoir les alertes sur Telegram', '/app/reglages#alertes'],
      [req.user.totp_enabled, 'Protéger le compte avec la double vérification', '/app/profil'],
    ]
    const done = steps.filter((s) => s[0]).length
    const next = steps.find((s) => !s[0])
    const diff = t.today - t.last_week
    const online = routers.filter((r) => r.state === 'online').length
    const offline = routers.filter((r) => r.state === 'offline')
    const connected = routers.reduce((n, r) => n + r.active_count, 0)
    const debt = vendors.reduce((n, v) => n + v.debt, 0)
    return reply.send(page(req, reply, 'Accueil', html`
      ${next && !org.steps_hidden && req.user.role === 'owner' && !org.demo ? html`<section class="card"><div class="card-head"><h2>Premiers pas</h2><span class="muted">${done} sur ${steps.length}</span></div>
        <div class="progress"><i style="width:${done / steps.length * 100}%"></i></div>
        <div class="next-step"><div><small>Prochaine étape</small><br><b>${next[1]}</b></div><a class="btn small" href="${next[2]}">Commencer</a></div>
        <details><summary>Voir toutes les étapes</summary><ol class="steps">${steps.map(([ok, label, href]) => html`<li class="${ok ? 'done' : ''}">${ok ? label : html`<a href="${href}">${label}</a>`}${ok ? badge('ok', 'Fait') : ''}</li>`)}</ol></details>
        <div class="btns">${countries[org.country]?.rules ? html`<small>Avant d’ouvrir au public, lisez <a href="/app/reglages#regles">les règles en vigueur (${countries[org.country]!.regulator})</a>.</small>` : ''}
          <form method="post" action="/app/premiers-pas/masquer"><button class="linkish"><small>Masquer</small></button></form></div></section>` : ''}
      <div class="quick-actions">${can('/app/tickets/nouveau', true) ? html`<a class="btn" href="/app/tickets/nouveau">Créer des tickets</a>` : ''}
        ${debt > 0 && can('/app/vendeurs/1/encaisser', true) ? html`<a class="btn quiet" href="/app/vendeurs?statut=dette">Encaisser un vendeur</a>` : ''}
        ${can('/app/clients', true) ? html`<a class="btn quiet" href="/app/clients">Recharger un client</a>` : ''}</div>
      <div class="dash-grid"><div data-refresh>
        <section class="today">
          <div class="hero"><span>Ventes du jour</span><strong>${money(t.today, u)}</strong>
            <p>${plural(t.today_n, 'ticket')}${t.last_week || t.today ? html` · ${diff === 0 ? 'comme' : html`${money(Math.abs(diff), u)} de ${diff > 0 ? 'plus' : 'moins'} que`} la semaine dernière à la même heure` : ''}</p></div>
          <dl><div><dt>Hier</dt><dd>${money(t.yesterday, u)}</dd></div><div><dt>Ce mois-ci</dt><dd>${money(t.this_month, u)}</dd></div>
            ${req.scope ? '' : html`<div><dt>À encaisser</dt><dd><a href="/app/vendeurs?statut=dette">${money(debt, u)}</a></dd></div>`}</dl>
        </section>
        <section class="card">${salesChart(days, org)}${leader && routers.length > 1 ? html`<p class="leader"><span>En tête aujourd’hui : <b>${leader.name}</b>, ${money(leader.amount, u)}</span><a href="/app/ventes/analyse">Comparer les routeurs</a></p>` : ''}</section>
        <section class="card"><div class="card-head"><h2>Dernières ventes</h2><a href="/app/ventes">Toutes les ventes</a></div>
          ${last.length ? html`<ul class="rows">${last.map((s) => html`<li><div><a href="/app/tickets/${s.ticket_id}"><b>${s.plan}</b></a><small>${s.router} · ${s.by} · ${when(s.sold_at, s.timezone)}</small></div><span class="n">${money(s.amount, u)}</span></li>`)}</ul>` : html`<p class="muted">Une vente apparaît ici à la première connexion d’un ticket.</p>`}</section>
      </div><div>
        <section class="card kpi-strip">
          <a href="/app/connectes"><div><span class="kpi-label">Clients connectés</span><small>En ce moment</small></div><strong>${connected}</strong></a>
          <a href="/app/routeurs"><div><span class="kpi-label">Routeurs en ligne</span><small>${offline.length ? `${offline.length} hors ligne` : online ? 'Tout fonctionne' : 'Aucun relié'}</small></div><strong>${online}/${routers.length}</strong></a>
          <a href="/app/tickets?etat=new"><div><span class="kpi-label">Tickets en stock</span><small>Jamais utilisés</small></div><strong>${stock!.n.toLocaleString('fr-FR')}</strong></a>
        </section>
        ${offline.length || low.length || vendors.length ? html`<section class="card"><h2>À surveiller</h2><ul class="rows">
          ${offline.slice(0, 4).map((r) => html`<li><div><a href="/app/routeurs/${r.id}"><b>${r.name}</b></a><small>Sans réponse depuis ${roughly((Date.now() - r.last_seen) / 1000)}</small></div>${stateBadge(r)}</li>`)}
          ${low.map((s) => html`<li><div><b>Stock bas : ${s.name}</b><small>${s.router} · ${plural(s.left_n, 'ticket restant', 'tickets restants')}, ${plural(s.week_n, 'utilisé', 'utilisés')} en 7 jours</small></div>${can('/app/tickets/nouveau', true) ? html`<a class="btn quiet small" href="/app/tickets/nouveau?plan=${s.id}&routeur=${s.router_id}">Créer</a>` : ''}</li>`)}
          ${vendors.slice(0, 4).map((v) => html`<li><div><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a><small>À encaisser</small></div><b class="n">${money(v.debt, u)}</b></li>`)}</ul></section>` : ''}
        ${alerts.length ? html`<section class="card"><div class="card-head"><h2>Nouvelles alertes</h2><a href="/app/alertes">Toutes</a></div><ul class="rows">${alerts.map((n) => html`<li><div>${n.text}<small>${when(n.at, org.timezone)}</small></div></li>`)}</ul></section>` : ''}
      </div></div>`))
  })
}

export const stateBadge = (r: Row) =>
  r.state === 'online' ? badge('ok', 'En ligne') : r.state === 'offline' ? badge('bad', 'Hors ligne') : badge('wait', 'À relier')
