import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { phoneFor } from '../countries.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { duration, FOREVER, money, plural, roughly, when } from '../format.ts'
import { html } from '../html.ts'
import { body, found, id, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page } from '../layout.ts'
import { customerMessage, whatsapp } from '../share.ts'
import { createCustomerTicket, recharge } from '../tickets.ts'

const LIST = `select c.*, t.code, t.password, t.status, t.expires_at, t.duration_s, t.everywhere, t.plan_id, p.name plan, r.name router, r.timezone, r.login_host
  from customers c join tickets t on t.id = c.ticket_id join plans p on p.id = t.plan_id join routers r on r.id = t.router_id where c.org_id = $1 and c.archived_at is null`

const left = (c: Row) => (c.expires_at ? (c.expires_at.getTime() - Date.now()) / 1000 : 0)
const state = (c: Row) => c.status === 'new' ? badge('off', 'Pas encore connecté') : c.duration_s >= FOREVER && c.status === 'active' ? badge('ok', 'Sans limite')
  : left(c) > 0 && c.status === 'active' ? badge(left(c) < 3 * 86400 ? 'wait' : 'ok', `Reste ${roughly(left(c))}`) : badge('bad', `Terminé depuis ${roughly(Math.max(0, -left(c)))}`)

/** Clients réguliers : un identifiant qui ne change pas, et des recharges. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)
  const get = async (req: FastifyRequest) => found(await one(pool, `${LIST} and c.id = $2`, req.org.id, id((req.params as any).id)))
  const plansOf = (org: Row) => many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', org.id)
  const planOptions = (plans: Row[], org: Row, chosen?: unknown) => options(plans.map((p) => [p.id, `${p.name}, ${money(p.price, org as any)}, ${duration(p.duration_s)}`]), chosen)
  const phoneOf = (req: FastifyRequest) => {
    const typed = text(body(req), 'phone', 'Téléphone', 30, false)
    const phone = typed ? phoneFor(req.org.country, typed) : ''
    if (phone === null) throw new UserError('Ce numéro de téléphone n’est pas valable. Ajoutez l’indicatif du pays.')
    return phone
  }

  app.get('/app/clients', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 40)
    const all = await many(pool, `${LIST} order by t.expires_at nulls last, c.name limit 2000`, req.org.id)
    const add = html`<a class="btn" href="/app/clients/nouveau">Ajouter un client</a>`
    if (!all.length) return page(req, reply, 'Clients réguliers', empty('Aucun client régulier', 'Donnez un identifiant permanent à vos habitués : vous le rechargez chaque semaine ou chaque mois, sans changer de code.', add))
    const due = all.filter((c) => c.status !== 'new' && c.duration_s < FOREVER && left(c) < 3 * 86400 && left(c) > -30 * 86400)
    const list = all.filter((c) => !search || [c.name, c.phone, c.code].some((x) => x.toLowerCase().includes(search)))
    const line = (c: Row, remind: boolean) => html`<li><div><a href="/app/clients/${c.id}"><b>${c.name}</b></a><small>${[c.code, c.plan, c.phone && `+${c.phone}`].filter(Boolean).join(' · ')}</small></div><div class="btns">${state(c)}
      ${remind ? html`<a class="btn quiet" target="_blank" rel="noopener" href="${whatsapp(`Bonjour ${c.name}, votre accès Wi-Fi « ${req.org.name} » ${left(c) > 0 ? `se termine le ${when(c.expires_at, c.timezone)}` : 'est terminé'}. Voulez-vous le recharger ? Votre identifiant reste ${c.code}.`, c.phone)}">Relancer</a>` : ''}</div></li>`
    return page(req, reply, 'Clients réguliers', html`${guideLink('clients')}
      ${due.length && !search ? html`<section class="card"><h2>À relancer <span class="muted">fin dans moins de 3 jours, ou passée depuis moins de 30</span></h2><ul class="rows">${due.slice(0, 50).map((c) => line(c, true))}</ul></section>` : ''}
      <form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Nom, téléphone ou identifiant" aria-label="Chercher un client"><button class="btn quiet">Chercher</button></form>
      <section class="card"><h2>${plural(list.length, 'client')}</h2><ul class="rows">${list.map((c) => line(c, false))}</ul></section>`, add)
  })

  app.get('/app/clients/nouveau', async (req, reply) => {
    const [plans, routers] = await Promise.all([plansOf(req.org), many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null order by name', req.org.id)])
    if (!plans.length || !routers.length) return page(req, reply, 'Ajouter un client', empty('Il manque un forfait ou un routeur', 'Créez-les d’abord, puis revenez ici.', html`<a class="btn" href="/app">Revenir à l’accueil</a>`))
    return page(req, reply, 'Ajouter un client', html`<form method="post" class="form card">
      ${field('Nom', html`<input name="name" required maxlength="80">`)}${field('Téléphone', html`<input name="phone" type="tel">`, 'Facultatif : pour le relancer par WhatsApp.')}
      ${field('Premier forfait', html`<select name="plan">${planOptions(plans, req.org)}</select>`, 'Compté dans vos ventes à sa première connexion.')}
      ${field('Routeur', html`<select name="router">${options([...routers.map((r) => [r.id, r.name] as [number, string]), ...(routers.length > 1 ? [['tous', 'Tous mes routeurs'] as [string, string]] : [])])}</select>`)}
      ${field('Identifiant', html`<input name="code" class="code" maxlength="32" pattern="[A-Za-z0-9._\\-]{4,32}" autocapitalize="none">`, 'Facultatif, 4 à 32 lettres sans accent, chiffres, points ou tirets. Vide : choisi pour vous.')}
      ${field('Mot de passe', html`<input name="password" class="code" maxlength="32" autocapitalize="none" autocomplete="off">`, 'Conseillé si l’identifiant se devine, comme un prénom.')}
      <button class="btn">Ajouter</button></form>`)
  })
  app.post('/app/clients/nouveau', async (req, reply) => {
    mustBeActive(req.org)
    const b = body(req)
    const code = text(b, 'code', 'Identifiant', 32, false).toLowerCase()
    const password = text(b, 'password', 'Mot de passe', 32, false)
    if (code && !/^[a-z0-9._-]{4,32}$/.test(code)) throw new UserError('L’identifiant compte 4 à 32 lettres sans accent, chiffres, points ou tirets.')
    if (password && !/^[\w.@+-]{4,32}$/.test(password)) throw new UserError('Le mot de passe compte 4 à 32 lettres sans accent, chiffres ou . @ + - _')
    const name = text(b, 'name', 'Nom', 80), phone = phoneOf(req)
    const c = await tx(async (db) => {
      const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id))
      const router = found(b.router === 'tous' ? await one(db, 'select * from routers where org_id = $1 and deleted_at is null order by id limit 1', req.org.id)
        : await one(db, 'select * from routers where id = $1 and org_id = $2 and deleted_at is null', id(b.router), req.org.id))
      const t = await createCustomerTicket(db, plan, router.id, code, password, b.router === 'tous')
      await log(db, req.org.id, req.user.email, `Client « ${name} » ajouté avec le forfait ${plan.name}.`)
      return (await one(db, 'insert into customers (org_id, ticket_id, name, phone) values ($1, $2, $3, $4) returning id', req.org.id, t.id, name, phone))!
    })
    return reply.redirect(`/app/clients/${c.id}`)
  })

  app.get('/app/clients/:id', async (req, reply) => {
    const c = await get(req)
    const [plans, history] = await Promise.all([plansOf(req.org), many(pool, `select s.sold_at at, s.amount, p.name plan, x.author from sales s join plans p on p.id = s.plan_id left join recharges x on x.id = s.recharge_id where s.ticket_id = $1 order by s.sold_at desc limit 100`, c.ticket_id)])
    return page(req, reply, c.name, html`
      <section class="card"><dl class="facts"><div><dt>État</dt><dd>${state(c)}</dd></div><div><dt>Identifiant</dt><dd class="code">${c.code}</dd></div>${c.password ? html`<div><dt>Mot de passe</dt><dd class="code">${c.password}</dd></div>` : ''}
        <div><dt>Forfait</dt><dd>${c.plan}</dd></div><div><dt>Fin</dt><dd>${c.duration_s >= FOREVER ? 'Sans limite' : when(c.expires_at, c.timezone) || 'À la première connexion'}</dd></div><div><dt>Routeur</dt><dd>${c.everywhere ? 'Tous les routeurs' : c.router}</dd></div></dl></section>
      <form method="post" action="/app/clients/${c.id}/recharger" class="form card"><h2>Recharger</h2>${field('Forfait', html`<select name="plan">${planOptions(plans, req.org, c.plan_id)}</select>`, 'La durée s’ajoute au temps restant. La vente est comptée tout de suite.')}<button class="btn">Recharger</button></form>
      <div class="btns"><a class="btn quiet" target="_blank" rel="noopener" href="${whatsapp(customerMessage(req.org, c, c.login_host), c.phone)}">Envoyer l’identifiant par WhatsApp</a><a class="btn quiet" href="/app/tickets/${c.ticket_id}">Suspendre ou couper</a></div>
      <section class="card"><h2>Paiements</h2>${history.length ? html`<ul class="rows">${history.map((h) => html`<li><div><b>${h.plan}</b><small>${when(h.at, c.timezone)}${h.author ? ` · ${h.author}` : ' · première connexion'}</small></div><span class="n">${money(h.amount, req.org as any)}</span></li>`)}</ul>` : html`<p class="muted">Rien pour le moment.</p>`}</section>
      <form method="post" class="form card"><h2>Fiche</h2>${field('Nom', html`<input name="name" value="${c.name}" required maxlength="80">`)}${field('Téléphone', html`<input name="phone" type="tel" value="${c.phone ? `+${c.phone}` : ''}">`)}${field('Note', html`<textarea name="note" rows="2" maxlength="300">${c.note}</textarea>`)}<button class="btn quiet">Enregistrer</button></form>
      <form method="post" action="/app/clients/${c.id}/retirer" data-confirm="Retirer la fiche de ${c.name} ? Son identifiant marche jusqu’à la fin du temps payé."><button class="btn danger">Retirer cette fiche</button></form>`)
  })
  app.post('/app/clients/:id', async (req, reply) => {
    const c = await get(req)
    const b = body(req)
    await run(pool, 'update customers set name = $2, phone = $3, note = $4 where id = $1', c.id, text(b, 'name', 'Nom', 80), phoneOf(req), text(b, 'note', 'Note', 300, false))
    flash(reply, 'Fiche enregistrée.')
    return reply.redirect(`/app/clients/${c.id}`)
  })
  app.post('/app/clients/:id/recharger', async (req, reply) => {
    mustBeActive(req.org)
    const c = await get(req)
    const plan = found(await one(pool, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(body(req).plan), req.org.id))
    await tx(async (db) => {
      await recharge(db, c, plan, req.user.email)
      await log(db, req.org.id, req.user.email, `Client « ${c.name} » rechargé : ${plan.name}, ${money(plan.price, req.org as any)}.`)
    })
    flash(reply, `${c.name} est rechargé avec ${plan.name}. Le routeur l’applique dans la minute.`)
    return reply.redirect(`/app/clients/${c.id}`)
  })
  app.post('/app/clients/:id/retirer', async (req, reply) => {
    const c = await get(req)
    await run(pool, 'update customers set archived_at = now() where id = $1', c.id)
    await log(pool, req.org.id, req.user.email, `Fiche du client « ${c.name} » retirée.`)
    flash(reply, `La fiche de ${c.name} est retirée.`)
    return reply.redirect('/app/clients')
  })
}
