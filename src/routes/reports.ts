import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { many, pool, run, type Row } from '../db.ts'
import { duration, money, plural } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { amount, body, query } from '../input.ts'
import { flash, page } from '../layout.ts'
import { workbook, XLSX } from '../xlsx.ts'

const SCOPE = '($2::bigint[] is null or s.router_id = any($2))'
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']

/** Barres d'une seule série, avec un tableau équivalent. */
export function bars(title: string, note: string, rows: { label: string; tip: string; value: number; cells: (string | number)[] }[], head: string[]): Raw {
  const max = Math.max(...rows.map((r) => r.value), 1)
  return html`<figure class="chart"><figcaption>${title}${note ? html`<span class="muted"> · ${note}</span>` : ''}</figcaption>
    <div class="bars" aria-hidden="true">${rows.map((r) => html`<div class="slot" tabindex="-1" data-tip="${r.tip}"><i style="height:${(r.value / max * 100).toFixed(1)}%"></i><b>${r.label}</b></div>`)}</div>
    <details><summary>Voir les chiffres</summary><table><thead><tr>${head.map((h, i) => html`<th class="${i ? 'n' : ''}">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.cells.map((c, i) => html`<td class="${i ? 'n' : ''}">${c}</td>`)}</tr>`)}</tbody></table></details></figure>`
}

