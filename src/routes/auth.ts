import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ROLES } from '../access.ts'
import { log, notify, notifyTeam } from '../audit.ts'
import { closeSession, currentUser, newDevice, openSession, throttle } from '../auth.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { checkPassword, checkTotp, hashPassword, open, sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { html, type Raw } from '../html.ts'
import { body, text } from '../input.ts'
import { field, flash, options, shell } from '../layout.ts'
import { mailReady, sendMail } from '../mail.ts'
import { legalLinks } from './legal.ts'

const dummy = hashPassword('comparaison à temps constant')

const gate = (title: string, content: Raw) => shell(title, html`
<div class="gate"><aside><p class="brand">${config.appName}</p>
  <div class="stub"><strong>k7m4pqx</strong><span>24 heures · 500 F</span></div>
  <p>Vos tickets, vos vendeurs et votre caisse, site par site. Les tickets s’arrêtent à l’heure, même quand la plateforme est coupée.</p></aside>
<main id="main"><h1>${title}</h1>${content}${legalLinks}</main></div>`)

export function checkNewPassword(p: string): string {
  if (p.length < 10) throw new UserError('Le mot de passe doit compter au moins 10 caractères.')
  if (p.length > 200) throw new UserError('Le mot de passe est trop long.')
  return p
}

