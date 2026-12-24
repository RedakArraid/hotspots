import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { phoneFor } from '../countries.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money, plural, when } from '../format.ts'
import { html } from '../html.ts'
import { amount, body, found, id, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page, shell } from '../layout.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

const form = (v?: Row) => html`<form method="post" class="form card">
  ${field('Nom', html`<input name="name" value="${v?.name ?? ''}" required maxlength="60">`)}
  ${field('Téléphone', html`<input name="phone" type="tel" value="${v?.phone ? `+${v.phone}` : ''}">`, 'Facultatif : sert au rappel WhatsApp et à la connexion du vendeur.')}
  ${field('Commission (%)', html`<input name="commission" inputmode="decimal" value="${v?.commission_pct ?? 0}" required>`, 'La part que le vendeur garde sur chaque ticket. Un changement vaut pour les prochaines ventes.')}
  <button class="btn">Enregistrer</button></form>`

function read(req: FastifyRequest) {
  const b = body(req)
  const typed = text(b, 'phone', 'Téléphone', 30, false)
  const phone = typed ? phoneFor(req.org.country, typed) : ''
  if (phone === null) throw new UserError('Ce numéro de téléphone n’est pas valable. Ajoutez l’indicatif du pays, par exemple +225.')
  const pct = Number(String(b.commission ?? '').replace(',', '.'))
  if (!(pct >= 0 && pct <= 100)) throw new UserError('La commission va de 0 à 100 %.')
  return [text(b, 'name', 'Nom', 60), phone, Math.round(pct * 100) / 100] as const
}

const get = async (req: FastifyRequest) => found(await one(pool, `${VENDOR_TOTALS} where v.id = $1 and v.org_id = $2`, id((req.params as any).id), req.org.id))

