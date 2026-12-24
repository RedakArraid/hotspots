import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log, notify, notifyTeam } from '../audit.ts'
import { requireOrg, requireTeam } from '../auth.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, money, plural, roughly, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, found, id, integer, query, text } from '../input.ts'
import { badge, empty, field, flash, options, page } from '../layout.ts'
import { ORDER } from './services.ts'

const STATUS: Record<string, ReturnType<typeof badge>> = { open: badge('wait', 'En attente de l’équipe'), in_progress: badge('wait', 'En cours'), to_confirm: badge('ok', 'À confirmer'), answered: badge('ok', 'Réponse reçue'), closed: badge('off', 'Terminée') }

/** Suites possibles après une réponse de l'équipe. */
const NEXT: [string, string][] = [['answered', 'J’attends sa réponse'], ['in_progress', 'L’équipe y travaille'], ['to_confirm', 'C’est fait, au gérant de confirmer'], ['closed', 'Terminée']]

const STATES: [string, string][] = [['', 'Tous les états'], ['open', 'En attente de l’équipe'], ['in_progress', 'En cours'], ['to_confirm', 'À confirmer'], ['answered', 'Réponse reçue'], ['closed', 'Terminées']]
/** Recherche dans le sujet et les messages, et état choisi. */
function filter(q: Record<string, string | undefined>) {
  const search = (q.q ?? '').trim().slice(0, 80)
  return { search, like: `%${search.replace(/[%_\\]/g, '\\$&')}%`, state: STATES.some(([k]) => k === q.etat) ? q.etat! : '' }
}
const filterForm = (f: ReturnType<typeof filter>, placeholder: string, extra: unknown = '') => html`<form class="filters" method="get">${extra}<input name="q" type="search" value="${f.search}" placeholder="${placeholder}" aria-label="Chercher une demande"><select name="etat" aria-label="État">${options(STATES, f.state)}</select><button class="btn quiet">Chercher</button></form>`

