import type { FastifyInstance } from 'fastify'
import { ROLES } from '../access.ts'
import { log } from '../audit.ts'
import { requireOrg } from '../auth.ts'
import { config } from '../config.ts'
import { sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { html, raw } from '../html.ts'
import { body, found, id, ids, text } from '../input.ts'
import { badge, field, flash, guideLink, page } from '../layout.ts'
import { mailReady, sendMail } from '../mail.ts'
import { whatsapp } from '../share.ts'

/** Personnes qui gèrent le compte avec le gérant, chacune avec son propre accès. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  const routersOf = (orgId: number) => many(pool, 'select id, name from routers where org_id = $1 and deleted_at is null order by name', orgId)
  const rights = (routers: Row[], u: Partial<Row> = {}) => html`
    <fieldset><legend>Droits</legend><div class="form">${Object.entries(ROLES).map(([k, [name, help]]) => html`<label class="check"><input type="radio" name="role" value="${k}" required ${u.role === k ? raw('checked') : ''}><span><b>${name}</b><br><small>${help}</small></span></label>`)}</div></fieldset>
    ${routers.length > 1 ? html`<fieldset><legend>Limiter à certains routeurs</legend><div class="checks wide">${routers.map((r) => html`<label class="check"><input type="checkbox" name="routers" value="${r.id}" ${u.router_ids?.includes(r.id) ? raw('checked') : ''}><span>${r.name}</span></label>`)}</div>
      <small>Rien de coché : tous les routeurs, y compris les prochains. Cette limite cache aussi les vendeurs et le journal. Elle ne s’applique pas au rôle Associé.</small></fieldset>` : ''}`
  const read = (req: any, routers: Row[]) => {
    const b = body(req)
    const role = String(b.role)
    if (!Object.hasOwn(ROLES, role)) throw new UserError('Choisissez les droits de cette personne.')
    const chosen = ids(b.routers).filter((n) => routers.some((r) => r.id === n))
    return { role, routers: role === 'owner' || !chosen.length ? null : chosen }
  }
  const place = (u: Row, routers: Row[]) => u.router_ids ? ` · ${routers.filter((r) => u.router_ids.includes(r.id)).map((r) => r.name).join(', ') || 'aucun routeur'}` : ''

  app.get('/app/associes', async (req, reply) => {
    const [users, invites, routers] = await Promise.all([many(pool, 'select * from users where org_id = $1 order by id', req.org.id), many(pool, 'select * from user_invites where org_id = $1 and expires_at > now() order by expires_at', req.org.id), routersOf(req.org.id)])
    return page(req, reply, 'Associés', html`${guideLink('associes')}<p>Donnez à chacun son propre accès : le journal dit alors qui a fait quoi. Pour un vendeur, ouvrez plutôt son accès depuis la page <a href="/app/vendeurs">Vendeurs</a>.</p>
      <section class="card"><ul class="rows">${users.map((u) => html`<li><div><b>${u.name}</b>${u.id === req.user.id ? ' (vous)' : ''}<small>${u.email}${place(u, routers)}${u.totp_enabled ? ' · double vérification' : ''}</small></div><div class="btns">${badge('off', ROLES[u.role]![0])}${u.id === req.user.id ? '' : html`<a class="btn quiet" href="/app/associes/${u.id}">Modifier</a>`}</div></li>`)}
        ${invites.map((i) => html`<li><div><b>${i.email}</b><small>Invitation envoyée${place(i, routers)}</small></div><div class="btns">${badge('wait', ROLES[i.role]![0])}<form method="post" action="/app/associes/annuler"><input type="hidden" name="email" value="${i.email}"><button class="linkish">Annuler</button></form></div></li>`)}</ul></section>
      <form method="post" class="form card"><h2>Inviter une personne</h2>${field('Son adresse e-mail', html`<input name="email" type="email" required maxlength="200">`)}${rights(routers)}<button class="btn">Créer l’invitation</button></form>`)
  })

  app.post('/app/associes', async (req, reply) => {
    const email = text(body(req), 'email', 'Adresse e-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Cette adresse e-mail n’est pas valable.')
    const r = read(req, await routersOf(req.org.id))
    if (await one(pool, 'select 1 from users where email = $1', email)) throw new UserError('Un compte existe déjà avec cette adresse. Utilisez une autre adresse pour cette personne.')
    if ((await one(pool, 'select count(*) n from user_invites where org_id = $1 and expires_at > now()', req.org.id))!.n >= 20) throw new UserError('Trop d’invitations sont en attente. Annulez-en une.')
    const t = token()
    await tx(async (db) => {
      await run(db, 'delete from user_invites where org_id = $1 and email = $2', req.org.id, email)
      await run(db, `insert into user_invites (token_hash, org_id, email, role, router_ids, expires_at) values ($1, $2, $3, $4, $5, now() + interval '7 days')`, sha256(t), req.org.id, email, r.role, r.routers)
      await log(db, req.org.id, req.user.email, `Invitation créée pour ${email} : ${ROLES[r.role]![0].toLowerCase()}.`)
    })
    const link = `${config.webUrl}/invitation/${t}`
    const message = `${req.user.name} vous invite à gérer « ${req.org.name} » sur ${config.appName}. Ouvrez ce lien pour choisir votre mot de passe : ${link}`
    if (mailReady) sendMail(email, `Invitation à gérer ${req.org.name}`, `Bonjour,\n\n${message}\n\nCe lien sert une fois et expire dans 7 jours.`).catch((e) => console.error('Invitation non envoyée :', e.message))
    return page(req, reply, 'Invitation créée', html`<section class="card"><p>${mailReady ? `Un e-mail part vers ${email}. Vous pouvez aussi envoyer ce lien vous-même.` : `Envoyez ce lien à ${email}.`} Il sert une fois et expire dans 7 jours.</p>
      <pre class="cmd"><code>${link}</code></pre><div class="btns"><button class="btn" type="button" data-copy=".cmd code">Copier le lien</button><a class="btn quiet" target="_blank" rel="noopener" href="${whatsapp(message)}">Envoyer par WhatsApp</a></div></section><p><a href="/app/associes">Revenir aux associés</a></p>`)
  })
  app.post('/app/associes/annuler', async (req, reply) => {
    await run(pool, 'delete from user_invites where org_id = $1 and email = $2', req.org.id, String(body(req).email))
    flash(reply, 'Invitation annulée. Son lien ne fonctionne plus.')
    return reply.redirect('/app/associes')
  })

  const other = async (req: any) => {
    const u = found(await one(pool, 'select * from users where id = $1 and org_id = $2', id(req.params.id), req.org.id))
    if (u.id === req.user.id) throw new UserError('Vous ne pouvez pas changer vos propres droits.')
    return u
  }
  app.get('/app/associes/:id', async (req, reply) => {
    const u = await other(req)
    return page(req, reply, u.name, html`<form method="post" class="form card"><p>${u.email}</p>${rights(await routersOf(req.org.id), u)}<button class="btn">Enregistrer</button></form>
      <form method="post" action="/app/associes/${u.id}/retirer" data-confirm="Retirer l’accès de ${u.name} ? La déconnexion est immédiate."><button class="btn danger">Retirer cet accès</button></form>`)
  })
  app.post('/app/associes/:id', async (req, reply) => {
    const u = await other(req)
    const r = read(req, await routersOf(req.org.id))
    await run(pool, 'update users set role = $2, router_ids = $3 where id = $1', u.id, r.role, r.routers)
    await log(pool, req.org.id, req.user.email, `Droits de ${u.email} : ${ROLES[r.role]![0].toLowerCase()}${r.routers ? `, ${r.routers.length} routeur(s)` : ''}.`)
    flash(reply, 'Droits modifiés.')
    return reply.redirect('/app/associes')
  })
  app.post('/app/associes/:id/retirer', async (req, reply) => {
    const u = await other(req)
    await tx(async (db) => {
      await run(db, 'delete from users where id = $1', u.id)
      await log(db, req.org.id, req.user.email, `Accès de ${u.email} retiré.`)
    })
    flash(reply, `${u.name} n’a plus accès au compte.`)
    return reply.redirect('/app/associes')
  })
}
