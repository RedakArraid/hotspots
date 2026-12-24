import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { countries } from '../countries.ts'
import { many, one, pool, type Row } from '../db.ts'
import { money, plural, roughly, when } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { query } from '../input.ts'
import { badge, page } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

/** Barres d'une seule série : une teinte, le détail au survol, et un tableau équivalent. */
export function salesChart(days: Row[], org: Row): Raw {
  const max = Math.max(...days.map((d) => d.amount), 1)
  const label = (d: Row, o: Intl.DateTimeFormatOptions) => new Date(`${d.day}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', ...o })
  return html`<figure class="chart">
    <figcaption>Ventes des ${days.length} derniers jours<span class="muted"> · meilleur jour : ${money(Math.max(...days.map((d) => d.amount)), org as any)}</span></figcaption>
    <div class="bars" aria-hidden="true">${days.map((d) => html`<div class="slot" tabindex="-1" data-tip="${label(d, { weekday: 'long', day: 'numeric', month: 'long' })} : ${money(d.amount, org as any)}, ${plural(d.n, 'ticket')}"><i style="height:${(d.amount / max * 100).toFixed(1)}%"></i><b>${label(d, { day: 'numeric' })}</b></div>`)}</div>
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
        coalesce(sum(amount) filter (where local::date = today - 7 and local <= at_now - interval '7 days'), 0)::bigint last_week,
        coalesce(sum(amount) filter (where date_trunc('month', local) = date_trunc('month', at_now)), 0)::bigint this_month
      from (select s.amount, s.sold_at at time zone r.timezone as local, now() at time zone r.timezone as at_now, (now() at time zone r.timezone)::date as today
        from sales s join routers r on r.id = s.router_id where s.org_id = $1 and ($2::bigint[] is null or s.router_id = any($2)) and s.sold_at > now() - interval '33 days') x`, org.id, scope),
    scope ? [] : many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where debt > 0 order by debt desc`, org.id),
    many(pool, `select p.id, p.name, r.name as router, r.id as router_id, count(t.id) filter (where t.status = 'new') as left_n,
        count(t.id) filter (where t.activated_at > now() - interval '7 days') as week_n
      from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id
      where t.org_id = $1 and ($2::bigint[] is null or t.router_id = any($2)) and t.payment_id is null and p.archived_at is null and r.deleted_at is null
      group by p.id, r.id having count(t.id) filter (where t.activated_at > now() - interval '7 days') > 0`, org.id, scope),
    many(pool, `select s.amount, s.sold_at, s.ticket_id, p.name plan, r.name router, r.timezone, coalesce(v.name, case s.channel when 'online' then 'En ligne' else 'Vente directe' end) by from sales s join plans p on p.id = s.plan_id join routers r on r.id = s.router_id left join vendors v on v.id = s.vendor_id
      where s.org_id = $1 and ($2::bigint[] is null or s.router_id = any($2)) order by s.sold_at desc limit 6`, org.id, scope),
  ])
  const low = stock.map((s) => ({ ...s, days: s.left_n / (s.week_n / 7) }) as Row).filter((s) => s.days < 5).sort((a, b) => a.days - b.days).slice(0, 5)
  return { routers, plans: plans!.n as number, days, totals: totals!, vendors, low, last }
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app', async (req, reply) => {
    const org = req.org
    const span = query(req).jours === '30' ? 30 : 14
    const { routers, plans, days, totals: t, vendors, low, last } = await homeData(org, req.scope, span)
    const steps: [boolean, string, string][] = [
      [routers.length > 0, 'Ajouter un routeur', '/app/routeurs/nouveau'],
      [plans > 0, 'Créer un premier forfait', '/app/forfaits/nouveau'],
      [!!await one(pool, 'select 1 from batches where org_id = $1 limit 1', org.id), 'Créer des tickets', '/app/tickets/nouveau'],
    ]
    const diff = t.today - t.last_week
    const online = routers.filter((r) => r.state === 'online').length
    const debt = vendors.reduce((n, v) => n + v.debt, 0)
    const u = org as any
    return reply.send(page(req, reply, 'Accueil', html`
      ${steps.every((s) => s[0]) ? '' : html`<section class="card"><h2>Pour commencer</h2><ol class="steps">${steps.map(([done, label, href]) =>
        html`<li class="${done ? 'done' : ''}">${done ? label : html`<a href="${href}">${label}</a>`}${done ? badge('ok', 'Fait') : ''}</li>`)}</ol>
        ${countries[org.country]?.rules ? html`<p class="muted">Avant d’ouvrir au public, lisez <a href="/app/reglages#regles">les règles en vigueur (${countries[org.country]!.regulator})</a>.</p>` : ''}</section>`}
      <section class="today">
        <div class="hero"><span>Ventes du jour</span><strong>${money(t.today, u)}</strong>
          <p>${plural(t.today_n, 'ticket')}${t.last_week || t.today ? html` · ${diff === 0 ? 'comme' : html`${money(Math.abs(diff), u)} de ${diff > 0 ? 'plus' : 'moins'} que`} la semaine dernière à la même heure` : ''}</p></div>
        <dl>
          <div><dt>Ce mois-ci</dt><dd>${money(t.this_month, u)}</dd></div>
          ${req.scope ? '' : html`<div><dt>À encaisser</dt><dd><a href="/app/vendeurs">${money(debt, u)}</a></dd></div>`}
          <div><dt>Clients connectés</dt><dd><a href="/app/connectes">${routers.reduce((n, r) => n + r.active_count, 0)}</a></dd></div>
        </dl>
      </section>
      <section class="card">${salesChart(days, org)}<p><a href="?jours=${span === 14 ? 30 : 14}">Voir ${span === 14 ? 30 : 14} jours</a></p></section>
      ${last.length ? html`<section class="card" data-refresh><h2>Dernières ventes</h2><ul class="rows">${last.map((s) => html`<li><div><a href="/app/tickets/${s.ticket_id}"><b>${s.plan}</b></a><small>${s.router} · ${s.by} · ${when(s.sold_at, s.timezone)}</small></div><span class="n">${money(s.amount, u)}</span></li>`)}</ul></section>` : ''}
      ${low.length ? html`<section class="card"><h2>Stock de tickets bientôt épuisé</h2><ul class="rows">${low.map((s) => html`<li><div><b>${s.name}</b><small>${s.router} · ${plural(s.left_n, 'ticket restant', 'tickets restants')}, ${plural(s.week_n, 'utilisé', 'utilisés')} en 7 jours</small></div>
        <a class="btn quiet" href="/app/tickets/nouveau?plan=${s.id}&routeur=${s.router_id}">Créer un lot</a></li>`)}</ul></section>` : ''}
      <div class="two">
        <section class="card"><h2>Routeurs <span class="muted">${online} sur ${routers.length} en ligne</span></h2>
          <ul class="rows">${routers.slice(0, 8).map((r) => html`<li><div><a href="/app/routeurs/${r.id}"><b>${r.name}</b></a><small>${r.state === 'offline' ? `Sans réponse depuis ${roughly((Date.now() - r.last_seen) / 1000)}` : r.state === 'pending' ? 'Pas encore relié' : plural(r.active_count, 'client connecté', 'clients connectés')}</small></div>${stateBadge(r)}</li>`)}</ul></section>
        ${req.scope ? '' : html`<section class="card"><h2>Vendeurs à encaisser</h2>${vendors.length ? html`<ul class="rows">${vendors.slice(0, 8).map((v) => html`<li><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a><span class="n">${money(v.debt, u)}</span></li>`)}</ul>` : html`<p class="muted">Aucun vendeur ne vous doit d’argent.</p>`}</section>`}
      </div>`))
  })
}

export const stateBadge = (r: Row) =>
  r.state === 'online' ? badge('ok', 'En ligne') : r.state === 'offline' ? badge('bad', 'Hors ligne') : badge('wait', 'À relier')