const thread = (messages: Row[], tz: string) => html`<section class="talk">${messages.map((m) => html`<article class="${m.from_team ? 'team' : ''}"><small>${m.from_team ? `Équipe, ${m.author}` : m.author} · ${when(m.at, tz)}</small><p>${m.body}</p></article>`)}</section>`
const messagesOf = (requestId: number) => many(pool, 'select * from support_messages where request_id = $1 order by id', requestId)

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)
  const get = async (req: FastifyRequest) => found(await one(pool, `select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to where s.id = $1 and s.org_id = $2`, id((req.params as any).id), req.org.id))

  app.get('/app/aide', async (req, reply) => {
    const kind = query(req).type === 'service' ? 'service' : 'support'
    const f = filter(query(req))
    const [list, counts] = await Promise.all([
      many(pool, `select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to where s.org_id = $1 and s.kind = $2 and ($3 = '' or s.subject ilike $4 or exists (select 1 from support_messages m where m.request_id = s.id and m.body ilike $4)) and ($5 = '' or s.status = $5)
        order by s.status = 'closed', s.status <> 'to_confirm', s.updated_at desc limit 50`, req.org.id, kind, f.search, f.like, f.state),
      one(pool, `select count(*) filter (where kind = 'support') support, count(*) filter (where kind = 'service') service from support_requests where org_id = $1`, req.org.id),
    ])
    const allowed = req.org.support_until > new Date()
    return page(req, reply, 'Assistance', html`<p>Cherchez d’abord dans les <a href="/app/guides">guides</a> : première installation, MikhMon, ticket qui ne marche pas, coupures.</p>
      ${counts!.service ? html`<div class="pills"><a class="pill" href="/app/aide" ${kind === 'support' ? raw('aria-current="true"') : ''}>Questions <span class="cnt">${counts!.support}</span></a><a class="pill" href="/app/aide?type=service" ${kind === 'service' ? raw('aria-current="true"') : ''}>Services <span class="cnt">${counts!.service}</span></a></div>` : ''}
      ${(kind === 'service' ? counts!.service : counts!.support) ? filterForm(f, 'Mot du sujet ou d’un message', kind === 'service' ? html`<input type="hidden" name="type" value="service">` : '') : ''}
      ${!list.length && (f.search || f.state) ? html`<p>Aucune demande ne correspond.</p>` : ''}
      ${list.length ? html`<section class="card"><h2>Vos demandes</h2><ul class="rows">${list.map((s) => html`<li><div><a href="/app/aide/${s.id}"><b>${s.subject}</b></a><small>${s.agent ? `Suivie par ${s.agent}` : 'Pas encore attribuée'} · ${when(s.updated_at, req.org.timezone)}</small></div>${STATUS[s.status]}</li>`)}</ul></section>` : ''}
      <form method="post" class="form card"><h2>Écrire à l’équipe</h2>${field('Sujet', html`<input name="subject" required maxlength="100">`)}${field('Message', html`<textarea name="body" rows="6" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer</button></form>
      ${req.user.role === 'owner' ? html`<section class="card"><h2>Laisser l’équipe ouvrir votre compte ${allowed ? badge('ok', `Jusqu’au ${when(req.org.support_until, req.org.timezone)}`) : badge('off', 'Fermé')}</h2><p>Utile pour un dépannage. L’équipe voit et modifie vos tickets et vos routeurs, mais ni votre clé de paiement, ni vos accès. Tout est noté dans votre journal.</p>
        <form method="post" action="/app/aide/acces"><input type="hidden" name="on" value="${allowed ? 0 : 1}"><button class="btn quiet">${allowed ? 'Retirer l’autorisation' : 'Autoriser pendant 24 heures'}</button></form></section>` : ''}
      ${config.supportContact ? html`<p>Urgence : ${config.supportContact}</p>` : ''}`)
  })
  app.post('/app/aide/acces', async (req, reply) => {
    const on = body(req).on === '1'
    await run(pool, `update orgs set support_until = case when $2 then now() + interval '24 hours' end where id = $1`, req.org.id, on)
    await log(pool, req.org.id, req.user.email, on ? 'Équipe autorisée à ouvrir ce compte pendant 24 heures.' : 'Autorisation de l’équipe retirée.')
    flash(reply, on ? 'L’équipe peut ouvrir votre compte pendant 24 heures.' : 'L’équipe n’a plus accès à votre compte.')
    return reply.redirect('/app/aide')
  })
  app.post('/app/aide', async (req, reply) => {
    const b = body(req)
    const s = await tx(async (db) => {
      const row = (await one(db, 'insert into support_requests (org_id, subject) values ($1, $2) returning id', req.org.id, text(b, 'subject', 'Sujet', 100)))!
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', row.id, req.user.name, text(b, 'body', 'Message', 4000))
      await notifyTeam(db, 'Demande d’aide', `🆘 ${req.org.name} demande de l’aide : « ${text(b, 'subject', 'Sujet', 100)} ». ${config.webUrl}/equipe/aide/${row.id}`)
      return row
    })
    return reply.redirect(`/app/aide/${s.id}`)
  })
  app.get('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    return page(req, reply, s.subject, html`<p>${STATUS[s.status]} ${s.agent ? `Suivie par ${s.agent}.` : 'Personne ne l’a encore prise en charge.'}</p>${thread(await messagesOf(s.id), req.org.timezone)}
      <form method="post" class="form card">${field('Répondre', html`<textarea name="body" rows="4" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer</button></form>
      ${s.status !== 'closed' ? html`<form method="post" action="/app/aide/${s.id}/terminer"><button class="btn quiet">${s.status === 'to_confirm' ? 'C’est bon, je confirme' : 'Mon problème est réglé'}</button></form>` : ''}`)
  })
  app.post('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    await run(pool, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', s.id, req.user.name, text(body(req), 'body', 'Message', 4000))
    await run(pool, `update support_requests set status = 'open', updated_at = now() where id = $1`, s.id)
    await notifyTeam(pool, 'Réponse d’un gérant', `💬 ${req.org.name} a écrit dans « ${s.subject} ». ${config.webUrl}/equipe/aide/${s.id}`)
    return reply.redirect(`/app/aide/${s.id}`)
  })
  app.post('/app/aide/:id/terminer', async (req, reply) => {
    const s = await get(req)
    await run(pool, `update support_requests set status = 'closed', updated_at = now() where id = $1`, s.id)
    return reply.redirect('/app/aide')
  })
}

