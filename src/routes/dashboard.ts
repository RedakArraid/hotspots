import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { countries } from '../countries.ts'
import { many, one, pool, run, type Row } from '../db.ts'
import { money, plural, when } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { badge, flash, page } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

/** Barres sur 30 jours : barre du jour hachurée, détail au survol et tableau équivalent. */
export function salesChart(days: Row[], org: Row): Raw {
  const maxVal = Math.max(...days.map((d) => d.amount), 0)
  const scale = Math.max(maxVal, 1)
  const label = (d: Row, o: Intl.DateTimeFormatOptions) => new Date(`${d.day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...o })
  const lastIdx = days.length - 1
  return html`<figure class="chart">
    <figcaption>${days.length} derniers jours <span class="muted">· max : ${money(maxVal, org as any)}</span></figcaption>
    <div class="bars" aria-hidden="true">${days.map((d, i) => {
      const showLabel = i === 0 || i === lastIdx || i % 7 === 0
      const tip = `${label(d, { weekday: 'long', day: 'numeric', month: 'long' })}${i === lastIdx ? ' (en cours)' : ''} : ${money(d.amount, org as any)}, ${plural(d.n, 'ticket')}`
      return html`<div class="slot${i === lastIdx ? ' current' : ''}" tabindex="-1" data-tip="${tip}"><i style="height:${Math.max(d.amount > 0 ? 4 : 0, d.amount / scale * 100).toFixed(1)}%"></i>${showLabel ? html`<b>${i === lastIdx ? 'auj.' : label(d, { day: 'numeric', month: 'short' })}</b>` : ''}</div>`
    })}</div>
    <details><summary>Voir les chiffres</summary><table><thead><tr><th>Jour</th><th class="n">Tickets</th><th class="n">Montant</th></tr></thead>
    <tbody>${days.toReversed().map((d) => html`<tr><td>${label(d, { weekday: 'short', day: 'numeric', month: 'short' })}</td><td class="n">${d.n}</td><td class="n">${money(d.amount, org as any)}</td></tr>`)}</tbody></table></details>
  </figure>`
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.post('/app/premiers-pas/masquer', async (req, reply) => {
    await run(pool, 'update orgs set onboarding_dismissed = true where id = $1', req.org.id)
    flash(reply, 'Guide de démarrage masqué.')
    return reply.redirect('/app')
  })

  app.get('/app', async (req, reply) => {
    const org = req.org
    const [routers, plans, batches, days, totals, leader, liveSales, alerts, ticketsLeft, vendors, stock] = await Promise.all([
      many(pool, `select * from routers where org_id = $1 and deleted_at is null order by state <> 'offline', name`, org.id),
      one(pool, 'select count(*)::int n from plans where org_id = $1 and archived_at is null', org.id),
      one(pool, 'select 1 from batches where org_id = $1 limit 1', org.id),
      many(pool, `select d::date::text as day, count(s.id)::int n, coalesce(sum(s.amount), 0)::bigint amount
        from generate_series((now() at time zone $2)::date - 29, (now() at time zone $2)::date, '1 day') d
        left join (select s.id, s.amount, (s.sold_at at time zone r.timezone)::date as on_day from sales s join routers r on r.id = s.router_id
          where s.org_id = $1 and s.sold_at > now() - interval '33 days') s on s.on_day = d::date
        group by d order by d`, org.id, org.timezone),
      one(pool, `select
          coalesce(sum(amount) filter (where local::date = today), 0)::bigint today,
          count(*) filter (where local::date = today)::int today_n,
          coalesce(sum(amount) filter (where local::date = today - 1), 0)::bigint yesterday,
          coalesce(sum(amount) filter (where local::date = today - 7 and local <= at_now - interval '7 days'), 0)::bigint last_week,
          coalesce(sum(amount) filter (where date_trunc('month', local) = date_trunc('month', at_now)), 0)::bigint this_month
        from (select s.amount, s.sold_at at time zone r.timezone as local, now() at time zone r.timezone as at_now, (now() at time zone r.timezone)::date as today
          from sales s join routers r on r.id = s.router_id where s.org_id = $1 and s.sold_at > now() - interval '35 days') x`, org.id),
      one(pool, `select r.id, r.name, sum(s.amount)::bigint amount
        from sales s join routers r on r.id = s.router_id
        where s.org_id = $1 and (s.sold_at at time zone r.timezone)::date = (now() at time zone r.timezone)::date
        group by r.id order by amount desc limit 1`, org.id),
      many(pool, `select s.sold_at, s.amount, p.name plan, r.name router, r.timezone, t.code
        from sales s join plans p on p.id = s.plan_id join routers r on r.id = s.router_id join tickets t on t.id = s.ticket_id
        where s.org_id = $1 order by s.sold_at desc limit 8`, org.id),
      many(pool, `select * from notifications where org_id = $1 and dismissed_at is null order by id desc limit 4`, org.id),
      one(pool, `select count(*)::int n from tickets where org_id = $1 and status = 'new'`, org.id),
      many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where debt > 0 order by debt desc`, org.id),
      many(pool, `select p.id, p.name, r.name as router, r.id as router_id, count(t.id) filter (where t.status = 'new')::int as left_n,
          count(t.id) filter (where t.activated_at > now() - interval '7 days')::int as week_n
        from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
        where t.org_id = $1 and t.payment_id is null and p.archived_at is null and r.deleted_at is null
        group by p.id, r.id having count(t.id) filter (where t.activated_at > now() - interval '7 days') > 0`, org.id),
    ])

    const steps: [boolean, string, string][] = [
      [routers.length > 0, 'Ajouter un routeur MikroTik', '/app/routeurs/nouveau'],
      [plans!.n > 0, 'Créer un premier forfait', '/app/forfaits/nouveau'],
      [!!batches, 'Créer des tickets', '/app/tickets/nouveau'],
      [!!org.telegram_chat_id, 'Activer les alertes Telegram', '/app/reglages#notifications'],
      [!!req.user.totp_enabled, 'Protéger le compte (double vérification)', '/app/reglages#securite'],
    ]
    const doneCount = steps.filter((s) => s[0]).length
    const nextStep = steps.find((s) => !s[0])
    const showOnboarding = !org.onboarding_dismissed && doneCount < steps.length
    const t = totals!
    const pct = t.last_week > 0 ? Math.round(((t.today - t.last_week) / t.last_week) * 100) : null
    const online = routers.filter((r) => r.state === 'online').length
    const offline = routers.filter((r) => r.state === 'offline').length
    const connected = routers.reduce((n, r) => n + Number(r.active_count || 0), 0)
    const debt = vendors.reduce((n, v) => n + v.debt, 0)
    const low = stock.map((s) => ({ ...s, days: s.left_n / (s.week_n / 7) }) as Row).filter((s) => s.days < 5).sort((a, b) => a.days - b.days).slice(0, 4)
    const u = org as any
    const leaderPct = leader && t.today > 0 ? Math.round((leader.amount / t.today) * 100) : 0

    return reply.send(page(req, reply, `Bonjour ${req.user.name}`, html`
      <div class="quick-actions">
        <a class="btn" href="/app/tickets/nouveau">+ Créer des tickets</a>
        <a class="btn quiet" href="/app/clients-connectes">Clients connectés (${connected})</a>
        <a class="btn quiet" href="/app/vendeurs?statut=dette">Encaisser un vendeur</a>
        <a class="btn quiet" href="/app/en-ligne">Vente en ligne</a>
      </div>

      ${showOnboarding ? html`<section class="card">
        <div class="card-head">
          <h2>Premiers pas</h2>
          <span class="muted">${doneCount} sur ${steps.length}</span>
        </div>
        <div class="progress" aria-label="${doneCount} sur ${steps.length} étapes terminées"><i style="width:${(doneCount / steps.length * 100).toFixed(0)}%"></i></div>
        ${nextStep ? html`<div class="next-step">
          <div><small>Prochaine étape</small><br><b>${nextStep[1]}</b></div>
          <a class="btn small" href="${nextStep[2]}">Configurer</a>
        </div>` : ''}
        <details><summary>Voir toutes les étapes</summary>
          <ol class="steps">${steps.map(([done, label, href]) =>
            html`<li class="${done ? 'done' : ''}">${done ? label : html`<a href="${href}">${label}</a>`}${done ? badge('ok', 'Fait') : ''}</li>`)}</ol>
        </details>
        <div class="btns" style="margin-top:10px">
          ${countries[org.country]?.rules ? html`<a href="/app/reglages#regles"><small>Règles (${countries[org.country]!.regulator})</small></a>` : ''}
          <form method="post" action="/app/premiers-pas/masquer" style="margin-left:auto"><button class="linkish"><small>Masquer</small></button></form>
        </div>
      </section>` : ''}

      <div class="dash-grid" data-refresh>
        <div>
          <section class="today">
            <div class="hero">
              <span>Aujourd’hui</span>
              <strong>${money(t.today, u)}</strong>
              <p>${plural(t.today_n, 'ticket')}${t.last_week || t.today ? html` · ${pct !== null ? html`${pct >= 0 ? `↑ +${pct}` : `↓ ${pct}`} % vs sem. dernière` : `sem. dernière : ${money(t.last_week, u)}`}` : ''}</p>
            </div>
            <dl>
              <div><dt>Hier</dt><dd>${money(t.yesterday, u)}</dd></div>
              <div><dt>Ce mois</dt><dd>${money(t.this_month, u)}</dd></div>
              <div><dt>À encaisser</dt><dd><a href="/app/vendeurs">${money(debt, u)}</a></dd></div>
            </dl>
          </section>

          <section class="card">
            ${salesChart(days, org)}
            ${leader ? html`<div class="leader">
              <span>🏆 En tête aujourd’hui : <b>${leader.name}</b> · ${money(leader.amount, u)} (${leaderPct} %)</span>
              <a href="/app/routeurs">Tous les routeurs ›</a>
            </div>` : ''}
          </section>

          <section class="card">
            <div class="card-head">
              <h2>Vos ventes en direct</h2>
              <a href="/app/ventes">Toutes les ventes ›</a>
            </div>
            ${liveSales.length ? html`<ul class="live-list">${liveSales.map((s) => html`<li>
              <span class="live-time">${new Date(s.sold_at).toLocaleTimeString('fr-FR', { timeZone: s.timezone, hour: '2-digit', minute: '2-digit' })}</span>
              <div class="live-main"><b>${s.plan}</b><small>${s.router} · <span class="code">${s.code}</span></small></div>
              <b class="n">${money(s.amount, u)}</b>
            </li>`)}</ul>` : html`<p class="muted">Aucune vente enregistrée pour le moment.</p>`}
          </section>
        </div>

        <div>
          <section class="card kpi-strip">
            <a href="/app/clients-connectes">
              <div><span class="kpi-label">Clients connectés</span><small>En ligne en ce moment</small></div>
              <strong>${connected}</strong>
            </a>
            <a href="/app/routeurs">
              <div><span class="kpi-label">Routeurs en ligne</span><small>${offline > 0 ? `${offline} hors ligne` : 'Tout fonctionne'}</small></div>
              <strong>${online}/${routers.length}</strong>
            </a>
            <a href="/app/tickets?etat=new">
              <div><span class="kpi-label">Tickets en stock</span><small>Jamais utilisés</small></div>
              <strong>${ticketsLeft!.n.toLocaleString('fr-FR')}</strong>
            </a>
          </section>

          <section class="card">
            <div class="card-head">
              <h2>Alertes</h2>
              <div class="btns" style="gap:8px">
                ${alerts.length ? html`<form method="post" action="/app/notifications/tout-fermer"><button class="linkish"><small>Tout fermer</small></button></form>` : ''}
                <a href="/app/notifications"><small>Toutes ›</small></a>
              </div>
            </div>
            ${alerts.length ? html`<ul class="rows">${alerts.map((n) => html`<li class="${n.read_at ? '' : 'unread-item'}">
              <div><b>${n.link ? html`<a href="${n.link}">${n.title}</a>` : n.title}</b><small>${when(n.created_at, org.timezone)}</small></div>
              <form method="post" action="/app/notifications/${n.id}/fermer"><button class="copy-mini" aria-label="Fermer">×</button></form>
            </li>`)}</ul>` : html`<p class="muted">Aucune alerte ouverte.</p>`}
          </section>

          ${low.length || vendors.length ? html`<section class="card">
            <h2>À surveiller</h2>
            <ul class="rows">
              ${low.map((s) => html`<li><div><b>Stock bas · ${s.name}</b><small>${s.router} · ${plural(s.left_n, 'ticket restant', 'tickets restants')}</small></div>
                <a class="btn quiet small" href="/app/tickets/nouveau?plan=${s.id}&routeur=${s.router_id}">Créer</a></li>`)}
              ${vendors.slice(0, 4).map((v) => html`<li><div><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a><small>À encaisser</small></div>
                <b class="n">${money(v.debt, u)}</b></li>`)}
            </ul>
          </section>` : ''}
        </div>
      </div>`))
  })
}

export const stateBadge = (r: Row) =>
  r.state === 'online' ? badge('ok', 'En ligne') : r.state === 'offline' ? badge('bad', 'Hors ligne') : badge('wait', 'À relier')
