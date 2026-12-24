import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireOrg } from '../auth.ts'
import { many, one, pool, type Row } from '../db.ts'
import { money, plural, when } from '../format.ts'
import { html } from '../html.ts'
import { query } from '../input.ts'
import { options, page, pager } from '../layout.ts'

const CHANNEL: Record<string, string> = { direct: 'Vente directe', vendor: 'Vendeur', online: 'En ligne' }
const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))

/** Les jours sont ceux du site, pas ceux du serveur. */
const FROM = `from sales s join routers r on r.id = s.router_id join plans p on p.id = s.plan_id join tickets t on t.id = s.ticket_id left join vendors v on v.id = s.vendor_id
  where s.org_id = $1 and (s.sold_at at time zone r.timezone)::date between $2::date and $3::date and ($4 = 0 or s.router_id = $4) and ($5 = 0 or s.vendor_id = $5) and ($6::bigint[] is null or s.router_id = any($6))`

const csv = (v: unknown) => {
  const s = String(v ?? '')
  // Une cellule qui commence par = + - @ serait lue comme une formule par Excel.
  return `"${(/^[=+\-@\t]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  const filters = ({ org, scope }: FastifyRequest, q: Record<string, string | undefined>) => {
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: org.timezone })
    const from = isDay(q.du) ? q.du! : `${today.slice(0, 8)}01`
    const to = isDay(q.au) ? q.au! : today
    return { from, to, args: [org.id, from, to, Number(q.routeur) || 0, Number(q.vendeur) || 0, scope] as const }
  }

  app.get('/app/ventes', async (req, reply) => {
    const q = query(req)
    const f = filters(req, q)
    const u = req.org as any
    const pageNo = Math.max(1, Number(q.page) || 1)
    const [sum, byRouter, byVendor, byPlan, list, routers, vendors] = await Promise.all([
      one(pool, `select count(*) n, coalesce(sum(s.amount), 0)::bigint amount, coalesce(sum(s.commission), 0)::bigint commission, coalesce(sum(s.amount) filter (where s.channel = 'online'), 0)::bigint online ${FROM}`, ...f.args),
      many(pool, `select r.name label, count(*) n, sum(s.amount)::bigint amount ${FROM} group by r.id order by amount desc`, ...f.args),
      many(pool, `select case s.channel when 'direct' then 'Vente directe' when 'online' then 'En ligne' else v.name end as label, count(*) n, sum(s.amount)::bigint amount ${FROM} group by s.channel, v.id order by amount desc`, ...f.args),
      many(pool, `select p.name label, count(*) n, sum(s.amount)::bigint amount ${FROM} group by p.id order by amount desc`, ...f.args),
      many(pool, `select s.*, t.code, p.name plan, r.name router, r.timezone, v.name vendor ${FROM} order by s.sold_at desc limit 51 offset $7`, ...f.args, (pageNo - 1) * 50),
      many(pool, 'select id, name from routers where org_id = $1 and ($2::bigint[] is null or id = any($2)) order by name', req.org.id, req.scope),
      many(pool, 'select id, name from vendors where org_id = $1 order by name', req.org.id),
    ])
    const params = new URLSearchParams({ du: f.from, au: f.to, ...(q.routeur && { routeur: q.routeur }), ...(q.vendeur && { vendeur: q.vendeur }) })
    const split = (title: string, rows: Row[]) => html`<section class="card"><h2>${title}</h2><table><tbody>${rows.map((r) => html`<tr><td>${r.label}</td><td class="n muted">${plural(r.n, 'ticket')}</td><td class="n"><b>${money(r.amount, u)}</b></td></tr>`)}</tbody></table></section>`
    return page(req, reply, 'Ventes', html`
      <form class="filters" method="get"><label>Du <input type="date" name="du" value="${f.from}"></label><label>au <input type="date" name="au" value="${f.to}"></label>
        <select name="routeur" aria-label="Routeur">${options([['', 'Tous les routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])], q.routeur)}</select>
        <select name="vendeur" aria-label="Vendeur">${options([['', 'Tous les vendeurs'], ...vendors.map((v) => [v.id, v.name] as [number, string])], q.vendeur)}</select><button class="btn quiet">Afficher</button></form>
      <section class="today"><div class="hero"><span>Total</span><strong>${money(sum!.amount, u)}</strong><p>${plural(sum!.n, 'ticket')}</p></div>
        <dl><div><dt>Commissions des vendeurs</dt><dd>${money(sum!.commission, u)}</dd></div><div><dt>Payé en ligne</dt><dd>${money(sum!.online, u)}</dd></div></dl></section>
      ${sum!.n ? html`<div class="three">${split('Par routeur', byRouter)}${split('Par vendeur', byVendor)}${split('Par forfait', byPlan)}</div>
      <section class="card"><h2>Détail</h2><div class="scroll"><table><thead><tr><th>Date</th><th>Ticket</th><th>Forfait</th><th>Routeur</th><th>Vendu par</th><th class="n">Montant</th></tr></thead><tbody>
        ${list.slice(0, 50).map((s) => html`<tr><td>${when(s.sold_at, s.timezone)}</td><td class="code">${s.code}</td><td>${s.plan}</td><td>${s.router}</td><td>${s.vendor ?? CHANNEL[s.channel]}</td><td class="n">${money(s.amount, u)}</td></tr>`)}</tbody></table></div></section>${pager(params, pageNo, list.length > 50)}`
        : html`<p>Aucune vente sur cette période. Une vente apparaît à la première connexion d’un ticket.</p>`}`,
    html`<a class="btn quiet" href="/app/ventes.csv?${params}">Exporter pour Excel</a>`)
  })

  app.get('/app/ventes.csv', async (req, reply) => {
    const f = filters(req, query(req))
    const list = await many(pool, `select to_char(s.sold_at at time zone r.timezone, 'YYYY-MM-DD HH24:MI') as at, t.code, p.name plan, r.name router, s.channel, v.name vendor, s.amount, s.commission ${FROM} order by s.sold_at`, ...f.args)
    const n = (v: number) => (v / 10 ** req.org.decimals).toFixed(req.org.decimals).replace('.', ',')
    const rows = [['Date', 'Ticket', 'Forfait', 'Routeur', 'Canal', 'Vendeur', `Montant ${req.org.currency}`, 'Commission'], ...list.map((s) => [s.at, s.code, s.plan, s.router, CHANNEL[s.channel], s.vendor, n(s.amount), n(s.commission)])]
    return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="ventes-${f.from}-${f.to}.csv"`)
      .send(`\ufeff${rows.map((r) => r.map(csv).join(';')).join('\r\n')}\r\n`)
  })
}
