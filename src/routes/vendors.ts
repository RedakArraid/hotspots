import type { FastifyInstance, FastifyRequest } from 'fastify'
import { may } from '../access.ts'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { phoneFor } from '../countries.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money, plural, when } from '../format.ts'
import { sha256, token } from '../crypto.ts'
import { html, raw } from '../html.ts'
import { amount, body, found, id, integer, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page, shell } from '../layout.ts'
import { fromApp } from '../mobile.ts'
import { whatsapp } from '../share.ts'
import { VENDOR_TOTALS } from '../tickets.ts'

const form = (v?: Row) => html`<form method="post" class="form card">
  ${field('Nom', html`<input name="name" value="${v?.name ?? ''}" required maxlength="60">`)}
  ${field('Téléphone', html`<input name="phone" type="tel" value="${v?.phone ? `+${v.phone}` : ''}">`, 'Facultatif : sert au rappel WhatsApp, et à son accès pour vendre depuis son téléphone.')}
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

export const getVendor = async (req: FastifyRequest) => found(await one(pool, `${VENDOR_TOTALS} where v.id = $1 and v.org_id = $2`, id((req.params as any).id), req.org.id))

const balance = (v: Row, org: Row) => v.debt < 0 ? `${money(-v.debt, org as any)} d’avance` : money(v.debt, org as any)

const reminder = (org: Row, v: Row) => `Bonjour ${v.name}, vous devez ${money(v.debt, org as any)} à ${org.name} pour ${plural(v.sold_n, 'ticket vendu', 'tickets vendus')}. Merci de passer régler.`

const SHOW: Record<string, [string, (v: Row) => boolean]> = {
  '': ['Tous les vendeurs', () => true], dette: ['Qui doivent de l’argent', (v) => v.debt > 0], actifs: ['Actifs', (v) => !v.suspended && !v.archived_at], suspendus: ['Suspendus', (v) => v.suspended],
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/vendeurs', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 60)
    const status = Object.hasOwn(SHOW, q.statut ?? '') ? q.statut ?? '' : ''
    const all = await many(pool, `select * from (${VENDOR_TOTALS} where v.org_id = $1) x where archived_at is null or debt <> 0 order by debt desc, name`, req.org.id)
    const list = all.filter((v) => SHOW[status]![1](v) && (!search || `${v.name} ${v.phone}`.toLowerCase().includes(search.replace(/^\+/, ''))))
    const u = req.org as any
    const add = may(req.user, '/app/vendeurs/nouveau', true) ? html`<a class="btn" href="/app/vendeurs/nouveau">Ajouter un vendeur</a>` : undefined
    if (!all.length) return page(req, reply, 'Vendeurs', html`${guideLink('vendeurs')}${empty('Aucun vendeur', 'Confiez des tickets à un vendeur : sa dette se calcule toute seule, à chaque ticket utilisé.', add)}`)
    const debtors = all.filter((v) => v.debt > 0)
    return page(req, reply, 'Vendeurs', html`${guideLink('vendeurs')}<section class="card kpi"><div><span class="kpi-label">À encaisser</span><strong>${money(debtors.reduce((n, v) => n + v.debt, 0), u)}</strong><br><small>${plural(debtors.length, 'vendeur')} sur ${all.length}</small></div></section>
      <form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Nom ou téléphone" aria-label="Chercher un vendeur"><select name="statut" aria-label="Statut">${options(Object.entries(SHOW).map(([k, v]) => [k, v[0]] as [string, string]), status)}</select><button class="btn quiet">Filtrer</button>${search || status ? html`<a href="/app/vendeurs">Effacer les filtres</a>` : ''}</form>
      ${list.length ? html`<section class="card"><div class="scroll"><table><thead><tr><th>Vendeur</th><th class="n">Doit</th><th class="n">Tickets en main</th><th class="n">Vendu</th><th class="n">Commission</th><th class="n">Versé</th><th></th></tr></thead><tbody>
      ${list.map((v) => html`<tr><td><a href="/app/vendeurs/${v.id}"><b>${v.name}</b></a>${v.phone ? html`<br><small>+${v.phone}</small>` : ''}${v.archived_at ? html` <small>retiré</small>` : v.suspended ? html` <small>suspendu</small>` : ''}</td><td class="n"><b>${balance(v, req.org)}</b></td><td class="n">${v.stock_n}</td><td class="n">${money(v.sold, u)}</td><td class="n">${money(v.commission, u)}</td><td class="n">${money(v.paid, u)}</td><td class="acts">${v.debt > 0 && v.phone ? html`<a target="_blank" rel="noopener" href="${whatsapp(reminder(req.org, v), v.phone)}">Relancer</a>` : ''}${v.debt > 0 && may(req.user, `/app/vendeurs/${v.id}/encaisser`, true) ? html` <a href="/app/vendeurs/${v.id}#encaisser">Encaisser</a>` : ''}</td></tr>`)}
      </tbody></table></div></section>` : html`<p>Aucun vendeur ne correspond.</p>`}<p class="muted">Une vente compte à la première connexion du ticket. Le vendeur ne peut donc ni l’oublier ni la cacher.</p>`, add)
  })

  app.get('/app/vendeurs/nouveau', async (req, reply) => page(req, reply, 'Ajouter un vendeur', form()))
  app.post('/app/vendeurs/nouveau', async (req, reply) => {
    const v = read(req)
    const row = (await one(pool, 'insert into vendors (org_id, name, phone, commission_pct) values ($1, $2, $3, $4) returning id', req.org.id, ...v))!
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v[0]} » ajouté, commission ${v[2]} %.`)
    return reply.redirect(`/app/vendeurs/${row.id}`)
  })

  app.get('/app/vendeurs/:id', async (req, reply) => {
    const v = await getVendor(req)
    const org = req.org
    const u = org as any
    const [pays, sales] = await Promise.all([
      many(pool, 'select * from vendor_payments where vendor_id = $1 order by id desc limit 50', v.id),
      many(pool, `select s.sold_at, s.amount, s.commission, p.name plan, t.code, r.name router, r.timezone from sales s join plans p on p.id = s.plan_id join tickets t on t.id = s.ticket_id join routers r on r.id = s.router_id
        where s.vendor_id = $1 order by s.sold_at desc limit 20`, v.id),
    ])
    return page(req, reply, v.name, html`
      <section class="today"><div class="hero"><span>${v.debt < 0 ? 'Avance du vendeur' : 'Doit'}</span><strong>${money(Math.abs(v.debt), u)}</strong>
        <p>${plural(v.sold_n, 'ticket vendu', 'tickets vendus')} : ${money(v.sold, u)}, moins ${money(v.commission, u)} de commission et ${money(v.paid, u)} versés</p></div>
        <dl><div><dt>Tickets en main</dt><dd><a href="/app/tickets?vendeur=${v.id}&etat=new">${v.stock_n}</a></dd></div><div><dt>Leur valeur</dt><dd>${money(v.stock, u)}</dd></div><div><dt>Commission</dt><dd>${v.commission_pct.toLocaleString('fr-FR')} %</dd></div></dl></section>
      <div class="two"><form method="post" action="/app/vendeurs/${v.id}/encaisser" class="form card" id="encaisser"><h2>Encaisser</h2>
        ${field(`Montant reçu (${org.currency})`, html`<input name="amount" inputmode="decimal" required value="${v.debt > 0 ? v.debt / 10 ** org.decimals : ''}">`)}
        ${field('Note', html`<input name="note" maxlength="120" placeholder="Espèces">`)}
        <button class="btn">Enregistrer le versement</button></form>
        <section class="card"><h2>Actions</h2><div class="btns">
        ${v.phone && v.debt > 0 ? html`<a class="btn quiet" target="_blank" rel="noopener" href="${whatsapp(reminder(org, v), v.phone)}">Rappeler sur WhatsApp</a>` : ''}
        <a class="btn quiet" href="/app/tickets/nouveau?vendeur=${v.id}">Confier un nouveau lot</a><a class="btn quiet" href="/app/vendeurs/${v.id}/modifier">Modifier</a>
        ${v.archived_at ? '' : html`<form method="post" action="/app/vendeurs/${v.id}/retirer" data-confirm="Retirer ${v.name} ? Son historique est conservé."><button class="btn danger">Retirer</button></form>`}</div></section></div>
      ${v.archived_at ? '' : html`<section class="card"><h2>Accès depuis son téléphone ${v.suspended ? badge('bad', 'Suspendu') : v.pass_hash ? badge('ok', 'Actif') : badge('off', 'Pas encore donné')}</h2>
        <p>Le vendeur vend ses tickets depuis son téléphone, les envoie par WhatsApp et suit ce qu’il vous doit. Il ne voit rien d’autre de votre activité.</p>
        ${v.phone ? html`<div class="btns"><form method="post" action="/app/vendeurs/${v.id}/acces"><button class="btn">${v.pass_hash ? 'Nouveau lien d’accès' : 'Donner un accès'}</button></form>
          <form method="post" action="/app/vendeurs/${v.id}/suspendre"><input type="hidden" name="on" value="${v.suspended ? 0 : 1}"><button class="btn quiet">${v.suspended ? 'Rétablir ce vendeur' : 'Suspendre ce vendeur'}</button></form></div>` : html`<p class="note wait">Ajoutez d’abord son <a href="/app/vendeurs/${v.id}/modifier">numéro de téléphone</a> : il lui sert d’identifiant.</p>`}
        <details><summary>Le laisser créer des tickets</summary><form method="post" action="/app/vendeurs/${v.id}/droits" class="form">
          <label class="check"><input type="checkbox" name="can" value="1" ${v.can_create ? raw('checked') : ''}><span>Il peut créer un ticket au moment de la vente</span></label>
          ${field('Tickets par jour', html`<input name="daily" type="number" min="1" max="1000" value="${v.daily_limit ?? ''}">`, 'Vide : sans limite.')}
          ${field(`Plafond (${org.currency})`, html`<input name="credit" inputmode="decimal" value="${v.credit_limit ? v.credit_limit / 10 ** org.decimals : ''}">`, 'Sa dette plus la valeur des tickets qu’il a en main. Au-delà, il doit d’abord vous verser. Vide : sans plafond.')}
          <button class="btn">Enregistrer</button></form></details></section>`}
      <section class="card"><h2>Versements</h2>${pays.length ? html`<ul class="rows">${pays.map((p) => html`<li class="${p.cancelled_at ? 'void' : ''}"><div><b>${money(p.amount, u)}</b><small>${when(p.created_at, org.timezone)}${p.note ? ` · ${p.note}` : ''}${p.cancelled_at ? ' · annulé' : ''}</small></div>
        ${p.cancelled_at ? '' : html`<div class="btns"><a class="btn quiet" href="/app/vendeurs/${v.id}/recus/${p.id}">Reçu</a><form method="post" action="/app/vendeurs/${v.id}/versements/${p.id}/annuler" data-confirm="Annuler ce versement de ${money(p.amount, u)} ? La dette du vendeur augmente d’autant."><button class="linkish bad">Annuler</button></form></div>`}</li>`)}</ul>` : html`<p class="muted">Aucun versement.</p>`}</section>
      <section class="card"><h2>Dernières ventes</h2>${sales.length ? html`<ul class="rows">${sales.map((s) => html`<li><div><b class="code">${s.code}</b><small>${s.plan} · ${s.router} · ${when(s.sold_at, s.timezone)}</small></div><span>${money(s.amount, u)}</span></li>`)}</ul>` : html`<p class="muted">Aucun ticket utilisé pour le moment.</p>`}</section>`)
  })

  app.get('/app/vendeurs/:id/modifier', async (req, reply) => { const v = await getVendor(req); return page(req, reply, `Modifier ${v.name}`, form(v)) })
  app.post('/app/vendeurs/:id/modifier', async (req, reply) => {
    const v = await getVendor(req)
    const next = read(req)
    await run(pool, 'update vendors set name = $2, phone = $3, commission_pct = $4 where id = $1', v.id, ...next)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » modifié${next[2] !== v.commission_pct ? ` : commission de ${v.commission_pct} % à ${next[2]} %` : ''}.`)
    flash(reply, 'Vendeur modifié.')
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })
  app.post('/app/vendeurs/:id/acces', async (req, reply) => {
    const v = await getVendor(req)
    if (!v.phone) throw new UserError('Ajoutez d’abord le numéro de téléphone du vendeur.')
    const t = token()
    await run(pool, `insert into vendor_invites (token_hash, vendor_id, expires_at) values ($1, $2, now() + interval '7 days')`, sha256(t), v.id)
    await log(pool, req.org.id, req.user.email, `Lien d’accès créé pour le vendeur « ${v.name} ».`)
    const link = `${config.webUrl}/vendeur/acces/${t}`
    if (fromApp(req)) return { link, message: `Bonjour ${v.name}, voici votre accès pour vendre les tickets Wi-Fi de ${req.org.name} : ${link}` }
    return page(req, reply, `Accès de ${v.name}`, html`<section class="card"><p>Envoyez ce lien à ${v.name}. Il sert une fois et expire dans 7 jours. Le vendeur y choisit son mot de passe.</p>
      <pre class="cmd"><code>${link}</code></pre><div class="btns"><a class="btn" target="_blank" rel="noopener" href="${whatsapp(`Bonjour ${v.name}, voici votre accès pour vendre les tickets Wi-Fi de ${req.org.name} : ${link}`, v.phone)}">Envoyer par WhatsApp</a>
      <button class="btn quiet" type="button" data-copy=".cmd code">Copier le lien</button></div></section>
      <p class="muted">Ensuite, il se connecte sur ${config.webUrl}/vendeur avec son numéro +${v.phone}.</p><p><a href="/app/vendeurs/${v.id}">Revenir à la fiche</a></p>`)
  })
  app.post('/app/vendeurs/:id/suspendre', async (req, reply) => {
    const v = await getVendor(req)
    const on = body(req).on === '1'
    await run(pool, 'update vendors set suspended = $2 where id = $1', v.id, on)
    if (on) await run(pool, 'delete from vendor_sessions where vendor_id = $1', v.id)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » ${on ? 'suspendu' : 'rétabli'}.`)
    flash(reply, on ? `${v.name} ne peut plus vendre depuis son téléphone. Ses tickets déjà imprimés marchent encore : suspendez aussi ses lots si besoin.` : `${v.name} peut de nouveau vendre.`)
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })
  app.post('/app/vendeurs/:id/droits', async (req, reply) => {
    const v = await getVendor(req)
    const b = body(req)
    const can = b.can === '1'
    const daily = String(b.daily ?? '').trim() ? integer(b, 'daily', 'Tickets par jour', 1, 1000) : null
    const credit = String(b.credit ?? '').trim() ? amount(b, 'credit', 'Plafond', req.org.decimals) || null : null
    await run(pool, 'update vendors set can_create = $2, daily_limit = $3, credit_limit = $4 where id = $1', v.id, can, daily, credit)
    await log(pool, req.org.id, req.user.email, `Création de tickets par « ${v.name} » : ${can ? `permise${daily ? `, ${daily} par jour` : ''}${credit ? `, plafond ${money(credit, req.org as any)}` : ''}` : 'interdite'}.`)
    flash(reply, 'Droits enregistrés.')
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })
  app.post('/app/vendeurs/:id/retirer', async (req, reply) => {
    const v = await getVendor(req)
    if (v.stock_n) throw new UserError(`${v.name} a encore ${plural(v.stock_n, 'ticket')} en main. Reprenez-les ou supprimez-les d’abord.`)
    await run(pool, 'update vendors set archived_at = now(), pass_hash = null where id = $1', v.id)
    await run(pool, 'delete from vendor_sessions where vendor_id = $1', v.id)
    await log(pool, req.org.id, req.user.email, `Vendeur « ${v.name} » retiré.`)
    flash(reply, `${v.name} est retiré.`)
    return reply.redirect('/app/vendeurs')
  })

  app.post('/app/vendeurs/:id/encaisser', async (req, reply) => {
    const v = await getVendor(req)
    const b = body(req)
    const sum = amount(b, 'amount', 'Montant reçu', req.org.decimals)
    if (!sum) throw new UserError('Le montant doit être supérieur à zéro.')
    const p = await tx(async (db) => {
      const row = (await one(db, 'insert into vendor_payments (org_id, vendor_id, amount, note) values ($1, $2, $3, $4) returning id', req.org.id, v.id, sum, text(b, 'note', 'Note', 120, false)))!
      await log(db, req.org.id, req.user.email, `Versement de ${money(sum, req.org as any)} reçu de ${v.name}.`)
      return row
    })
    return reply.redirect(`/app/vendeurs/${v.id}/recus/${p.id}`)
  })
  app.post('/app/vendeurs/:id/versements/:pay/annuler', async (req, reply) => {
    const v = await getVendor(req)
    const p = found(await one(pool, 'update vendor_payments set cancelled_at = now() where id = $1 and vendor_id = $2 and cancelled_at is null returning amount', id((req.params as any).pay), v.id))
    await log(pool, req.org.id, req.user.email, `Versement de ${money(p.amount, req.org as any)} de ${v.name} annulé.`)
    flash(reply, 'Versement annulé.')
    return reply.redirect(`/app/vendeurs/${v.id}`)
  })

  app.get('/app/vendeurs/:id/recus/:pay', async (req, reply) => {
    const v = await getVendor(req)
    const p = found(await one(pool, 'select * from vendor_payments where id = $1 and vendor_id = $2', id((req.params as any).pay), v.id))
    const u = req.org as any
    // Solde juste après ce versement, pas le solde d'aujourd'hui.
    const after = (await one(pool, `select (coalesce((select sum(amount - commission) from sales where vendor_id = $1 and sold_at <= p.created_at), 0)
      - coalesce((select sum(amount) from vendor_payments where vendor_id = $1 and cancelled_at is null and created_at <= p.created_at), 0))::bigint debt from vendor_payments p where p.id = $2`, v.id, p.id))!.debt
    return reply.type('text/html').send(shell(`Reçu ${p.id}`, html`<div class="toolbar"><a href="/app/vendeurs/${v.id}">Retour à ${v.name}</a><button class="btn" data-print>Imprimer ou enregistrer en PDF</button></div>
      <article class="receipt"><p class="brand">${req.org.name}</p><h1>Reçu n° ${p.id}</h1>${p.cancelled_at ? html`<p class="note bad">Versement annulé</p>` : ''}
      <dl class="facts"><div><dt>Reçu de</dt><dd>${v.name}</dd></div><div><dt>Le</dt><dd>${day(p.created_at, req.org.timezone)}</dd></div><div><dt>Montant</dt><dd><strong>${money(p.amount, u)}</strong></dd></div>
      <div><dt>${after < 0 ? 'Avance' : 'Reste à payer'}</dt><dd>${money(Math.abs(after), u)}</dd></div>${p.note ? html`<div><dt>Note</dt><dd>${p.note}</dd></div>` : ''}</dl><p class="muted">Édité avec ${config.appName}</p></article>`, 'print'))
  })
}
