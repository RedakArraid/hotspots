import type { FastifyInstance, FastifyRequest } from 'fastify'
import { log } from '../audit.ts'
import { mustBeActive, requireOrg } from '../auth.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { day, duration, money, when } from '../format.ts'
import { html, raw } from '../html.ts'
import { body, found, id, query, text } from '../input.ts'
import { badge, empty, field, flash, guideLink, options, page } from '../layout.ts'
import { accountLine, push, pushAll, removeAccountLine } from '../ops.ts'

async function syncAccount(db: any, orgId: number, acct: Row) {
  if (acct.status !== 'active') {
    if (acct.router_id) await push(db, acct.router_id, removeAccountLine(acct.username))
    else await pushAll(db, orgId, removeAccountLine(acct.username))
    return
  }
  const line = accountLine(acct)
  if (acct.router_id) await push(db, acct.router_id, line)
  else await pushAll(db, orgId, line)
}

const get = async (req: FastifyRequest) => found(await one(pool, `select a.*, p.name plan, p.price plan_price, r.name router, r.timezone
  from client_accounts a join plans p on p.id = a.plan_id left join routers r on r.id = a.router_id
  where a.id = $1 and a.org_id = $2`, id((req.params as any).id), req.org.id))

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/comptes-clients', async (req, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 60)
    const filter = q.filtre === 'actifs' ? 'actifs' : 'tous'
    const list = await many(pool, `select a.*, p.name plan, r.name router
      from client_accounts a join plans p on p.id = a.plan_id left join routers r on r.id = a.router_id
      where a.org_id = $1 and ($2 = '' or lower(a.username) like '%' || $2 || '%')
        and ($3 = false or a.status = 'active')
      order by a.id desc limit 200`, req.org.id, search.replace(/[%_\\]/g, '\\$&'), filter === 'actifs')
    const add = html`<a class="btn" href="/app/comptes-clients/nouveau">+ Créer un compte</a>`

    return page(req, reply, 'Comptes clients', html`
      ${guideLink('comptes-clients', 3)}
      <p class="muted">Identifiant et mot de passe, rechargeables, valables sur tous vos routeurs ou sur un seul.</p>
      <form method="get" class="filters">
        <input name="q" type="search" value="${search}" placeholder="Identifiant du compte" aria-label="Rechercher un compte">
        <button class="btn quiet">Rechercher</button>
        ${search ? html`<a href="/app/comptes-clients">Effacer</a>` : ''}
      </form>
      <div class="pills">
        <a class="pill" href="/app/comptes-clients" aria-current="${filter === 'tous' ? 'true' : 'false'}">Tous</a>
        <a class="pill" href="/app/comptes-clients?filtre=actifs" aria-current="${filter === 'actifs' ? 'true' : 'false'}">Actifs</a>
      </div>
      ${list.length ? html`<section class="card scroll"><table>
        <thead><tr><th>Identifiant</th><th>Statut</th><th>Forfait</th><th>Routeur</th><th>Jusqu’au</th><th>Action</th></tr></thead>
        <tbody>${list.map((a) => html`<tr>
          <td><a href="/app/comptes-clients/${a.id}"><b>${a.username}</b></a></td>
          <td>${a.status === 'active' ? badge('ok', 'Actif') : a.status === 'suspended' ? badge('bad', 'Suspendu') : badge('wait', 'Expiré')}</td>
          <td>${a.plan}</td>
          <td>${a.router ?? 'Tous les routeurs'}</td>
          <td>${a.expires_at ? day(a.expires_at, req.org.timezone) : 'Sans limite'}</td>
          <td><a class="btn quiet small" href="/app/comptes-clients/${a.id}">Recharger</a></td>
        </tr>`)}</tbody>
      </table></section>` : empty('Aucun compte client', 'Créez un compte rechargeable pour vos abonnés réguliers.', add)}`, list.length ? add : undefined)
  })

  app.get('/app/comptes-clients/nouveau', async (req, reply) => {
    const [plans, routers] = await Promise.all([
      many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', req.org.id),
      many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null order by name', req.org.id),
    ])
    if (!plans.length) return page(req, reply, 'Créer un compte client', empty('Créez d’abord un forfait', 'Le forfait définit la vitesse et la durée.', html`<a class="btn" href="/app/forfaits/nouveau">Créer un forfait</a>`))
    return page(req, reply, 'Créer un compte client', html`<form method="post" class="form card">
      ${field('Identifiant', html`<input name="username" required maxlength="40" placeholder="moussa">`, 'Lettres, chiffres, tirets ou points.')}
      ${field('Mot de passe', html`<input name="password" required maxlength="60">`, 'Communiqué au client pour se connecter au Wi-Fi.')}
      ${field('Forfait', html`<select name="plan">${options(plans.map((p) => [p.id, `${p.name}, ${p.price === 0 ? 'Gratuit' : money(p.price, req.org as any)}, ${duration(p.duration_s)}`]))}</select>`)}
      ${field('Routeur', html`<select name="router">${options([['', 'Tous mes routeurs'], ...routers.map((r) => [r.id, r.name] as [number, string])])}</select>`)}
      <label class="check"><input type="checkbox" name="unlimited" value="1"><span>Sans limite de temps</span></label>
      <button class="btn">Créer le compte</button>
    </form>`)
  })

  app.post('/app/comptes-clients/nouveau', async (req, reply) => {
    mustBeActive(req.org)
    const b = body(req)
    const username = text(b, 'username', 'Identifiant', 40)
    if (!/^[\w.-]+$/.test(username)) throw new UserError('L’identifiant ne peut contenir que des lettres, chiffres, points ou tirets.')
    const password = text(b, 'password', 'Mot de passe', 60)
    const unlimited = b.unlimited === '1'
    const acct = await tx(async (db) => {
      if (await one(db, 'select 1 from client_accounts where org_id = $1 and lower(username) = lower($2)', req.org.id, username)) {
        throw new UserError('Un compte client porte déjà cet identifiant.')
      }
      const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id))
      const router = b.router ? found(await one(db, 'select id, name from routers where id = $1 and org_id = $2 and deleted_at is null', id(b.router), req.org.id)) : null
      const expiresAt = unlimited ? null : new Date(Date.now() + plan.duration_s * 1000)
      const row = (await one(db, `insert into client_accounts (org_id, router_id, plan_id, username, password, status, expires_at, quota_mb)
        values ($1, $2, $3, $4, $5, 'active', $6, $7) returning *`,
      req.org.id, router?.id ?? null, plan.id, username, password, expiresAt, plan.quota_mb))!
      await run(db, `insert into client_recharges (org_id, account_id, plan_id, amount, duration_s) values ($1, $2, $3, $4, $5)`,
        req.org.id, row.id, plan.id, plan.price, unlimited ? null : plan.duration_s)
      await syncAccount(db, req.org.id, row)
      await log(db, req.org.id, req.user.email, `Compte client « ${username} » créé (${plan.name}${unlimited ? ', sans limite' : ''}).`, { subject: username })
      return row
    })
    flash(reply, `Compte client « ${username} » créé et envoyé au routeur.`)
    return reply.redirect(`/app/comptes-clients/${acct.id}`)
  })

  app.get('/app/comptes-clients/:id', async (req, reply) => {
    const a = await get(req)
    const [plans, recharges] = await Promise.all([
      many(pool, 'select * from plans where org_id = $1 and archived_at is null order by price', req.org.id),
      many(pool, `select cr.*, p.name plan from client_recharges cr join plans p on p.id = cr.plan_id where cr.account_id = $1 order by cr.id desc limit 30`, a.id),
    ])
    return page(req, reply, a.username, html`
      <section class="card"><dl class="facts">
        <div><dt>Statut</dt><dd>${a.status === 'active' ? badge('ok', 'Actif') : a.status === 'suspended' ? badge('bad', 'Suspendu') : badge('wait', 'Expiré')}</dd></div>
        <div><dt>Mot de passe</dt><dd class="code">${a.password} <button type="button" class="copy-mini" data-copy-text="${a.password}">Copier</button></dd></div>
        <div><dt>Forfait</dt><dd>${a.plan}</dd></div>
        <div><dt>Routeur</dt><dd>${a.router ?? 'Tous les routeurs'}</dd></div>
        <div><dt>Expire le</dt><dd>${a.expires_at ? when(a.expires_at, a.timezone ?? req.org.timezone) : 'Sans limite'}</dd></div>
      </dl></section>

      <div class="two">
        <form method="post" action="/app/comptes-clients/${a.id}/recharger" class="form card">
          <h2>Recharger</h2>
          ${field('Forfait', html`<select name="plan">${options(plans.map((p) => [p.id, `${p.name}, ${p.price === 0 ? 'Gratuit' : money(p.price, req.org as any)}, ${duration(p.duration_s)}`]), a.plan_id)}</select>`)}
          <label class="check"><input type="checkbox" name="unlimited" value="1" ${!a.expires_at ? raw('checked') : ''}><span>Sans limite de temps</span></label>
          <button class="btn">Recharger ce compte</button>
        </form>
        <section class="card">
          <h2>Actions</h2>
          <div class="btns">
            <form method="post" action="/app/comptes-clients/${a.id}/suspendre"><button class="btn quiet">${a.status === 'suspended' ? 'Réactiver' : 'Suspendre'}</button></form>
            <form method="post" action="/app/comptes-clients/${a.id}/supprimer" data-confirm="Supprimer définitivement le compte ${a.username} ?"><button class="btn danger">Supprimer</button></form>
          </div>
        </section>
      </div>

      <section class="card">
        <h2>Historique des recharges</h2>
        ${recharges.length ? html`<ul class="rows">${recharges.map((r) => html`<li>
          <div><b>${r.plan}</b><small>${when(r.created_at, req.org.timezone)}${r.duration_s ? ` · ${duration(r.duration_s)}` : ' · Sans limite'}</small></div>
          <span class="n">${r.amount === 0 ? 'Gratuit' : money(r.amount, req.org as any)}</span>
        </li>`)}</ul>` : html`<p class="muted">Aucune recharge enregistrée.</p>`}
      </section>`)
  })

  app.post('/app/comptes-clients/:id/recharger', async (req, reply) => {
    const a = await get(req)
    const b = body(req)
    const unlimited = b.unlimited === '1'
    await tx(async (db) => {
      const plan = found(await one(db, 'select * from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id))
      const baseMs = a.expires_at && new Date(a.expires_at).getTime() > Date.now() ? new Date(a.expires_at).getTime() : Date.now()
      const nextExpires = unlimited ? null : new Date(baseMs + plan.duration_s * 1000)
      const updated = (await one(db, `update client_accounts set plan_id = $2, status = 'active', expires_at = $3, quota_mb = $4 where id = $1 returning *`,
        a.id, plan.id, nextExpires, plan.quota_mb))!
      await run(db, `insert into client_recharges (org_id, account_id, plan_id, amount, duration_s) values ($1, $2, $3, $4, $5)`,
        req.org.id, a.id, plan.id, plan.price, unlimited ? null : plan.duration_s)
      await syncAccount(db, req.org.id, updated)
      await log(db, req.org.id, req.user.email, `Compte client « ${a.username} » rechargé (${plan.name}).`, { subject: a.username })
    })
    flash(reply, `Compte « ${a.username} » rechargé.`)
    return reply.redirect(`/app/comptes-clients/${a.id}`)
  })

  app.post('/app/comptes-clients/:id/suspendre', async (req, reply) => {
    const a = await get(req)
    const next = a.status === 'suspended' ? 'active' : 'suspended'
    await tx(async (db) => {
      const updated = (await one(db, 'update client_accounts set status = $2 where id = $1 returning *', a.id, next))!
      await syncAccount(db, req.org.id, updated)
      await log(db, req.org.id, req.user.email, `Compte client « ${a.username} » ${next === 'suspended' ? 'suspendu' : 'réactivé'}.`, { subject: a.username })
    })
    flash(reply, next === 'suspended' ? 'Compte suspendu.' : 'Compte réactivé.')
    return reply.redirect(`/app/comptes-clients/${a.id}`)
  })

  app.post('/app/comptes-clients/:id/supprimer', async (req, reply) => {
    const a = await get(req)
    await tx(async (db) => {
      if (a.router_id) await push(db, a.router_id, removeAccountLine(a.username))
      else await pushAll(db, req.org.id, removeAccountLine(a.username))
      await run(db, 'delete from client_accounts where id = $1', a.id)
      await log(db, req.org.id, req.user.email, `Compte client « ${a.username} » supprimé.`, { subject: a.username })
    })
    flash(reply, `Compte « ${a.username} » supprimé.`)
    return reply.redirect('/app/comptes-clients')
  })
}
