import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log, notify, notifyTeam } from '../audit.ts'
import { requireOrg, requireTeam } from '../auth.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, plural, roughly, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, found, id, integer, text } from '../input.ts'
import { badge, empty, field, flash, page } from '../layout.ts'

const STATUS: Record<string, ReturnType<typeof badge>> = { open: badge('wait', 'En attente de l’équipe'), answered: badge('ok', 'Réponse reçue'), closed: badge('off', 'Terminée') }

const thread = (messages: Row[], tz: string) => html`<section class="talk">${messages.map((m) => html`<article class="${m.from_team ? 'team' : ''}"><small>${m.from_team ? `Équipe, ${m.author}` : m.author} · ${when(m.at, tz)}</small><p>${m.body}</p></article>`)}</section>`
const messagesOf = (requestId: number) => many(pool, 'select * from support_messages where request_id = $1 order by id', requestId)

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)
  const get = async (req: FastifyRequest) => found(await one(pool, `select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to where s.id = $1 and s.org_id = $2`, id((req.params as any).id), req.org.id))

  app.get('/app/aide', async (req, reply) => {
    const list = await many(pool, 'select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to where s.org_id = $1 order by s.updated_at desc limit 50', req.org.id)
    const allowed = req.org.support_until > new Date()
    return page(req, reply, 'Aide', html`<p>Cherchez d’abord dans les <a href="/app/guides">guides</a> : première installation, MikhMon, ticket qui ne marche pas, coupures.</p>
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
      await notifyTeam(db, 'Demande d’aide', `🆘 ${req.org.name} demande de l’aide : « ${text(b, 'subject', 'Sujet', 100)} ». ${config.publicUrl}/equipe/aide/${row.id}`)
      return row
    })
    return reply.redirect(`/app/aide/${s.id}`)
  })
  app.get('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    return page(req, reply, s.subject, html`<p>${STATUS[s.status]} ${s.agent ? `Suivie par ${s.agent}.` : 'Personne ne l’a encore prise en charge.'}</p>${thread(await messagesOf(s.id), req.org.timezone)}
      <form method="post" class="form card">${field('Répondre', html`<textarea name="body" rows="4" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer</button></form>
      ${s.status !== 'closed' ? html`<form method="post" action="/app/aide/${s.id}/terminer"><button class="btn quiet">Mon problème est réglé</button></form>` : ''}`)
  })
  app.post('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    await run(pool, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', s.id, req.user.name, text(body(req), 'body', 'Message', 4000))
    await run(pool, `update support_requests set status = 'open', updated_at = now() where id = $1`, s.id)
    await notifyTeam(pool, 'Réponse d’un gérant', `💬 ${req.org.name} a écrit dans « ${s.subject} ». ${config.publicUrl}/equipe/aide/${s.id}`)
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

  app.get('/equipe', async (req, reply) => {
    const list = await many(pool, `select o.*, o.paid_until < current_date as unpaid,
        (select count(*) from routers r where r.org_id = o.id and r.deleted_at is null) routers, (select count(*) from routers r where r.org_id = o.id and r.state = 'online' and r.deleted_at is null) online
      from orgs o where not o.demo order by o.id desc limit 500`)
    return page(req, reply, 'Comptes', list.length ? html`<section class="card scroll"><table><thead><tr><th>Activité</th><th>Pays</th><th class="n">Routeurs en ligne</th><th>Abonnement</th><th>Inscrit</th></tr></thead><tbody>
      ${list.map((o) => html`<tr><td><a href="/equipe/comptes/${o.id}"><b>${o.name}</b></a></td><td>${countries[o.country]?.name}</td><td class="n">${o.online} sur ${o.routers}</td><td>${o.suspended ? badge('bad', 'Suspendu') : o.unpaid ? badge('wait', 'Terminé') : badge('ok', o.paid_until ? `Jusqu’au ${day(o.paid_until, 'UTC')}` : 'Sans limite')}</td><td>${day(o.created_at, 'UTC')}</td></tr>`)}</tbody></table></section>`
      : empty('Aucun compte', 'Les gérants inscrits apparaîtront ici.'))
  })
  app.get('/equipe/comptes/:id', async (req, reply) => {
    const o = await getOrg(req)
    const [users, routers] = await Promise.all([many(pool, 'select * from users where org_id = $1 order by id', o.id), many(pool, 'select * from routers where org_id = $1 and deleted_at is null order by name', o.id)])
    return page(req, reply, o.name, html`
      ${o.support_until > new Date() ? html`<section class="card"><h2>Dépannage</h2><p>Autorisé par le gérant jusqu’au ${when(o.support_until, o.timezone)}.</p><form method="post" action="/equipe/comptes/${o.id}/ouvrir"><button class="btn">Ouvrir ce compte</button></form></section>` : html`<p class="muted">Pour ouvrir ce compte, demandez au gérant de vous y autoriser depuis sa page Aide.</p>`}
      <form method="post" class="form card"><h2>Abonnement</h2>${field('Payé jusqu’au', html`<input type="date" name="until" value="${o.paid_until ?? ''}">`, 'Vide : sans limite. Après cette date, les tickets existants marchent mais le gérant ne peut plus en créer.')}
        ${field('Routeurs autorisés', html`<input type="number" name="max" min="1" max="1000" value="${o.max_routers}">`)}<label class="check"><input type="checkbox" name="suspended" value="1" ${o.suspended ? raw('checked') : ''}><span>Suspendre ce compte</span></label><button class="btn">Enregistrer</button></form>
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
    return page(req, reply, 'Lien de nouveau mot de passe', html`<section class="card"><p>Envoyez ce lien à ${u.name}, après avoir vérifié que la demande vient bien de cette personne. Il sert une fois et expire dans 24 heures.</p><pre class="cmd"><code>${config.publicUrl}/mot-de-passe/${t}</code></pre><button class="btn quiet" type="button" data-copy=".cmd code">Copier le lien</button></section>`)
  })

  app.get('/equipe/aide', async (req, reply) => {
    const list = await many(pool, `select s.*, o.name org, u.name agent from support_requests s join orgs o on o.id = s.org_id left join users u on u.id = s.assigned_to order by s.status <> 'open', s.updated_at limit 200`)
    return page(req, reply, 'Demandes', list.length ? html`<section class="card"><ul class="rows">${list.map((s) => html`<li><div><a href="/equipe/aide/${s.id}"><b>${s.subject}</b></a><small>${s.org} · ${s.agent ?? 'Pas attribuée'} · ${s.status === 'open' ? `attend depuis ${roughly((Date.now() - s.updated_at) / 1000)}` : when(s.updated_at, 'UTC')}</small></div>${STATUS[s.status]}</li>`)}</ul></section>` : empty('Aucune demande', 'Les messages des gérants arriveront ici.'))
  })
  app.get('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    return page(req, reply, s.subject, html`<p>${s.org} ${STATUS[s.status]}</p>${thread(await messagesOf(s.id), s.timezone)}<form method="post" class="form card">${field('Répondre', html`<textarea name="body" rows="5" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer la réponse</button></form>`)
  })
  app.post('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    await tx(async (db) => {
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, true, $2, $3)', s.id, req.user.name, text(body(req), 'body', 'Réponse', 4000))
      await run(db, `update support_requests set status = 'answered', assigned_to = $2, updated_at = now() where id = $1`, s.id, req.user.id)
      await notify(db, s.org_id, `💬 L’équipe a répondu à « ${s.subject} ». ${config.publicUrl}/app/aide/${s.id}`, 'Réponse à votre demande')
    })
    flash(reply, 'Réponse envoyée.')
    return reply.redirect('/equipe/aide')
  })
}