/** Analyses : mois, heures, bénéfice, affluence et fidélité. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/ventes/analyse', async (req, reply) => {
    const o = req.org, u = o as any
    const thisMonth = new Date().toLocaleDateString('sv-SE', { timeZone: o.timezone }).slice(0, 7)
    const asked = query(req).mois ?? ''
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) && asked <= thisMonth ? asked : thisMonth
    const [months, hours, profit, busy, loyal, split] = await Promise.all([
      many(pool, `select to_char(m, 'YYYY-MM') as month, count(s.id) n, coalesce(sum(s.amount), 0)::bigint amount from generate_series(date_trunc('month', now() at time zone $3) - interval '11 months', date_trunc('month', now() at time zone $3), '1 month') m
        left join (select s.id, s.amount, date_trunc('month', s.sold_at at time zone r.timezone) mm from sales s join routers r on r.id = s.router_id where s.org_id = $1 and ${SCOPE} and s.sold_at > now() - interval '13 months') s on s.mm = m group by m order by m`, o.id, req.scope, o.timezone),
      many(pool, `select h, count(s.id) n, coalesce(sum(s.amount), 0)::bigint amount from generate_series(0, 23) h
        left join (select s.id, s.amount, extract(hour from s.sold_at at time zone r.timezone)::int hh from sales s join routers r on r.id = s.router_id where s.org_id = $1 and ${SCOPE} and to_char(s.sold_at at time zone r.timezone, 'YYYY-MM') = $3) s on s.hh = h group by h order by h`, o.id, req.scope, month),
      many(pool, `select r.id, r.name, r.deleted_at, r.monthly_cost, coalesce(sum(s.amount), 0)::bigint amount, coalesce(sum(s.commission), 0)::bigint commission from routers r
        left join sales s on s.router_id = r.id and to_char(s.sold_at at time zone r.timezone, 'YYYY-MM') = $3
        where r.org_id = $1 and ($2::bigint[] is null or r.id = any($2)) group by r.id having r.deleted_at is null or sum(s.amount) > 0 order by amount desc`, o.id, req.scope, month),
      many(pool, `select extract(isodow from h.hour at time zone r.timezone)::int d, extract(hour from h.hour at time zone r.timezone)::int h, avg(peak)::float peak from router_hours h join routers r on r.id = h.router_id
        where r.org_id = $1 and ($2::bigint[] is null or r.id = any($2)) and h.hour > now() - interval '28 days' group by 1, 2`, o.id, req.scope),
      many(pool, `select t.mac, count(*) n, sum(s.amount)::bigint amount, max(s.sold_at) last from sales s join tickets t on t.id = s.ticket_id where s.org_id = $1 and ${SCOPE} and t.mac is not null and s.sold_at > now() - interval '60 days' group by t.mac having count(*) > 1 order by n desc, amount desc limit 10`, o.id, req.scope),
      many(pool, `select count(*) people, count(*) filter (where n > 1) back from (select t.mac, count(*) n from sales s join tickets t on t.id = s.ticket_id where s.org_id = $1 and ${SCOPE} and t.mac is not null and s.sold_at > now() - interval '60 days' group by t.mac) x`, o.id, req.scope),
    ])
    const label = (m: string, long = false) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC', month: long ? 'long' : 'short', ...(long && { year: 'numeric' }) })
    const top = Math.max(...busy.map((b) => b.peak), 1)
    const cell = (d: number, h: number) => busy.find((b) => b.d === d && b.h === h)?.peak ?? 0
    // Le mois en cours ne porte que la part déjà écoulée des dépenses.
    const [y, mo] = month.split('-').map(Number) as [number, number]
    const share = month === thisMonth ? new Date().getUTCDate() / new Date(Date.UTC(y, mo, 0)).getUTCDate() : 1
    const net = (r: Row) => r.amount - r.commission - Math.round(r.monthly_cost * share)
    const people = split[0]!
    return page(req, reply, 'Analyse des ventes', html`
      <section class="card">${bars('Ventes par mois', '12 derniers mois', months.map((m) => ({ label: label(m.month), value: m.amount, tip: `${label(m.month, true)} : ${money(m.amount, u)}, ${plural(m.n, 'ticket')}`, cells: [label(m.month, true), m.n, money(m.amount, u)] })), ['Mois', 'Tickets', 'Montant'])}</section>
      <form class="filters" method="get"><label>Mois <input type="month" name="mois" value="${month}" max="${thisMonth}"></label><button class="btn quiet">Afficher</button></form>
      <section class="card">${bars(`Ventes par heure, ${label(month, true)}`, '', hours.map((h) => ({ label: String(h.h), value: h.amount, tip: `De ${h.h} h à ${h.h + 1} h : ${money(h.amount, u)}, ${plural(h.n, 'ticket')}`, cells: [`${h.h} h`, h.n, money(h.amount, u)] })), ['Heure', 'Tickets', 'Montant'])}</section>
      <form method="post" action="/app/ventes/depenses" class="card"><h2>Bénéfice par routeur, ${label(month, true)}</h2><div class="scroll"><table><thead><tr><th>Routeur</th><th class="n">Ventes</th><th class="n">Commissions</th><th class="n">Dépenses par mois</th><th class="n">Bénéfice</th></tr></thead><tbody>
        ${profit.map((r) => html`<tr><td>${r.name}</td><td class="n">${money(r.amount, u)}</td><td class="n">${money(r.commission, u)}</td><td class="n">${r.deleted_at ? '' : html`<input class="short" name="cost${r.id}" inputmode="decimal" value="${r.monthly_cost / 10 ** o.decimals}" aria-label="Dépenses par mois de ${r.name}">`}</td><td class="n"><b>${money(net(r), u)}</b></td></tr>`)}</tbody></table></div>
        <p class="muted">Dépenses : internet, électricité, loyer.${share < 1 ? ' Pour le mois en cours, seule la part des jours écoulés est retirée.' : ''} Les frais de votre prestataire de paiement ne sont pas comptés.</p><button class="btn quiet">Enregistrer les dépenses</button></form>
      <section class="card"><h2>Affluence <span class="muted">clients connectés en même temps, moyenne des 4 dernières semaines</span></h2>${busy.length ? html`<div class="scroll"><table class="heat"><thead><tr><th></th>${Array.from({ length: 24 }, (_, h) => html`<th>${h}</th>`)}</tr></thead><tbody>
        ${DAYS.map((name, d) => html`<tr><th>${name}</th>${Array.from({ length: 24 }, (_, h) => { const v = cell(d + 1, h); return html`<td style="--v:${(v / top).toFixed(2)}" title="${name}, ${h} h : ${Math.round(v)}">${v >= 0.5 ? Math.round(v) : ''}</td>` })}</tr>`)}</tbody></table></div>` : html`<p class="muted">Les relevés commencent dès qu’un routeur est relié.</p>`}</section>
      <section class="card"><h2>Fidélité <span class="muted">60 derniers jours</span></h2>${people.people ? html`<p><b>${plural(people.back, 'appareil')}</b> sur ${people.people.toLocaleString('fr-FR')} ${people.back > 1 ? 'sont revenus' : 'est revenu'} acheter au moins un second ticket (${Math.round(people.back / people.people * 100)} %).</p>
        ${loyal.length ? html`<table><thead><tr><th>Appareil</th><th class="n">Tickets</th><th class="n">Dépensé</th></tr></thead><tbody>${loyal.map((l) => html`<tr><td class="code"><a href="/app/tickets?q=${l.mac}">${l.mac}</a></td><td class="n">${l.n}</td><td class="n">${money(l.amount, u)}</td></tr>`)}</tbody></table>` : ''}
        <p class="muted">Certains téléphones changent d’adresse d’un réseau à l’autre : le vrai chiffre peut être plus haut.</p>` : html`<p class="muted">Pas encore assez de connexions.</p>`}</section>`,
    html`<a class="btn quiet" href="/app/ventes">Détail des ventes</a>`)
  })

  app.post('/app/ventes/depenses', async (req, reply) => {
    const b = body(req)
    for (const r of await many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null and ($2::bigint[] is null or id = any($2))', req.org.id, req.scope)) {
      if (b[`cost${r.id}`] !== undefined) await run(pool, 'update routers set monthly_cost = $2 where id = $1', r.id, amount(b, `cost${r.id}`, `Dépenses de ${r.name}`, req.org.decimals))
    }
    await log(pool, req.org.id, req.user.email, 'Dépenses des routeurs modifiées.')
    flash(reply, 'Dépenses enregistrées.')
    return reply.redirect('/app/ventes/analyse')
  })

  /** Copie complète des données du compte. */
  app.get('/app/export', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const o = req.org
    const at = (c: string) => `to_char(${c} at time zone '${o.timezone.replaceAll("'", '')}', 'YYYY-MM-DD HH24:MI')`
    const n = (v: number) => v / 10 ** o.decimals
    const get = (sql: string) => many(pool, sql, o.id)
    const [plans, routers, vendors, customers, tickets, sales, paid, online, audit] = await Promise.all([
      get('select * from plans where org_id = $1 order by id'), get('select * from routers where org_id = $1 order by id'), get('select * from vendors where org_id = $1 order by id'),
      get('select c.*, t.code from customers c join tickets t on t.id = c.ticket_id where c.org_id = $1 order by c.id'),
      get(`select t.*, p.name plan, r.name router, v.name vendor, ${at('t.created_at')} c, ${at('t.activated_at')} a, ${at('t.expires_at')} e from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id where t.org_id = $1 order by t.id desc limit 200000`),
      get(`select s.*, ${at('s.sold_at')} a, t.code, p.name plan, r.name router, v.name vendor from sales s join tickets t on t.id = s.ticket_id join plans p on p.id = s.plan_id join routers r on r.id = s.router_id left join vendors v on v.id = s.vendor_id where s.org_id = $1 order by s.id desc limit 200000`),
      get(`select x.*, v.name vendor, ${at('x.created_at')} a from vendor_payments x join vendors v on v.id = x.vendor_id where x.org_id = $1 order by x.id`),
      get(`select x.*, p.name plan, ${at('x.created_at')} a from payments x join plans p on p.id = x.plan_id where x.org_id = $1 order by x.created_at desc limit 200000`),
      get(`select what, author, ${at('at')} a from audit where org_id = $1 order by id desc limit 100000`),
    ])
    const cur = o.currency
    const STATUS: Record<string, string> = { new: 'Pas utilisé', active: 'En cours', expired: 'Terminé', deleted: 'Supprimé' }
    const file = workbook([
      { name: 'Ventes', head: ['Date', 'Ticket', 'Forfait', 'Routeur', 'Vendeur', 'Canal', `Montant ${cur}`, `Commission ${cur}`], rows: sales.map((s) => [s.a, s.code, s.plan, s.router, s.vendor, s.channel === 'online' ? 'En ligne' : s.channel === 'vendor' ? 'Vendeur' : 'Direct', n(s.amount), n(s.commission)]) },
      { name: 'Tickets', head: ['Code', 'Mot de passe', 'État', 'Forfait', 'Routeur', 'Vendeur', `Prix ${cur}`, 'Créé', 'Première connexion', 'Fin'], rows: tickets.map((t) => [t.code, t.password, STATUS[t.status], t.plan, t.router, t.vendor, n(t.price), t.c, t.a, t.e]) },
      { name: 'Clients', head: ['Nom', 'Téléphone', 'Identifiant', 'Note'], rows: customers.map((c) => [c.name, c.phone, c.code, c.note]) },
      { name: 'Vendeurs', head: ['Nom', 'Téléphone', 'Commission %', 'Retiré'], rows: vendors.map((v) => [v.name, v.phone, v.commission_pct, v.archived_at ? 'oui' : '']) },
      { name: 'Versements', head: ['Date', 'Vendeur', `Montant ${cur}`, 'Note', 'Annulé'], rows: paid.map((p) => [p.a, p.vendor, n(p.amount), p.note, p.cancelled_at ? 'oui' : '']) },
      { name: 'Paiements en ligne', head: ['Date', 'Référence', 'Prestataire', 'Forfait', 'État', `Montant ${cur}`], rows: online.map((p) => [p.a, p.id, p.provider, p.plan, p.status, n(p.amount)]) },
      { name: 'Forfaits', head: ['Nom', `Prix ${cur}`, 'Durée', 'Réception kbit/s', 'Envoi kbit/s', 'Appareils', 'Volume Mo', 'Retiré'], rows: plans.map((p) => [p.name, n(p.price), duration(p.duration_s), p.down_kbps, p.up_kbps, p.devices, p.quota_mb, p.archived_at ? 'oui' : '']) },
      { name: 'Routeurs', head: ['Nom', 'Lieu', 'Modèle', 'RouterOS', `Dépenses par mois ${cur}`, 'Retiré'], rows: routers.map((r) => [r.name, r.place, r.board, r.version, n(r.monthly_cost), r.deleted_at ? 'oui' : '']) },
      { name: 'Journal', head: ['Date', 'Auteur', 'Action'], rows: audit.map((a) => [a.a, a.author, a.what]) },
    ])
    await log(pool, o.id, req.user.email, 'Export complet du compte téléchargé.')
    return reply.type(XLSX).header('content-disposition', `attachment; filename="${config.appName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-export-${new Date().toISOString().slice(0, 10)}.xlsx"`).send(file)
  })
}