/** Vérifie l'adresse, le mot de passe et le code à 6 chiffres. Sert au site et à l'application. */
export async function signIn(req: FastifyRequest): Promise<Row> {
  const b = body(req)
  const login = text(b, 'email', 'Adresse e-mail ou téléphone', 200).toLowerCase()
  // Un téléphone se tape avec ou sans l'indicatif : on compare la fin du numéro.
  const digits = login.includes('@') ? '' : login.replace(/\D/g, '').replace(/^00/, '')
  const byIp = throttle(`ip:${req.ip}:${digits ? digits.slice(-8) : login}`)
  const list = digits.length >= 8 ? await many(pool, `select * from users where phone <> '' and phone like '%' || $1 order by id limit 3`, digits) : await many(pool, 'select * from users where email = $1', login)
  // Même durée que le compte existe ou non.
  let user: Row | undefined
  for (const u of list.length ? list : [undefined]) if (await checkPassword(String(b.password ?? ''), u?.pass_hash ?? await dummy)) user ??= u
  if (!user) {
    byIp.fail()
    throw new UserError('Identifiant ou mot de passe incorrect.', 401)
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
  return user
}

/** Prévient le gérant quand la connexion vient d'un appareil jamais vu. */
export async function greetDevice(req: FastifyRequest, reply: FastifyReply, user: Row, device?: string): Promise<void> {
  if (!await newDevice(req, reply, user.id, device)) return
  const message = `🔐 Connexion de ${user.name} depuis un nouvel appareil ou navigateur. Si ce n’est pas normal, changez son mot de passe.`
  await (user.org_id ? notify(pool, user.org_id, message, 'Nouvelle connexion à votre compte') : notifyTeam(pool, 'Nouvelle connexion à l’équipe', message))
}

export default async function (app: FastifyInstance) {
  app.get('/connexion', async (req, reply) => {
    if (await currentUser(req)) return reply.redirect('/app')
    const message = req.cookies.wz_flash
    if (message) reply.clearCookie('wz_flash', { path: '/' })
    return reply.type('text/html').send(gate('Se connecter', html`
      ${message ? html`<p class="note ok" role="status">${message}</p>` : ''}
      <form method="post" class="form">
        ${field('Adresse e-mail ou téléphone', html`<input name="email" autocomplete="username" autocapitalize="none" required>`)}
        ${field('Mot de passe', html`<input name="password" type="password" autocomplete="current-password" required>`)}
        ${field('Code à 6 chiffres', html`<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7">`, 'Seulement si vous avez activé la double vérification.')}
        <button class="btn">Se connecter</button>
      </form>
      <p>Vous vendez des tickets ? <a href="/vendeur/connexion">Espace vendeur</a></p>
      ${config.signup ? html`<p>Pas encore de compte ? <a href="/inscription">Créer un compte</a></p>` : ''}
      <p><a href="/mot-de-passe-oublie">Mot de passe oublié ?</a></p>`))
  })

  app.get('/mot-de-passe-oublie', async (_req, reply) => reply.type('text/html').send(gate('Mot de passe oublié', mailReady ? html`
      <form method="post" class="form">${field('Adresse e-mail', html`<input name="email" type="email" autocomplete="username" required maxlength="200">`, 'Celle de votre compte. Vous y recevrez un lien valable une heure.')}
      <button class="btn">Recevoir le lien</button></form><p><a href="/connexion">Revenir à la connexion</a></p>`
    : html`<p>Demandez un lien à l’équipe${config.supportContact ? ` : ${config.supportContact}` : ''}. Elle vérifiera que la demande vient bien de vous.</p><p><a href="/connexion">Revenir à la connexion</a></p>`)))

  app.post('/mot-de-passe-oublie', { config: { rateLimit: { max: 6, timeWindow: '1 hour' } } }, async (req, reply) => {
    const email = text(body(req), 'email', 'Adresse e-mail', 200).toLowerCase()
    if (mailReady) {
      const t = token()
      const u = await one(pool, `insert into password_resets (token_hash, user_id, expires_at)
        select $1, id, now() + interval '1 hour' from users u where email = $2
          and (select count(*) from password_resets r where r.user_id = u.id and expires_at > now()) < 5 returning user_id`, sha256(t), email)
      // Envoyé sans attendre : la durée de la réponse ne doit pas dire si le compte existe.
      if (u) sendMail(email, 'Votre nouveau mot de passe', `Bonjour,\n\nOuvrez ce lien pour choisir un nouveau mot de passe. Il sert une fois et expire dans une heure :\n${config.webUrl}/mot-de-passe/${t}\n\nSi vous n’avez rien demandé, ignorez ce message : votre mot de passe ne change pas.`)
        .catch((e) => console.error('E-mail de mot de passe non envoyé :', e.message))
    }
    return reply.type('text/html').send(gate('Regardez vos e-mails', html`<p>Si un compte existe avec cette adresse, un lien vient de lui être envoyé. Pensez à regarder les indésirables.</p>
      <p>Rien reçu après dix minutes ? Contactez l’équipe${config.supportContact ? ` : ${config.supportContact}` : ''}.</p><p><a href="/connexion">Revenir à la connexion</a></p>`))
  })

  app.post('/connexion', async (req, reply) => {
    const user = await signIn(req)
    await openSession(reply, user.id)
    await greetDevice(req, reply, user)
    return reply.redirect(user.org_id ? '/app' : '/equipe')
  })

  app.post('/deconnexion', async (req, reply) => {
    await closeSession(req, reply)
    return reply.redirect('/connexion')
  })

  app.get('/inscription', async (req, reply) => {
    if (!config.signup) throw new UserError('Les inscriptions sont fermées.', 404)
    return reply.type('text/html').send(gate('Créer un compte', html`
      <form method="post" class="form"><input type="hidden" name="parrain" value="${String((req.query as any).parrain ?? '').slice(0, 20)}">
        ${field('Nom de votre activité', html`<input name="org" required maxlength="80">`, 'Vos clients le verront sur la page de connexion.')}
        ${field('Pays', html`<select name="country" required>${options(Object.entries(countries).map(([k, c]) => [k, c.name]), 'CI')}</select>`, 'Il fixe la devise, l’heure et les moyens de paiement.')}
        ${field('Votre nom', html`<input name="name" autocomplete="name" required maxlength="80">`)}
        ${field('Adresse e-mail', html`<input name="email" type="email" autocomplete="username" required maxlength="200">`)}
        ${field('Mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, '10 caractères au moins.')}
        <label class="check"><input type="checkbox" name="terms" value="1" required><span>J’accepte les <a href="/conditions" target="_blank">conditions</a> et j’ai lu la page <a href="/confidentialite" target="_blank">confidentialité</a>.</span></label>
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
    if (b.terms !== '1') throw new UserError('Acceptez les conditions pour créer un compte.')
    const email = text(b, 'email', 'Adresse e-mail', 200).toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new UserError('Cette adresse e-mail n’est pas valable.')
    const hash = await hashPassword(checkNewPassword(String(b.password ?? '')))
    const userId = await tx(async (db) => {
      if (await one(db, 'select 1 from users where email = $1', email)) throw new UserError('Un compte existe déjà avec cette adresse. Connectez-vous.')
      const org = (await one(db, `insert into orgs (name, country, currency, decimals, timezone, webhook_key, terms_at, paid_until, referred_by)
        values ($1, $2, $3, $4, $5, $6, now(), case when $7::int > 0 then current_date + $7::int end, (select id from orgs where ref_code = $8 and not demo)) returning id`,
      text(b, 'org', 'Nom de votre activité', 80), country, def.currency, def.decimals, def.timezone, token(18), config.trialDays, String(b.parrain ?? '') || null))!
      const user = (await one(db, 'insert into users (org_id, email, name, pass_hash) values ($1, $2, $3, $4) returning id',
        org.id, email, text(b, 'name', 'Votre nom', 80), hash))!
      await log(db, org.id, email, 'Compte créé.')
      await notifyTeam(db, 'Nouveau compte', `🆕 Nouveau compte : « ${b.org} », ${def.name}. ${config.webUrl}/equipe/comptes/${org.id}`)
      return user.id
    })
    await openSession(reply, userId)
    await newDevice(req, reply, userId)
    return reply.redirect('/app')
  })

  const invite = async (raw: string) => {
    const i = await one(pool, 'select i.*, o.name org from user_invites i left join orgs o on o.id = i.org_id where token_hash = $1 and expires_at > now()', sha256(raw))
    if (!i) throw new UserError('Cette invitation n’est plus valable. Demandez-en une nouvelle.', 404)
    return i
  }
  app.get('/invitation/:token', async (req, reply) => {
    const i = await invite((req.params as any).token)
    return reply.type('text/html').send(gate(i.org ? `Rejoindre ${i.org}` : `Rejoindre l’équipe ${config.appName}`, html`<form method="post" class="form"><p>Votre adresse : <b>${i.email}</b>. ${i.org ? `Vos droits : ${ROLES[i.role]![0].toLowerCase()}.` : 'Cet accès ouvre l’espace équipe.'}</p>
      ${field('Votre nom', html`<input name="name" autocomplete="name" required maxlength="80">`)}${field('Choisissez un mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, '10 caractères au moins.')}
      <button class="btn">Ouvrir mon accès</button></form>`))
  })
  app.post('/invitation/:token', async (req, reply) => {
    const i = await invite((req.params as any).token)
    const b = body(req)
    const hash = await hashPassword(checkNewPassword(String(b.password ?? '')))
    const u = await tx(async (db) => {
      if (!await run(db, 'delete from user_invites where token_hash = $1', i.token_hash)) throw new UserError('Cette invitation a déjà servi.', 404)
      if (await one(db, 'select 1 from users where email = $1', i.email)) throw new UserError('Un compte existe déjà avec cette adresse.')
      const made = (await one(db, 'insert into users (org_id, email, name, pass_hash, role, router_ids, is_super) values ($1, $2, $3, $4, $5, $6, $1::bigint is null) returning id', i.org_id, i.email, text(b, 'name', 'Votre nom', 80), hash, i.role, i.router_ids))!
      await log(db, i.org_id, i.email, 'Invitation acceptée.')
      return made
    })
    await openSession(reply, u.id)
    await newDevice(req, reply, u.id)
    return reply.redirect(i.org_id ? '/app' : '/equipe')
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
      await log(db, u.org_id, u.email, 'Mot de passe changé avec un lien.')
    })
    flash(reply, 'Mot de passe enregistré. Connectez-vous.')
    return reply.redirect('/connexion')
  })
}