/** Espace de l'équipe qui exploite la plateforme. */
export async function team(app: FastifyInstance) {
  app.addHook('preHandler', requireTeam)
  const getOrg = async (req: FastifyRequest) => found(await one(pool, 'select * from orgs where id = $1', id((req.params as any).id)))
  const getRequest = async (req: FastifyRequest) => found(await one(pool, 'select s.*, o.name org, o.timezone from support_requests s join orgs o on o.id = s.org_id where s.id = $1', id((req.params as any).id)))

  app.get('/equipe/comptes/:id', async (req, reply) => {
    const o = await getOrg(req)
    const [users, routers, bills] = await Promise.all([many(pool, 'select * from users where org_id = $1 order by id', o.id), many(pool, 'select * from routers where org_id = $1 and deleted_at is null order by name', o.id),
      many(pool, `select * from bills where org_id = $1 and status in ('paid', 'review') order by created_at desc limit 24`, o.id)])
    return page(req, reply, o.name, html`<p>${countries[o.country]?.name} · inscription le ${day(o.created_at, 'UTC')}${o.phone ? html` · <a href="tel:+${o.phone}">+${o.phone}</a>` : ''}</p>
      ${o.support_until > new Date() ? html`<section class="card"><h2>Dépannage</h2><p>Autorisé par le gérant jusqu’au ${when(o.support_until, o.timezone)}.</p><form method="post" action="/equipe/comptes/${o.id}/ouvrir"><button class="btn">Ouvrir ce compte</button></form></section>` : html`<p class="muted">Pour ouvrir ce compte, demandez au gérant de vous y autoriser depuis sa page Aide.</p>`}
      <form method="post" class="form card"><h2>Abonnement</h2>${field('Payé jusqu’au', html`<input type="date" name="until" value="${o.paid_until ?? ''}">`, 'Vide : sans limite. Après cette date, les tickets existants marchent mais le gérant ne peut plus en créer.')}
        ${field('Routeurs autorisés', html`<input type="number" name="max" min="1" max="1000" value="${o.max_routers}">`)}<label class="check"><input type="checkbox" name="suspended" value="1" ${o.suspended ? raw('checked') : ''}><span>Suspendre ce compte</span></label><button class="btn">Enregistrer</button></form>
      ${bills.length ? html`<section class="card"><h2>Paiements en ligne</h2><ul class="rows">${bills.map((b) => html`<li><div><b>${money(b.amount, o as any)}</b><small>${day(b.paid_at ?? b.created_at, 'UTC')} · ${plural(b.routers, 'routeur')}, ${b.months} mois · ${b.id.slice(0, 8)}</small></div>${b.status === 'review' ? badge('bad', 'À vérifier') : b.live ? badge('ok', 'Payé') : badge('off', 'Essai')}</li>`)}</ul></section>` : ''}
      <section class="card"><h2>Utilisateurs</h2><ul class="rows">${users.map((u) => html`<li><div><b>${u.name}</b><small>${u.email}${u.totp_enabled ? ' · double vérification' : ''}</small></div><form method="post" action="/equipe/utilisateurs/${u.id}/lien"><button class="btn quiet">Lien de nouveau mot de passe</button></form></li>`)}</ul></section>
      <section class="card"><h2>${plural(routers.length, 'routeur')}</h2><ul class="rows">${routers.map((r) => html`<li><div><b>${r.name}</b><small>${[r.board, r.version].filter(Boolean).join(' · ')}</small></div><small>${r.last_seen ? `Vu il y a ${roughly((Date.now() - r.last_seen) / 1000)}` : 'Jamais relié'}</small></li>`)}</ul></section>`)
  })
  app.post('/equipe/comptes/:id/ouvrir', async (req, reply) => {
    const o = await getOrg(req)
    if (!(o.support_until > new Date())) throw new UserError('Le gérant n’a pas donné son accord, ou il a expiré.', 403)
    await run(pool, 'update sessions set org_id = $2 where token_hash = $1', sha256(req.cookies.wz_session!), o.id)
    await log(pool, o.id, `Équipe, ${req.user.email}`, 'Compte ouvert par l’équipe pour un dépannage.')
    return reply.redirect('/app')
  })
  app.post('/equipe/comptes/:id', async (req, reply) => {
    const o = await getOrg(req)
    const b = body(req)
    const until = String(b.until ?? '')
    if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new UserError('Date non valable.')
    await run(pool, 'update orgs set paid_until = $2, max_routers = $3, suspended = $4 where id = $1', o.id, until || null, integer(b, 'max', 'Routeurs autorisés', 1, 1000), b.suspended === '1')
    await log(pool, o.id, 'Équipe', `Abonnement : ${until ? `jusqu’au ${day(until, 'UTC')}` : 'sans limite'}, ${b.max} routeurs au plus${b.suspended === '1' ? ', compte suspendu' : ''}.`)
    flash(reply, 'Compte modifié.')
    return reply.redirect(`/equipe/comptes/${o.id}`)
  })
  app.post('/equipe/utilisateurs/:id/lien', async (req, reply) => {
    const u = found(await one(pool, 'select * from users where id = $1 and not is_super', id((req.params as any).id)))
    const t = token()
    await run(pool, `insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + interval '24 hours')`, sha256(t), u.id)
    await log(pool, u.org_id, 'Équipe', `Lien de nouveau mot de passe créé pour ${u.email}.`)
    return page(req, reply, 'Lien de nouveau mot de passe', html`<section class="card"><p>Envoyez ce lien à ${u.name}, après avoir vérifié que la demande vient bien de cette personne. Il sert une fois et expire dans 24 heures.</p><pre class="cmd"><code>${config.webUrl}/mot-de-passe/${t}</code></pre><button class="btn quiet" type="button" data-copy=".cmd code">Copier le lien</button></section>`)
  })

  app.get('/equipe/aide', async (req, reply) => {
    const f = filter(query(req))
    const list = await many(pool, `select s.*, o.name org, u.name agent from support_requests s join orgs o on o.id = s.org_id left join users u on u.id = s.assigned_to
      where ($1 = '' or s.subject ilike $2 or o.name ilike $2 or exists (select 1 from support_messages m where m.request_id = s.id and m.body ilike $2)) and ($3 = '' or s.status = $3)
      order by s.status <> 'open', case when s.status = 'open' then s.updated_at end, s.updated_at desc limit 200`, f.search, f.like, f.state)
    return page(req, reply, 'Demandes', html`${list.length || f.search || f.state ? filterForm(f, 'Activité, sujet ou message') : ''}${list.length ? html`<section class="card"><ul class="rows">${list.map((s) => html`<li><div><a href="/equipe/aide/${s.id}"><b>${s.subject}</b></a><small>${s.org} · ${s.kind === 'service' ? 'Service · ' : ''}${s.agent ?? 'Pas attribuée'} · ${s.status === 'open' ? `attend depuis ${roughly((Date.now() - s.updated_at) / 1000)}` : when(s.updated_at, 'UTC')}</small></div>${STATUS[s.status]}</li>`)}</ul></section>` : f.search || f.state ? html`<p>Aucune demande ne correspond.</p>` : empty('Aucune demande', 'Les messages des gérants arriveront ici.')}`)
  })
  app.get('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    const order = await one(pool, 'select * from service_orders where request_id = $1', s.id)
    return page(req, reply, s.subject, html`<p>${s.org} ${STATUS[s.status]}</p>${thread(await messagesOf(s.id), s.timezone)}<form method="post" class="form card">${field('Répondre', html`<textarea name="body" rows="5" required maxlength="4000"></textarea>`)}
      ${field('Où en est la demande', html`<select name="status">${options(NEXT, 'answered')}</select>`)}
      ${order ? field('Prestation', html`<select name="order">${options(Object.entries(ORDER).map(([k, v]) => [k, v[0]]), order.status)}</select>`, 'Ce que le gérant voit dans sa page Services.') : ''}<button class="btn">Envoyer la réponse</button></form>`)
  })
  app.post('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    const b = body(req)
    const status = NEXT.some(([k]) => k === b.status) ? b.status : 'answered'
    await tx(async (db) => {
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, true, $2, $3)', s.id, req.user.name, text(b, 'body', 'Réponse', 4000))
      await run(db, `update support_requests set status = $3, assigned_to = $2, updated_at = now() where id = $1`, s.id, req.user.id, status)
      if (Object.hasOwn(ORDER, String(b.order))) await run(db, 'update service_orders set status = $2 where request_id = $1', s.id, b.order)
      await notify(db, s.org_id, `💬 L’équipe a répondu à « ${s.subject} ». ${config.webUrl}/app/aide/${s.id}`, 'Réponse à votre demande')
    })
    flash(reply, 'Réponse envoyée.')
    return reply.redirect('/equipe/aide')
  })
}
