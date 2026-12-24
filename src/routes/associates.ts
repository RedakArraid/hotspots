import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { openSession, requireOrg, requireOwner } from '../auth.ts'
import { config } from '../config.ts'
import { hashPassword, sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx } from '../db.ts'
import { UserError } from '../errors.ts'
import { day } from '../format.ts'
import { html } from '../html.ts'
import { body, found, id, text } from '../input.ts'
import { badge, field, flash, guideLink, options, page, shell } from '../layout.ts'
import { checkNewPassword } from './auth.ts'

const ROLE_LABEL: Record<string, string> = {
  owner: 'Propriétaire',
  associate: 'Associé',
  viewer: 'Lecture seule',
  vendor: 'Vendeur',
}

export async function publicInvitations(app: FastifyInstance) {
  app.get('/invitation/:token', async (req, reply) => {
    const hash = sha256((req.params as { token: string }).token)
    const inv = await one(pool, `select i.*, o.name org_name from org_invitations i join orgs o on o.id = i.org_id where i.token_hash = $1 and i.expires_at > now()`, hash)
    if (!inv) throw new UserError('Cette invitation n’est plus valable ou a déjà été utilisée.', 404)
    return reply.type('text/html').send(shell('Accepter l’invitation', html`
      <div class="gate"><aside><p class="brand">${config.appName}</p>
        <p>Vous êtes invité à rejoindre <b>${inv.org_name}</b> en tant que ${ROLE_LABEL[inv.role] ?? inv.role}.</p></aside>
      <main id="main"><h1>Bienvenue, ${inv.name}</h1>
        <form method="post" class="form">
          ${field('Adresse e-mail', html`<input value="${inv.email}" readonly>`)}
          ${field('Téléphone (facultatif)', html`<input name="phone" type="tel" placeholder="2250700000000">`, 'Permet aussi de vous connecter avec votre numéro.')}
          ${field('Choisissez un mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, '10 caractères au moins.')}
          <button class="btn">Activer mon accès</button>
        </form></main></div>`))
  })

  app.post('/invitation/:token', async (req, reply) => {
    const b = body(req)
    const hash = sha256((req.params as { token: string }).token)
    const passHash = await hashPassword(checkNewPassword(String(b.password ?? '')))
    const phoneRaw = text(b, 'phone', 'Téléphone', 30, false).replace(/\D/g, '')
    const created = await tx(async (db) => {
      const inv = await one(db, `delete from org_invitations where token_hash = $1 and expires_at > now() returning *`, hash)
      if (!inv) throw new UserError('Cette invitation n’est plus valable.', 404)
      if (await one(db, 'select 1 from users where email = $1', inv.email)) throw new UserError('Un compte existe déjà avec cette adresse e-mail.')
      const u = (await one(db, `insert into users (org_id, email, name, pass_hash, role, vendor_id, phone)
        values ($1, $2, $3, $4, $5, $6, $7) returning id, role`,
      inv.org_id, inv.email, inv.name, passHash, inv.role, inv.vendor_id, phoneRaw))!
      await log(db, inv.org_id, inv.email, `Invitation acceptée (${ROLE_LABEL[inv.role]}).`)
      return u
    })
    await openSession(reply, created.id)
    return reply.redirect(created.role === 'vendor' ? '/vendeur' : '/app')
  })
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/associes', async (req, reply) => {
    const [members, invites] = await Promise.all([
      many(pool, `select id, name, email, role, totp_enabled, created_at from users where org_id = $1 and role <> 'vendor' order by id`, req.org.id),
      many(pool, `select email, name, role, expires_at from org_invitations where org_id = $1 and role <> 'vendor' and expires_at > now() order by created_at desc`, req.org.id),
    ])
    const isOwner = req.user.role === 'owner'
    return page(req, reply, 'Associés', html`
      ${guideLink('associes', 2)}
      <section class="card">
        <h2>Membres de l’équipe</h2>
        <div class="scroll"><table>
          <thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Sécurité</th><th></th></tr></thead>
          <tbody>${members.map((m) => html`<tr>
            <td><b>${m.name}</b>${m.id === req.user.id ? html` <small>(vous)</small>` : ''}</td>
            <td>${m.email}</td>
            <td>${badge(m.role === 'owner' ? 'ok' : m.role === 'associate' ? 'wait' : 'off', ROLE_LABEL[m.role] ?? m.role)}</td>
            <td>${m.totp_enabled ? badge('ok', '2FA') : badge('off', 'Mot de passe')}</td>
            <td class="acts">${isOwner && m.id !== req.user.id && m.role !== 'owner' ? html`
              <form method="post" action="/app/associes/${m.id}/role" class="btns" style="gap:6px">
                <select name="role" aria-label="Rôle" style="width:auto">${options([['associate', 'Associé'], ['viewer', 'Lecture seule']], m.role)}</select>
                <button class="btn quiet small">Changer</button>
              </form>
              <form method="post" action="/app/associes/${m.id}/retirer" data-confirm="Retirer ${m.name} de votre compte ?"><button class="linkish bad">Retirer</button></form>` : ''}</td>
          </tr>`)}</tbody>
        </table></div>
      </section>

      ${isOwner ? html`<form method="post" action="/app/associes/inviter" class="form card">
        <h2>Inviter un associé</h2>
        ${field('Nom', html`<input name="name" required maxlength="80">`)}
        ${field('Adresse e-mail', html`<input name="email" type="email" required maxlength="200">`)}
        ${field('Rôle', html`<select name="role">${options([['associate', 'Associé (gestion complète)'], ['viewer', 'Lecture seule (consultation)']], 'associate')}</select>`)}
        <button class="btn">Créer le lien d’invitation</button>
      </form>` : html`<p class="muted">Seul le propriétaire peut inviter ou retirer des associés.</p>`}

      ${invites.length ? html`<section class="card"><h2>Invitations en attente</h2><ul class="rows">${invites.map((i) => html`<li>
        <div><b>${i.name}</b><small>${i.email} · ${ROLE_LABEL[i.role]}</small></div>
        <small>Expire le ${day(i.expires_at, req.org.timezone)}</small>
      </li>`)}</ul></section>` : ''}`)
  })

  app.post('/app/associes/inviter', async (req, reply) => {
    requireOwner(req)
    const b = body(req)
    const name = text(b, 'name', 'Nom', 80)
    const email = text(b, 'email', 'E-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Adresse e-mail non valable.')
    const role = b.role === 'viewer' ? 'viewer' : 'associate'
    if (await one(pool, 'select 1 from users where email = $1', email)) throw new UserError('Un compte utilise déjà cette adresse e-mail.')
    const rawTok = token(24)
    await run(pool, `insert into org_invitations (token_hash, org_id, email, name, role, expires_at)
      values ($1, $2, $3, $4, $5, now() + interval '7 days')`, sha256(rawTok), req.org.id, email, name, role)
    await log(pool, req.org.id, req.user.email, `Invitation envoyée à ${email} (${ROLE_LABEL[role]}).`, { subject: email })
    const url = `${config.publicUrl}/invitation/${rawTok}`
    return page(req, reply, 'Lien d’invitation', html`<section class="card">
      <p>Envoyez ce lien à <b>${name}</b> (${email}). Il sert une seule fois et expire dans 7 jours.</p>
      <pre class="cmd"><code>${url}</code></pre>
      <div class="btns">
        <button type="button" class="btn" data-copy=".cmd code">Copier le lien</button>
        <a class="btn quiet" href="/app/associes">Retour aux associés</a>
      </div>
    </section>`)
  })

  app.post('/app/associes/:id/role', async (req, reply) => {
    requireOwner(req)
    const targetId = id((req.params as any).id)
    if (targetId === req.user.id) throw new UserError('Vous ne pouvez pas modifier votre propre rôle.')
    const role = body(req).role === 'viewer' ? 'viewer' : 'associate'
    const u = found(await one(pool, `update users set role = $3 where id = $1 and org_id = $2 and role <> 'owner' returning email`, targetId, req.org.id, role))
    await log(pool, req.org.id, req.user.email, `Rôle de ${u.email} changé en ${ROLE_LABEL[role]}.`, { subject: u.email })
    flash(reply, 'Rôle mis à jour.')
    return reply.redirect('/app/associes')
  })

  app.post('/app/associes/:id/retirer', async (req, reply) => {
    requireOwner(req)
    const targetId = id((req.params as any).id)
    if (targetId === req.user.id) throw new UserError('Vous ne pouvez pas vous retirer vous-même.')
    const u = found(await one(pool, `delete from users where id = $1 and org_id = $2 and role <> 'owner' returning email`, targetId, req.org.id))
    await log(pool, req.org.id, req.user.email, `Associé ${u.email} retiré du compte.`, { subject: u.email })
    flash(reply, 'Associé retiré.')
    return reply.redirect('/app/associes')
  })
}