const balance = (v: Row, org: Row) => v.debt < 0 ? `${money(-v.debt, org as any)} d’avance` : money(v.debt, org as any)

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/vendeurs', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 60)
    const statut = ['actifs', 'suspendus', 'dette', 'tous'].includes(q.statut ?? '') ? q.statut! : 'tous'
    const all = await many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where archived_at is null or debt <> 0 order by debt desc, name`, req.org.id)
    const filtered = all.filter((v) => {
      if (search && !`${v.name} ${v.phone}`.toLowerCase().includes(search)) return false
      if (statut === 'actifs' && (v.suspended || v.archived_at)) return false
      if (statut === 'suspendus' && !v.suspended) return false
      if (statut === 'dette' && v.debt <= 0) return false
      return true
    })
    const u = req.org as any
    const totalDebt = all.reduce((n, v) => n + Math.max(0, v.debt), 0)
    const debtors = all.filter((v) => v.debt > 0).length
    const add = html`<a class="btn" href="/app/vendeurs/nouveau">+ Nouveau vendeur</a>`

    return page(req, reply, 'Vendeurs', html`
      ${guideLink('vendeurs', 4)}
      ${all.length ? html`
        <section class="card">
          <div class="kpi">
            <div><span class="kpi-label">On vous doit</span><strong>${money(totalDebt, u)}</strong><br><small>${plural(debtors, 'vendeur')} sur ${all.length}</small></div>
            <div class="btns">
              <a class="btn quiet small" href="/app/vendeurs?statut=dette">Voir ceux qui doivent</a>
              ${statut !== 'tous' || search ? html`<a href="/app/vendeurs">Tout voir</a>` : ''}
            </div>
          </div>
        </section>

        <form method="get" class="filters">
          <input name="q" type="search" value="${search}" placeholder="Nom ou téléphone" aria-label="Rechercher un vendeur">
          <select name="statut" aria-label="Statut">${options([['tous', 'Tous les statuts'], ['actifs', 'Actifs'], ['suspendus', 'Suspendus'], ['dette', 'Qui doivent']], statut)}</select>
          <button class="btn quiet">Rechercher</button>
        </form>

        <section class="card scroll"><table>
          <thead><tr><th>Vendeur</th><th>Statut</th><th class="n">Doit</th><th class="n">Stock</th><th class="n">Vendu</th><th class="n">Commission</th><th></th></tr></thead>
          <tbody>${filtered.map((v) => {
            const reminder = `Bonjour ${v.name}, vous devez ${money(v.debt, u)} à ${req.org.name} pour ${plural(v.sold_n, 'ticket vendu', 'tickets vendus')}. Merci de passer régler.`
            return html`<tr>
              <td><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a>${v.phone ? html`<br><small>+${v.phone}</small>` : ''}</td>
              <td>${v.archived_at ? badge('off', 'Retiré') : v.suspended ? badge('bad', 'Suspendu') : badge('ok', 'Actif')}</td>
              <td class="n"><b>${balance(v, req.org)}</b></td>
              <td class="n">${v.stock_n}</td>
              <td class="n">${money(v.sold, u)}</td>
              <td class="n">${money(v.commission, u)}</td>
              <td class="acts">
                ${v.phone && v.debt > 0 ? html`<a class="btn quiet small" target="_blank" rel="noopener" href="https://wa.me/${v.phone}?text=${encodeURIComponent(reminder)}">Relancer</a>` : ''}
                <a class="btn quiet small" href="/app/vendeurs/${v.id}">Encaisser</a>
              </td>
            </tr>`
          })}</tbody>
        </table></section>
        <p class="muted">Une vente compte à la première connexion du ticket. Le vendeur ne peut donc ni l’oublier ni la cacher.</p>`
      : empty('Aucun vendeur', 'Confiez des tickets à un vendeur : sa dette se calcule toute seule, à chaque ticket utilisé.', add)}`, all.length ? add : undefined)
  })

  app.get('/app/vendeurs/nouveau', async (req, reply) => page(req, reply, 'Ajouter un vendeur', form()))
  app.post('/app/vendeurs/nouveau', async (req, reply) => {
    const v = read(req)
    const row = (await one(pool, 'insert into vendors (org_id, name, phone, commission_pct) values ($1, $2, $3, $4) returning id', req.org.id, ...v))!
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v[0]} » ajouté, commission ${v[2]} %.`, { subject: v[0] })
    return reply.redirect(`/app/vendeurs/${row.id}`)
  })

  app.get('/app/vendeurs/:id', async (req, reply) => {
    const v = await get(req)
    const org = req.org
    const u = org as any
    const [pays, sales, account] = await Promise.all([
      many(pool, 'select * from vendor_payments where vendor_id = $1 order by id desc limit 50', v.id),
      many(pool, `select s.sold_at, s.amount, s.commission, p.name plan, t.code, r.name router, r.timezone from sales s join plans p on p.id = s.plan_id join tickets t on t.id = s.ticket_id join routers r on r.id = s.router_id
        where s.vendor_id = $1 order by s.sold_at desc limit 20`, v.id),
      one(pool, `select email, phone from users where vendor_id = $1 limit 1`, v.id),
    ])
    const reminder = `Bonjour ${v.name}, vous devez ${money(v.debt, u)} à ${org.name} pour ${plural(v.sold_n, 'ticket vendu', 'tickets vendus')}. Merci de passer régler.`
    return page(req, reply, v.name, html`
      <section class="today"><div class="hero"><span>${v.debt < 0 ? 'Avance du vendeur' : 'Doit'}</span><strong>${money(Math.abs(v.debt), u)}</strong>
        <p>${plural(v.sold_n, 'ticket vendu', 'tickets vendus')} : ${money(v.sold, u)}, moins ${money(v.commission, u)} de commission et ${money(v.paid, u)} versés</p></div>
        <dl><div><dt>Tickets en main</dt><dd><a href="/app/tickets?vendeur=${v.id}&etat=new">${v.stock_n}</a></dd></div><div><dt>Leur valeur</dt><dd>${money(v.stock, u)}</dd></div><div><dt>Commission</dt><dd>${v.commission_pct.toLocaleString('fr-FR')} %</dd></div></dl></section>
      <div class="two">
        <form method="post" action="/app/vendeurs/${v.id}/encaisser" class="form card"><h2>Encaisser</h2>
          ${field(`Montant reçu (${org.currency})`, html`<input name="amount" inputmode="decimal" required value="${v.debt > 0 ? v.debt / 10 ** org.decimals : ''}">`)}
          ${field('Note', html`<input name="note" maxlength="120" placeholder="Espèces">`)}
          <button class="btn">Enregistrer le versement</button>
        </form>
        <section class="card"><h2>Actions</h2><div class="btns">
          ${v.phone && v.debt > 0 ? html`<a class="btn quiet" target="_blank" rel="noopener" href="https://wa.me/${v.phone}?text=${encodeURIComponent(reminder)}">Rappeler sur WhatsApp</a>` : ''}
          <a class="btn quiet" href="/app/tickets/nouveau?vendeur=${v.id}">Confier un nouveau lot</a>
          <a class="btn quiet" href="/app/vendeurs/${v.id}/modifier">Modifier</a>
          <form method="post" action="/app/vendeurs/${v.id}/suspendre"><button class="btn quiet">${v.suspended ? 'Réactiver' : 'Suspendre'}</button></form>
          ${v.archived_at ? '' : html`<form method="post" action="/app/vendeurs/${v.id}/retirer" data-confirm="Retirer ${v.name} ? Son historique est conservé."><button class="btn danger">Retirer</button></form>`}
        </div>
        <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
        <h3>Accès espace vendeur</h3>
        ${account ? html`<p class="muted">Connecté avec <b>${account.email}</b>${account.phone ? ` / +${account.phone}` : ''}.</p>`
          : html`<form method="post" action="/app/vendeurs/${v.id}/acces" class="btns">
            <input name="email" type="email" placeholder="E-mail du vendeur" required style="flex:1;min-width:180px">
            <button class="btn quiet small">Créer un accès</button>
          </form>`}
        </section>
      </div>
      <section class="card"><h2>Versements</h2>${pays.length ? html`<ul class="rows">${pays.map((p) => html`<li class="${p.cancelled_at ? 'void' : ''}"><div><b>${money(p.amount, u)}</b><small>${when(p.created_at, org.timezone)}${p.note ? ` · ${p.note}` : ''}${p.cancelled_at ? ' · annulé' : ''}</small></div>
        ${p.cancelled_at ? '' : html`<div class="btns"><a class="btn quiet small" href="/app/vendeurs/${v.id}/recus/${p.id}">Reçu</a><form method="post" action="/app/vendeurs/${v.id}/versements/${p.id}/annuler" data-confirm="Annuler ce versement de ${money(p.amount, u)} ? La dette du vendeur augmente d’autant."><button class="linkish bad">Annuler</button></form></div>`}</li>`)}</ul>` : html`<p class="muted">Aucun versement.</p>`}</section>
      <section class="card"><h2>Dernières ventes</h2>${sales.length ? html`<ul class="rows">${sales.map((s) => html`<li><div><b class="code">${s.code}</b><small>${s.plan} · ${s.router} · ${when(s.sold_at, s.timezone)}</small></div><span>${money(s.amount, u)}</span></li>`)}</ul>` : html`<p class="muted">Aucun ticket utilisé pour le moment.</p>`}</section>`)
  })

  app.post('/app/vendeurs/:id/suspendre', async (req, reply) => {
    const v = await get(req)
    const next = !v.suspended
    await run(pool, 'update vendors set suspended = $2 where id = $1', v.id, next)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » ${next ? 'suspendu' : 'réactivé'}.`, { subject: v.name })
    flash(reply, next ? `${v.name} est suspendu.` : `${v.name} est réactivé.`)
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })

  app.post('/app/vendeurs/:id/acces', async (req, reply) => {
    const v = await get(req)
    const email = text(body(req), 'email', 'E-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Adresse e-mail non valable.')
    if (await one(pool, 'select 1 from users where email = $1', email)) throw new UserError('Un compte utilise déjà cette adresse e-mail.')
    const rawTok = token(24)
    await run(pool, `insert into org_invitations (token_hash, org_id, email, name, role, vendor_id, expires_at)
      values ($1, $2, $3, $4, 'vendor', $5, now() + interval '7 days')`, sha256(rawTok), req.org.id, email, v.name, v.id)
    const url = `${config.publicUrl}/invitation/${rawTok}`
    await log(pool, req.org.id, req.user.email, `Invitation espace vendeur créée pour ${v.name} (${email}).`, { subject: v.name })
    return page(req, reply, 'Invitation vendeur prête', html`<section class="card">
      <p>Envoyez ce lien à <b>${v.name}</b> pour qu’il choisisse son mot de passe et accède à son espace vendeur. Valable 7 jours.</p>
      <pre class="cmd"><code>${url}</code></pre>
      <div class="btns">
        <button type="button" class="btn" data-copy=".cmd code">Copier le lien</button>
        ${v.phone ? html`<a class="btn wa-btn" target="_blank" rel="noopener" href="https://wa.me/${v.phone}?text=${encodeURIComponent(`Bonjour ${v.name}, voici ton lien d’accès vendeur ${config.appName} : ${url}`)}">Envoyer sur WhatsApp</a>` : ''}
        <a class="btn quiet" href="/app/vendeurs/${v.id}">Retour au vendeur</a>
      </div>
    </section>`)
  })

  app.get('/app/vendeurs/:id/modifier', async (req, reply) => { const v = await get(req); return page(req, reply, `Modifier ${v.name}`, form(v)) })
  app.post('/app/vendeurs/:id/modifier', async (req, reply) => {
    const v = await get(req)
    const next = read(req)
    await run(pool, 'update vendors set name = $2, phone = $3, commission_pct = $4 where id = $1', v.id, ...next)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » modifié${next[2] !== v.commission_pct ? ` : commission de ${v.commission_pct} % à ${next[2]} %` : ''}.`, { subject: v.name })
    flash(reply, 'Vendeur modifié.')
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })
  app.post('/app/vendeurs/:id/retirer', async (req, reply) => {
    const v = await get(req)
    if (v.stock_n) throw new UserError(`${v.name} a encore ${plural(v.stock_n, 'ticket')} en main. Reprenez-les ou supprimez-les d’abord.`)
    await run(pool, 'update vendors set archived_at = now() where id = $1', v.id)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » retiré.`, { subject: v.name })
    flash(reply, `${v.name} est retiré.`)
    return reply.redirect('/app/vendeurs')
  })

  app.post('/app/vendeurs/:id/encaisser', async (req, reply) => {
    const v = await get(req)
    const b = body(req)
    const sum = amount(b, 'amount', 'Montant reçu', req.org.decimals)
    if (!sum) throw new UserError('Le montant doit être supérieur à zéro.')
    const p = await tx(async (db) => {
      const row = (await one(db, 'insert into vendor_payments (org_id, vendor_id, amount, note) values ($1, $2, $3, $4) returning id', req.org.id, v.id, sum, text(b, 'note', 'Note', 120, false)))!
      await log(db, req.org.id, req.user.email, `Versement de ${money(sum, req.org as any)} reçu de ${v.name}.`, { subject: v.name })
      return row
    })
    return reply.redirect(`/app/vendeurs/${v.id}/recus/${p.id}`)
  })
  app.post('/app/vendeurs/:id/versements/:pay/annuler', async (req, reply) => {
    const v = await get(req)
    const p = found(await one(pool, 'update vendor_payments set cancelled_at = now() where id = $1 and vendor_id = $2 and cancelled_at is null returning amount', id((req.params as any).pay), v.id))
    await log(pool, req.org.id, req.user.email, `Versement de ${money(p.amount, req.org as any)} de ${v.name} annulé.`, { subject: v.name })
    flash(reply, 'Versement annulé.')
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })

  app.get('/app/vendeurs/:id/recus/:pay', async (req, reply) => {
    const v = await get(req)
    const p = found(await one(pool, 'select * from vendor_payments where id = $1 and vendor_id = $2', id((req.params as any).pay), v.id))
    const u = req.org as any
    const after = (await one(pool, `select (coalesce((select sum(amount - commission) from sales where vendor_id = $1 and sold_at <= p.created_at), 0)
      - coalesce((select sum(amount) from vendor_payments where vendor_id = $1 and cancelled_at is null and created_at <= p.created_at), 0))::bigint debt from vendor_payments p where p.id = $2`, v.id, p.id))!.debt
    return reply.type('text/html').send(shell(`Reçu ${p.id}`, html`<div class="toolbar"><a href="/app/vendeurs/${v.id}">Retour à ${v.name}</a><button class="btn" data-print>Imprimer ou enregistrer en PDF</button></div>
      <article class="receipt"><p class="brand">${req.org.name}</p><h1>Reçu n° ${p.id}</h1>${p.cancelled_at ? html`<p class="note bad">Versement annulé</p>` : ''}
      <dl class="facts"><div><dt>Reçu de</dt><dd>${v.name}</dd></div><div><dt>Le</dt><dd>${day(p.created_at, req.org.timezone)}</dd></div><div><dt>Montant</dt><dd><strong>${money(p.amount, u)}</strong></dd></div>
      <div><dt>${after < 0 ? 'Avance' : 'Reste à payer'}</dt><dd>${money(Math.abs(after), u)}</dd></div>${p.note ? html`<div><dt>Note</dt><dd>${p.note}</dd></div>` : ''}</dl><p class="muted">Édité avec ${config.appName}</p></article>`, 'print'))
  })
}
