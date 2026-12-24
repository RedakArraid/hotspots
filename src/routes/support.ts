import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log, notify } from '../audit.ts'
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

const STATUS: Record<string, ReturnType<typeof badge>> = {
  open: badge('wait', 'Ouverte'),
  in_progress: badge('wait', 'En cours'),
  to_confirm: badge('ok', 'À confirmer'),
  answered: badge('ok', 'Réponse reçue'),
  closed: badge('off', 'Fermée'),
}

const thread = (messages: Row[], tz: string) => html`<section class="talk">${messages.map((m) => html`<article class="${m.from_team ? 'team' : ''}"><small>${m.from_team ? `Équipe, ${m.author}` : m.author} · ${when(m.at, tz)}</small><p>${m.body}</p></article>`)}</section>`
const messagesOf = (requestId: number) => many(pool, 'select * from support_messages where request_id = $1 order by id', requestId)

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)
  const get = async (req: FastifyRequest) => found(await one(pool, `select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to where s.id = $1 and s.org_id = $2`, id((req.params as any).id), req.org.id))

  app.get('/app/aide', async (req, reply) => {
    const q = query(req)
    const tab = q.type === 'service' ? 'service' : 'support'
    const statut = ['open', 'in_progress', 'to_confirm', 'answered', 'closed'].includes(q.statut ?? '') ? q.statut! : ''
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 80)

    const [all, counts] = await Promise.all([
      many(pool, `select s.*, u.name agent from support_requests s left join users u on u.id = s.assigned_to
        where s.org_id = $1 and s.kind = $2
          and ($3 = '' or s.status = $3)
          and ($4 = '' or lower(s.subject || ' ' || s.id::text) like '%' || $4 || '%')
        order by case when s.status = 'to_confirm' then 0 else 1 end, s.updated_at desc limit 50`,
      req.org.id, tab, statut, search.replace(/[%_\\]/g, '\\$&')),
      one(pool, `select
          count(*) filter (where kind = 'support')::int as support_n,
          count(*) filter (where kind = 'service')::int as service_n,
          count(*) filter (where kind = $2 and status = 'to_confirm')::int as to_confirm_n,
          count(*) filter (where kind = $2 and status = 'in_progress')::int as in_progress_n,
          count(*) filter (where kind = $2 and status in ('open','answered'))::int as open_n,
          count(*) filter (where kind = $2 and status = 'closed')::int as closed_n
        from support_requests where org_id = $1`, req.org.id, tab),
    ])
    const c = counts!

    return page(req, reply, 'Assistance', html`
      <p class="muted">Vos demandes et celles de vos associés à l’équipe de la plateforme.</p>
      <div class="pills">
        <a class="pill" href="/app/aide" aria-current="${tab === 'support' ? 'true' : 'false'}">Demandes <span class="cnt">${c.support_n}</span></a>
        <a class="pill" href="/app/aide?type=service" aria-current="${tab === 'service' ? 'true' : 'false'}">Services <span class="cnt">${c.service_n}</span></a>
      </div>
      <form method="get" class="filters">
        <input type="hidden" name="type" value="${tab}">
        <input name="q" type="search" value="${search}" placeholder="Sujet ou n° de demande" style="flex:1;min-width:200px">
        <button class="btn quiet">Rechercher</button>
      </form>
      <div class="pills">
        <a class="pill" href="/app/aide?type=${tab}" aria-current="${!statut ? 'true' : 'false'}">Toutes</a>
        <a class="pill" href="/app/aide?type=${tab}&statut=to_confirm" aria-current="${statut === 'to_confirm' ? 'true' : 'false'}">À confirmer <span class="cnt">${c.to_confirm_n}</span></a>
        <a class="pill" href="/app/aide?type=${tab}&statut=in_progress" aria-current="${statut === 'in_progress' ? 'true' : 'false'}">En cours <span class="cnt">${c.in_progress_n}</span></a>
        <a class="pill" href="/app/aide?type=${tab}&statut=open" aria-current="${statut === 'open' ? 'true' : 'false'}">Ouvertes <span class="cnt">${c.open_n}</span></a>
        <a class="pill" href="/app/aide?type=${tab}&statut=closed" aria-current="${statut === 'closed' ? 'true' : 'false'}">Fermées <span class="cnt">${c.closed_n}</span></a>
      </div>
      ${all.length ? html`<section class="card scroll"><table>
        <thead><tr><th>Sujet</th><th>Type</th><th>Statut</th><th>Pris par</th><th>Ouverte le</th></tr></thead>
        <tbody>${all.map((s) => html`<tr>
          <td><a href="/app/aide/${s.id}"><b>${s.subject}</b></a><br><small>n° ${s.id}</small></td>
          <td>${s.kind === 'service' ? 'Service' : 'Assistance'}</td>
          <td>${STATUS[s.status] ?? STATUS.open}</td>
          <td>${s.agent ?? '—'}</td>
          <td>${when(s.created_at, req.org.timezone)}</td>
        </tr>`)}</tbody>
      </table></section>` : html`<p class="muted">Aucune demande dans cette vue.</p>`}
      <form method="post" class="form card" id="nouvelle"><h2>Écrire à l’équipe</h2>${field('Sujet', html`<input name="subject" required maxlength="100">`)}${field('Message', html`<textarea name="body" rows="5" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer</button></form>
      ${config.supportContact ? html`<p class="muted">Urgence : ${config.supportContact}</p>` : ''}`,
    html`<div class="btns"><a class="btn quiet" href="/app/guides">Guides</a><a class="btn" href="#nouvelle">+ Nouvelle demande</a></div>`)
  })
  app.post('/app/aide', async (req, reply) => {
    const b = body(req)
    const s = await tx(async (db) => {
      const row = (await one(db, `insert into support_requests (org_id, subject, kind) values ($1, $2, 'support') returning id`, req.org.id, text(b, 'subject', 'Sujet', 100)))!
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', row.id, req.user.name, text(b, 'body', 'Message', 4000))
      return row
    })
    return reply.redirect(`/app/aide/${s.id}`)
  })
  app.get('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    return page(req, reply, s.subject, html`<p>${STATUS[s.status] ?? STATUS.open} ${s.agent ? `Suivie par ${s.agent}.` : 'Personne ne l’a encore prise en charge.'}</p>${thread(await messagesOf(s.id), req.org.timezone)}
      <form method="post" class="form card">${field('Répondre', html`<textarea name="body" rows="4" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer</button></form>
      ${s.status !== 'closed' ? html`<form method="post" action="/app/aide/${s.id}/terminer"><button class="btn quiet">Mon problème est réglé</button></form>` : ''}`)
  })
  app.post('/app/aide/:id', async (req, reply) => {
    const s = await get(req)
    await run(pool, 'insert into support_messages (request_id, from_team, author, body) values ($1, false, $2, $3)', s.id, req.user.name, text(body(req), 'body', 'Message', 4000))
    await run(pool, `update support_requests set status = 'open', updated_at = now() where id = $1`, s.id)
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
        (select count(*)::int from routers r where r.org_id = o.id and r.deleted_at is null) routers, (select count(*)::int from routers r where r.org_id = o.id and r.state = 'online' and r.deleted_at is null) online
      from orgs o order by o.id desc limit 500`)
    return page(req, reply, 'Comptes', list.length ? html`<section class="card scroll"><table><thead><tr><th>Activité</th><th>Pays</th><th class="n">Routeurs en ligne</th><th>Abonnement</th><th>Inscrit</th></tr></thead><tbody>
      ${list.map((o) => html`<tr><td><a href="/equipe/comptes/${o.id}"><b>${o.name}</b></a></td><td>${countries[o.country]?.name}</td><td class="n">${o.online} sur ${o.routers}</td><td>${o.suspended ? badge('bad', 'Suspendu') : o.unpaid ? badge('wait', 'Terminé') : badge('ok', o.paid_until ? `Jusqu’au ${day(o.paid_until, 'UTC')}` : 'Sans limite')}</td><td>${day(o.created_at, 'UTC')}</td></tr>`)}</tbody></table></section>`
      : empty('Aucun compte', 'Les gérants inscrits apparaîtront ici.'))
  })
  app.get('/equipe/comptes/:id', async (req, reply) => {
    const o = await getOrg(req)
    const [users, routers] = await Promise.all([many(pool, 'select * from users where org_id = $1 order by id', o.id), many(pool, 'select * from routers where org_id = $1 and deleted_at is null order by name', o.id)])
    return page(req, reply, o.name, html`
      <form method="post" class="form card"><h2>Abonnement</h2>${field('Payé jusqu’au', html`<input type="date" name="until" value="${o.paid_until ?? ''}">`, 'Vide : sans limite. Après cette date, les tickets existants marchent mais le gérant ne peut plus en créer.')}
        ${field('Routeurs autorisés', html`<input type="number" name="max" min="1" max="1000" value="${o.max_routers}">`)}<label class="check"><input type="checkbox" name="suspended" value="1" ${o.suspended ? raw('checked') : ''}><span>Suspendre ce compte</span></label><button class="btn">Enregistrer</button></form>
      <section class="card"><h2>Utilisateurs</h2><ul class="rows">${users.map((u) => html`<li><div><b>${u.name}</b><small>${u.email}${u.totp_enabled ? ' · double vérification' : ''}</small></div><form method="post" action="/equipe/utilisateurs/${u.id}/lien"><button class="btn quiet">Lien de nouveau mot de passe</button></form></li>`)}</ul></section>
      <section class="card"><h2>${plural(routers.length, 'routeur')}</h2><ul class="rows">${routers.map((r) => html`<li><div><b>${r.name}</b><small>${[r.board, r.version].filter(Boolean).join(' · ')}</small></div><small>${r.last_seen ? `Vu il y a ${roughly((Date.now() - r.last_seen) / 1000)}` : 'Jamais relié'}</small></li>`)}</ul></section>`)
  })
  app.post('/equipe/comptes/:id', async (req, reply) => {
    const o = await getOrg(req)
    const b = body(req)
    const until = String(b.until ?? '')
    if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new UserError('Date non valable.')
    await run(pool, 'update orgs set paid_until = $2, max_routers = $3, suspended = $4 where id = $1', o.id, until || null, integer(b, 'max', 'Routeurs autorisés', 1, 1000), b.suspended === '1')
    await log(pool, o.id, 'Équipe', `Abonnement : ${until ? `jusqu’au ${day(until, 'UTC')}` : 'sans limite'}, ${b.max} routeurs au plus${b.suspended === '1' ? ', compte suspendu' : ''}.`, { isTeam: true })
    flash(reply, 'Compte modifié.')
    return reply.redirect(`/equipe/comptes/${o.id}`)
  })
  app.post('/equipe/utilisateurs/:id/lien', async (req, reply) => {
    const u = found(await one(pool, 'select * from users where id = $1 and not is_super', id((req.params as any).id)))
    const t = token()
    await run(pool, `insert into password_resets (token_hash, user_id, expires_at) values ($1, $2, now() + interval '24 hours')`, sha256(t), u.id)
    await log(pool, u.org_id, 'Équipe', `Lien de nouveau mot de passe créé pour ${u.email}.`, { isTeam: true })
    return page(req, reply, 'Lien de nouveau mot de passe', html`<section class="card"><p>Envoyez ce lien à ${u.name}, après avoir vérifié que la demande vient bien de cette personne. Il sert une fois et expire dans 24 heures.</p><pre class="cmd"><code>${config.publicUrl}/mot-de-passe/${t}</code></pre><button class="btn quiet" type="button" data-copy=".cmd code">Copier le lien</button></section>`)
  })

  app.get('/equipe/versements', async (req, reply) => {
    const list = await many(pool, `select pr.*, o.name org, o.currency, o.decimals from payout_requests pr join orgs o on o.id = pr.org_id order by pr.status <> 'pending', pr.id desc limit 200`)
    return page(req, reply, 'Versements demandés', list.length ? html`<section class="card scroll"><table>
      <thead><tr><th>Compte</th><th>Méthode</th><th>Numéro</th><th>Statut</th><th class="n">Montant</th><th></th></tr></thead>
      <tbody>${list.map((pr) => html`<tr>
        <td><b>${pr.org}</b></td>
        <td>${pr.method}</td>
        <td>${pr.phone || '—'}</td>
        <td>${pr.status === 'pending' ? badge('wait', 'En attente') : pr.status === 'paid' ? badge('ok', 'Versé') : pr.status === 'applied_to_credit' ? badge('ok', 'Crédit') : badge('bad', 'Refusé')}</td>
        <td class="n">${money(pr.amount, pr as any)}</td>
        <td class="acts">${pr.status === 'pending' ? html`
          <form method="post" action="/equipe/versements/${pr.id}"><input type="hidden" name="status" value="paid"><button class="btn quiet small">Marquer versé</button></form>
          <form method="post" action="/equipe/versements/${pr.id}"><input type="hidden" name="status" value="rejected"><button class="linkish bad">Refuser</button></form>` : ''}</td>
      </tr>`)}</tbody>
    </table></section>` : empty('Aucun versement', 'Les demandes de reversement des gérants apparaîtront ici.'))
  })

  app.post('/equipe/versements/:id', async (req, reply) => {
    const st = body(req).status === 'rejected' ? 'rejected' : 'paid'
    const pr = found(await one(pool, `update payout_requests set status = $2, processed_at = now() where id = $1 and status = 'pending' returning *`, id((req.params as any).id), st))
    await log(pool, pr.org_id, 'Équipe', `Demande de versement #${pr.id} ${st === 'paid' ? 'payée' : 'refusée'}.`, { isTeam: true })
    flash(reply, st === 'paid' ? 'Versement marqué comme payé.' : 'Versement refusé.')
    return reply.redirect('/equipe/versements')
  })

  app.get('/equipe/aide', async (req, reply) => {
    const list = await many(pool, `select s.*, o.name org, u.name agent from support_requests s join orgs o on o.id = s.org_id left join users u on u.id = s.assigned_to order by s.status <> 'open', s.updated_at limit 200`)
    return page(req, reply, 'Demandes', list.length ? html`<section class="card"><ul class="rows">${list.map((s) => html`<li><div><a href="/equipe/aide/${s.id}"><b>${s.subject}</b></a><small>${s.org} · ${s.kind === 'service' ? 'Service' : 'Assistance'} · ${s.agent ?? 'Pas attribuée'} · ${s.status === 'open' ? `attend depuis ${roughly((Date.now() - s.updated_at) / 1000)}` : when(s.updated_at, 'UTC')}</small></div>${STATUS[s.status] ?? STATUS.open}</li>`)}</ul></section>` : empty('Aucune demande', 'Les messages des gérants arriveront ici.'))
  })
  app.get('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    return page(req, reply, s.subject, html`<p>${s.org} ${STATUS[s.status] ?? STATUS.open}</p>${thread(await messagesOf(s.id), s.timezone)}<form method="post" class="form card">
      ${field('Statut', html`<select name="status">${options([['answered', 'Réponse reçue'], ['in_progress', 'En cours'], ['to_confirm', 'À confirmer'], ['closed', 'Fermée']], 'answered')}</select>`)}
      ${field('Répondre', html`<textarea name="body" rows="5" required maxlength="4000"></textarea>`)}<button class="btn">Envoyer la réponse</button></form>`)
  })
  app.post('/equipe/aide/:id', async (req, reply) => {
    const s = await getRequest(req)
    const b = body(req)
    const nextStatus = ['answered', 'in_progress', 'to_confirm', 'closed'].includes(String(b.status)) ? String(b.status) : 'answered'
    await tx(async (db) => {
      await run(db, 'insert into support_messages (request_id, from_team, author, body) values ($1, true, $2, $3)', s.id, req.user.name, text(b, 'body', 'Réponse', 4000))
      await run(db, `update support_requests set status = $3, assigned_to = $2, updated_at = now() where id = $1`, s.id, req.user.id, nextStatus)
      await notify(db, s.org_id, `💬 L’équipe a répondu à « ${s.subject} ». ${config.publicUrl}/app/aide/${s.id}`, { kind: 'support', title: 'Réponse de l’assistance', link: `/app/aide/${s.id}` })
    })
    flash(reply, 'Réponse envoyée.')
    return reply.redirect('/equipe/aide')
  })
}
