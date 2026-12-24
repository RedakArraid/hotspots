import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { many, pool } from '../db.ts'
import { html } from '../html.ts'
import { query } from '../input.ts'
import { guideLink, page } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

const csvCell = (v: unknown) => {
  const s = String(v ?? '')
  return `"${(/^[=+\-@\t]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`
}
const toCsv = (headers: string[], rows: unknown[][]) =>
  `\ufeff${[headers, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/exports', async (req, reply) => {
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: req.org.timezone })
    const startMonth = `${today.slice(0, 8)}01`
    return page(req, reply, 'Exports', html`
      ${guideLink('exports', 2)}
      <p class="muted">Téléchargez vos données au format CSV (compatible Excel, LibreOffice et Google Sheets).</p>
      <div class="two">
        <section class="card">
          <h2>Ventes</h2>
          <p class="muted">Toutes les ventes enregistrées avec canal, vendeur, forfait, routeur et commission.</p>
          <form method="get" action="/app/ventes.csv" class="form" style="max-width:none">
            <div class="pair"><label>Du <input type="date" name="du" value="${startMonth}"></label><label>Au <input type="date" name="au" value="${today}"></label></div>
            <button class="btn quiet">Télécharger les ventes (CSV)</button>
          </form>
        </section>
        <section class="card">
          <h2>Tickets</h2>
          <p class="muted">Liste des tickets créés (code, état, forfait, routeur, vendeur, dates).</p>
          <a class="btn quiet" href="/app/exports/tickets.csv">Télécharger les tickets (CSV)</a>
        </section>
        <section class="card">
          <h2>Vendeurs et dettes</h2>
          <p class="muted">Bilan par vendeur : stock en main, ventes, commissions, versements et dette restante.</p>
          <a class="btn quiet" href="/app/exports/vendeurs.csv">Télécharger les vendeurs (CSV)</a>
        </section>
        <section class="card">
          <h2>Versements vendeurs</h2>
          <p class="muted">Historique des encaissements et annulations.</p>
          <a class="btn quiet" href="/app/exports/versements.csv">Télécharger les versements (CSV)</a>
        </section>
        <section class="card">
          <h2>Journal d’audit</h2>
          <p class="muted">Toutes les actions enregistrées sur votre compte.</p>
          <a class="btn quiet" href="/app/exports/journal.csv">Télécharger le journal (CSV)</a>
        </section>
      </div>`)
  })

  app.get('/app/exports/tickets.csv', async (req, reply) => {
    const etat = query(req).etat ?? ''
    const list = await many(pool, `select t.code, t.status, p.name plan, r.name router, v.name vendor, t.batch_id, t.price,
        to_char(t.created_at at time zone r.timezone, 'YYYY-MM-DD HH24:MI') created,
        to_char(t.activated_at at time zone r.timezone, 'YYYY-MM-DD HH24:MI') activated,
        to_char(t.expires_at at time zone r.timezone, 'YYYY-MM-DD HH24:MI') expires
      from tickets t join plans p on p.id = t.plan_id join routers r on r.id = t.router_id left join vendors v on v.id = t.vendor_id
      where t.org_id = $1 and ($2 = '' or t.status = $2) order by t.id desc limit 10000`, req.org.id, etat)
    const n = (v: number) => (v / 10 ** req.org.decimals).toFixed(req.org.decimals).replace('.', ',')
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="tickets.csv"')
      .send(toCsv(['Code', 'État', 'Forfait', 'Routeur', 'Vendeur', 'Lot', `Prix ${req.org.currency}`, 'Créé', 'Activé', 'Expire'],
        list.map((t) => [t.code, t.status, t.plan, t.router, t.vendor ?? '', t.batch_id ?? '', n(t.price), t.created, t.activated ?? '', t.expires ?? ''])))
  })

  app.get('/app/exports/vendeurs.csv', async (req, reply) => {
    const list = await many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x order by debt desc, name`, req.org.id)
    const n = (v: number) => (v / 10 ** req.org.decimals).toFixed(req.org.decimals).replace('.', ',')
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="vendeurs.csv"')
      .send(toCsv(['Nom', 'Téléphone', 'Commission %', 'Suspendu', 'Tickets en main', 'Vendu', 'Commission', 'Versé', 'Dette'],
        list.map((v) => [v.name, v.phone ? `+${v.phone}` : '', v.commission_pct, v.suspended ? 'Oui' : 'Non', v.stock_n, n(v.sold), n(v.commission), n(v.paid), n(v.debt)])))
  })

  app.get('/app/exports/versements.csv', async (req, reply) => {
    const list = await many(pool, `select vp.id, v.name vendor, vp.amount, vp.note,
        to_char(vp.created_at at time zone $2, 'YYYY-MM-DD HH24:MI') at, vp.cancelled_at
      from vendor_payments vp join vendors v on v.id = vp.vendor_id where vp.org_id = $1 order by vp.id desc limit 10000`, req.org.id, req.org.timezone)
    const n = (v: number) => (v / 10 ** req.org.decimals).toFixed(req.org.decimals).replace('.', ',')
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="versements.csv"')
      .send(toCsv(['N°', 'Date', 'Vendeur', `Montant ${req.org.currency}`, 'Note', 'Annulé'],
        list.map((p) => [p.id, p.at, p.vendor, n(p.amount), p.note, p.cancelled_at ? 'Oui' : 'Non'])))
  })

  app.get('/app/exports/journal.csv', async (req, reply) => {
    const list = await many(pool, `select to_char(at at time zone $2, 'YYYY-MM-DD HH24:MI') at, author, what, subject, is_team
      from audit where org_id = $1 order by id desc limit 10000`, req.org.id, req.org.timezone)
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="journal.csv"')
      .send(toCsv(['Date', 'Acteur', 'Action', 'Sujet', 'Assistance'],
        list.map((a) => [a.at, a.author, a.what, a.subject, a.is_team ? 'Oui' : 'Non'])))
  })
}
