import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { closeSession, currentUser, openSession, throttle } from '../auth.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { checkPassword, checkTotp, hashPassword, open, sha256, token } from '../crypto.ts'
import { one, pool, run, tx } from '../db.ts'
import { UserError } from '../errors.ts'
import { html, type Raw } from '../html.ts'
import { body, query, text } from '../input.ts'
import { field, flash, options, shell } from '../layout.ts'

const dummy = hashPassword('comparaison à temps constant')

const gate = (title: string, content: Raw) => shell(title, html`
<div class="gate"><aside><p class="brand">${config.appName}</p>
  <div class="stub"><strong>k7m4pqx</strong><span>24 heures · 500 F</span></div>
  <p>Vos tickets, vos vendeurs et votre caisse, site par site. Les tickets s’arrêtent à l’heure, même quand la plateforme est coupée.</p></aside>
<main id="main"><h1>${title}</h1>${content}</main></div>`)

export function checkNewPassword(p: string): string {
  if (p.length < 10) throw new UserError('Le mot de passe doit compter au moins 10 caractères.')
  if (p.length > 200) throw new UserError('Le mot de passe est trop long.')
  return p
}

export default async function (app: FastifyInstance) {
  app.get('/', async (_req, reply) => reply.redirect('/app'))

  app.get('/connexion', async (req, reply) => {
    const cur = await currentUser(req)
    if (cur) return reply.redirect(cur.role === 'vendor' ? '/vendeur' : cur.org_id ? '/app' : '/equipe')
    const message = req.cookies.wz_flash
    if (message) reply.clearCookie('wz_flash', { path: '/' })
    return reply.type('text/html').send(gate('Se connecter', html`
      ${message ? html`<p class="note ok" role="status">${message}</p>` : ''}
      <form method="post" class="form">
        ${field('Adresse e-mail ou téléphone', html`<input name="email" autocomplete="username" required>`)}
        ${field('Mot de passe', html`<input name="password" type="password" autocomplete="current-password" required>`)}
        ${field('Code à 6 chiffres', html`<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7">`, 'Seulement si vous avez activé la double vérification.')}
        <button class="btn">Se connecter</button>
      </form>
      ${config.signup ? html`<p>Pas encore de compte ? <a href="/inscription">Créer un compte</a></p>` : ''}
      <p class="muted">Mot de passe oublié ? Demandez un lien à l’équipe${config.supportContact ? ` : ${config.supportContact}` : ''}.</p>`))
  })

  app.post('/connexion', async (req, reply) => {
    const b = body(req)
    const login = text(b, 'email', 'Identifiant', 200).toLowerCase()
    const digits = login.replace(/\D/g, '')
    const byIp = throttle(`ip:${req.ip}:${login}`)
    const user = login.includes('@')
      ? await one(pool, 'select * from users where email = $1', login)
      : (digits.length >= 8 ? await one(pool, 'select * from users where phone = $1 or email = $2', digits, login) : await one(pool, 'select * from users where email = $1', login))
    // Même durée que le compte existe ou non.
    const good = await checkPassword(String(b.password ?? ''), user?.pass_hash ?? await dummy)
    if (!user || !good) {
      byIp.fail()
      throw new UserError('Adresse e-mail ou mot de passe incorrect.', 401)
    }
    if (user.totp_enabled) {
      const step = checkTotp(open(user.totp_secret_enc), String(b.code ?? '').replace(/\s/g, ''), user.totp_last_step)
      const fresh = step && await run(pool, 'update users set totp_last_step = $2 where id = $1 and totp_last_step < $2', user.id, step)
      if (!fresh) {
        byIp.fail()
        throw new UserError('Ce compte demande un code à 6 chiffres valable. Ouvrez votre application de codes et recommencez.', 401)
      }
    }
    byIp.clear()
    await openSession(reply, user.id)
    if (user.role === 'vendor') return reply.redirect('/vendeur')
    return reply.redirect(user.org_id ? '/app' : '/equipe')
  })

  app.post('/deconnexion', async (req, reply) => {
    await closeSession(req, reply)
    return reply.redirect('/connexion')
  })

  app.get('/inscription', async (req, reply) => {
    if (!config.signup) throw new UserError('Les inscriptions sont fermées.', 404)
    const ref = (query(req).ref ?? '').trim().toUpperCase().slice(0, 20)
    return reply.type('text/html').send(gate('Créer un compte', html`
      <form method="post" class="form">
        ${field('Nom de votre activité', html`<input name="org" required maxlength="80">`, 'Vos clients le verront sur la page de connexion.')}
        ${field('Pays', html`<select name="country" required>${options(Object.entries(countries).map(([k, c]) => [k, c.name]), 'CI')}</select>`, 'Il fixe la devise, l’heure et les moyens de paiement.')}
        ${field('Votre nom', html`<input name="name" autocomplete="name" required maxlength="80">`)}
        ${field('Adresse e-mail', html`<input name="email" type="email" autocomplete="username" required maxlength="200">`)}
        ${field('Mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, '10 caractères au moins.')}
        ${field('Code de parrainage (facultatif)', html`<input name="ref" value="${ref}" maxlength="20" class="code" placeholder="WZ-XXXXXX">`, 'Pour recevoir des jours bonus lors de votre première recharge.')}
        <button class="btn">Créer mon compte</button>
      </form>
      <p>Déjà inscrit ? <a href="/connexion">Se connecter</a></p>`))
  })

  app.post('/inscription', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    if (!config.signup) throw new UserError('Les inscriptions sont fermées.', 404)
    const b = body(req)
    const country = String(b.country)
    const def = Object.hasOwn(countries, country) ? countries[country] : undefined
    if (!def) throw new UserError('Choisissez un pays dans la liste.')
    const email = text(b, 'email', 'Adresse e-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Cette adresse e-mail n’est pas valable.')
    const refInput = text(b, 'ref', 'Code de parrainage', 20, false).toUpperCase()
    const hash = await hashPassword(checkNewPassword(String(b.password ?? '')))
    const userId = await tx(async (db) => {
      if (await one(db, 'select 1 from users where email = $1', email)) throw new UserError('Un compte existe déjà avec cette adresse. Connectez-vous.')
      const referrer = refInput ? await one(db, 'select id from orgs where upper(referral_code) = $1', refInput) : undefined
      const myCode = `WZ-${token(4).toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 6)}`
      const org = (await one(db, `insert into orgs (name, country, currency, decimals, timezone, webhook_key, paid_until, referral_code, referred_by)
        values ($1, $2, $3, $4, $5, $6, case when $7::int > 0 then current_date + $7::int end, $8, $9) returning id`,
      text(b, 'org', 'Nom de votre activité', 80), country, def.currency, def.decimals, def.timezone, token(18), config.trialDays, myCode, referrer?.id ?? null))!
      const user = (await one(db, `insert into users (org_id, email, name, pass_hash, role) values ($1, $2, $3, $4, 'owner') returning id`,
        org.id, email, text(b, 'name', 'Votre nom', 80), hash))!
      if (referrer) {
        await run(db, `insert into referrals (referrer_org_id, referred_org_id) values ($1, $2) on conflict do nothing`, referrer.id, org.id)
      }
      await log(db, org.id, email, 'Compte créé.')
      return user.id
    })
    await openSession(reply, userId)
    return reply.redirect('/app')
  })

  app.get('/mot-de-passe/:token', async (req, reply) => {
    const t = sha256((req.params as { token: string }).token)
    if (!await one(pool, 'select 1 from password_resets where token_hash = $1 and expires_at > now()', t)) throw new UserError('Ce lien n’est plus valable. Demandez-en un nouveau.', 404)
    return reply.type('text/html').send(gate('Nouveau mot de passe', html`<form method="post" class="form">
      ${field('Nouveau mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, '10 caractères au moins.')}
      <button class="btn">Enregistrer</button></form>`))
  })

  app.post('/mot-de-passe/:token', async (req, reply) => {
    const hash = await hashPassword(checkNewPassword(String(body(req).password ?? '')))
    await tx(async (db) => {
      const r = await one(db, 'delete from password_resets where token_hash = $1 and expires_at > now() returning user_id', sha256((req.params as { token: string }).token))
      if (!r) throw new UserError('Ce lien n’est plus valable. Demandez-en un nouveau.', 404)
      const u = (await one(db, 'update users set pass_hash = $2 where id = $1 returning *', r.user_id, hash))!
      await run(db, 'delete from sessions where user_id = $1', r.user_id)
      await log(db, u.org_id, u.email, 'Mot de passe changé avec un lien de l’équipe.')
    })
    flash(reply, 'Mot de passe enregistré. Connectez-vous.')
    return reply.redirect('/connexion')
  })
}
