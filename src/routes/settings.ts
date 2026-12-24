import { randomInt } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { ROLES } from '../access.ts'
import { ALERTS, log } from '../audit.ts'
import { requireOrg, requireTeam, throttle } from '../auth.ts'
import { closureText, MAX_CLOSURES, minutes, syncHours } from '../closures.ts'
import { config } from '../config.ts'
import { countries, phoneFor, timezones } from '../countries.ts'
import { checkPassword, checkTotp, hashPassword, newTotpSecret, open, seal, sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { money, plural, when } from '../format.ts'
import { html, raw, type Raw } from '../html.ts'
import { body, found, id, integer, query, text } from '../input.ts'
import { badge, field, flash, options, guideLink, page, pager } from '../layout.ts'
import { pushAll } from '../ops.ts'
import { providers, providersFor } from '../payments.ts'
import { telegramBot } from '../telegram.ts'
import { whatsappReady } from '../whatsapp.ts'
import { checkNewPassword } from './auth.ts'

const PAY: Record<string, string> = { pending: 'En attente', paid: 'Payé', failed: 'Refusé', abandoned: 'Abandonné', review: 'À vérifier' }

async function securityCards(user: Row, base: string): Promise<Raw> {
  let setup: Raw | string = ''
  if (!user.totp_enabled) {
    let secret = user.totp_secret_enc && open(user.totp_secret_enc)
    if (!secret) {
      secret = newTotpSecret()
      await run(pool, 'update users set totp_secret_enc = $2 where id = $1', user.id, seal(secret))
    }
    const uri = `otpauth://totp/${encodeURIComponent(`${config.appName}:${user.email}`)}?secret=${secret}&issuer=${encodeURIComponent(config.appName)}`
    setup = html`<details><summary>Activer la double vérification</summary><p>Scannez ce code avec Google Authenticator, Aegis ou une application du même type, puis tapez les 6 chiffres affichés.</p>
      <div class="qrcode">${raw(await QRCode.toString(uri, { type: 'svg', margin: 2 }))}</div><p>Ou saisissez cette clé : <code>${secret.match(/.{4}/g)!.join(' ')}</code></p>
      <form method="post" action="${base}/double" class="form">${field('Code à 6 chiffres', html`<input name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="7">`)}<button class="btn">Activer</button></form></details>`
  }
  return html`<section class="card"><h2>Double vérification ${user.totp_enabled ? badge('ok', 'Active') : badge('wait', 'Inactive')}</h2>
      ${user.totp_enabled ? html`<form method="post" action="${base}/double/arreter" class="form">${field('Mot de passe', html`<input name="password" type="password" autocomplete="current-password" required>`)}<button class="btn quiet">Désactiver</button></form>` : setup}</section>
    <form method="post" action="${base}/mot-de-passe" class="form card"><h2>Changer de mot de passe</h2>
      ${field('Mot de passe actuel', html`<input name="old" type="password" autocomplete="current-password" required>`)}
      ${field('Nouveau mot de passe', html`<input name="password" type="password" autocomplete="new-password" minlength="10" required>`, 'Vos autres appareils seront déconnectés.')}<button class="btn">Changer</button></form>`
}

/** Mot de passe et double vérification, communs aux gérants et à l'équipe. */
function securityRoutes(app: FastifyInstance, base: string, back: string) {
  app.post(`${base}/mot-de-passe`, async (req, reply) => {
    const b = body(req)
    if (!await checkPassword(String(b.old ?? ''), req.user.pass_hash)) throw new UserError('Le mot de passe actuel est incorrect.')
    await run(pool, 'update users set pass_hash = $2 where id = $1', req.user.id, await hashPassword(checkNewPassword(String(b.password ?? ''))))
    await run(pool, 'delete from sessions where user_id = $1 and token_hash <> $2', req.user.id, sha256(req.cookies.wz_session!))
    await log(pool, req.user.org_id, req.user.email, 'Mot de passe changé.')
    flash(reply, 'Mot de passe changé.')
    return reply.redirect(back)
  })
  app.post(`${base}/double`, async (req, reply) => {
    if (req.user.totp_enabled || !req.user.totp_secret_enc) return reply.redirect(back)
    const step = checkTotp(open(req.user.totp_secret_enc), String(body(req).code ?? '').replace(/\s/g, ''))
    if (!step) throw new UserError('Ce code ne correspond pas. Vérifiez l’heure de votre téléphone et réessayez.')
    await run(pool, 'update users set totp_enabled = true, totp_last_step = $2 where id = $1', req.user.id, step)
    await log(pool, req.user.org_id, req.user.email, 'Double vérification activée.')
    flash(reply, 'Double vérification activée.')
    return reply.redirect(back)
  })
  app.post(`${base}/double/arreter`, async (req, reply) => {
    if (!await checkPassword(String(body(req).password ?? ''), req.user.pass_hash)) throw new UserError('Mot de passe incorrect.')
    await run(pool, 'update users set totp_enabled = false, totp_secret_enc = null where id = $1', req.user.id)
    await log(pool, req.user.org_id, req.user.email, 'Double vérification désactivée.')
    flash(reply, 'Double vérification désactivée.')
    return reply.redirect(back)
  })
}

export async function teamSecurity(app: FastifyInstance) {
  app.addHook('preHandler', requireTeam)
  app.get('/equipe/securite', async (req, reply) => page(req, reply, 'Sécurité', await securityCards(req.user, '/equipe/securite')))
  securityRoutes(app, '/equipe/securite', '/equipe/securite')
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)
  securityRoutes(app, '/app/profil', '/app/profil')
  app.get('/app/profil', async (req, reply) => page(req, reply, 'Mon accès', html`<p>${req.user.name}, ${req.user.email}. Droits : ${ROLES[req.user.role]![0].toLowerCase()}.</p>${req.org.demo ? '' : html`
      <form method="post" class="form card">${field('Nom', html`<input name="name" value="${req.user.name}" required maxlength="80">`)}
        ${field('Téléphone', html`<input name="phone" type="tel" value="${req.user.phone ? `+${req.user.phone}` : ''}">`, 'Facultatif : pour vous connecter avec votre numéro au lieu de votre adresse.')}
        ${field('Apparence', html`<select name="theme">${options([['auto', 'Comme mon appareil'], ['light', 'Claire'], ['dark', 'Sombre']], req.user.theme)}</select>`)}<button class="btn">Enregistrer</button></form>
      ${await securityCards(req.user, '/app/profil')}`}`))
  app.post('/app/profil', async (req, reply) => {
    const b = body(req)
    const typed = text(b, 'phone', 'Téléphone', 30, false)
    const phone = typed ? phoneFor(req.org.country, typed) : ''
    if (phone === null) throw new UserError('Ce numéro de téléphone n’est pas valable. Ajoutez l’indicatif du pays.')
    const theme = String(b.theme)
    if (!['auto', 'light', 'dark'].includes(theme)) throw new UserError('Choisissez une apparence dans la liste.')
    if (phone && await one(pool, 'select 1 from users where phone = $1 and id <> $2', phone, req.user.id)) throw new UserError('Ce numéro sert déjà à un autre accès.')
    await run(pool, 'update users set name = $2, phone = $3, theme = $4 where id = $1', req.user.id, text(b, 'name', 'Nom', 80), phone, theme)
    flash(reply, 'Mon accès enregistré.')
    return reply.redirect('/app/profil')
  })

  app.get('/app/reglages', async (req, reply) => {
    const o = req.org
    const def = countries[o.country]
    const bot = await telegramBot()
    let code = o.telegram_link_code
    if (bot && !o.telegram_chat_id && !code) {
      code = token(18)
      await run(pool, 'update orgs set telegram_link_code = $2 where id = $1', o.id, code)
    }
    const plans = await many(pool, 'select id, name from plans where org_id = $1 and archived_at is null order by price', o.id)
    const old = (await one(pool, `select count(*) n from routers where org_id = $1 and deleted_at is null and token_hash is not null and agent < 3`, o.id))!.n
    return page(req, reply, 'Réglages', html`
      <p class="pills"><a class="pill" href="#alertes">Alertes</a><a class="pill" href="#fermetures">Fermetures</a><a class="pill" href="#coupures">Coupures</a><a class="pill" href="#fidelite">Fidélité</a><a class="pill" href="#donnees">Vos données</a><a class="pill" href="#regles">Règles</a></p>
      <form method="post" class="form card"><h2>Votre activité</h2>
        ${field('Nom', html`<input name="name" value="${o.name}" required maxlength="80">`, 'Affiché aux clients et sur les tickets.')}
        ${field('Téléphone pour les clients', html`<input name="phone" type="tel" value="${o.phone ? `+${o.phone}` : ''}">`, 'Affiché sur la page de connexion.')}
        ${field('Message aux clients', html`<textarea name="message" maxlength="300" rows="3">${o.portal_message}</textarea>`, 'Par exemple où acheter un ticket.')}
        ${field('Fuseau horaire', html`<select name="timezone">${options(timezones.map((z) => [z, z.replaceAll('_', ' ')]), o.timezone)}</select>`)}
        <button class="btn">Enregistrer</button><p class="muted">Pays : ${def?.name}. Devise : ${o.currency}. Ils sont fixés à la création du compte.</p></form>
      <section class="card" id="alertes"><h2>Alertes Telegram ${o.telegram_chat_id ? badge('ok', 'Reliées') : ''}</h2>
        ${!bot ? html`<p>Les alertes ne sont pas encore configurées sur cette plateforme.</p>` : o.telegram_chat_id ? html`<p>Vous êtes prévenu quand un routeur tombe, revient, ou quand un ticket est vendu en ligne.</p><div class="btns"><form method="post" action="/app/reglages/telegram/essai"><button class="btn quiet">Envoyer un essai</button></form><form method="post" action="/app/reglages/telegram/arreter"><button class="btn quiet">Arrêter les alertes</button></form></div>`
          : html`<p>Ouvrez ce lien sur votre téléphone, puis touchez Démarrer.</p><a class="btn" href="https://t.me/${bot}?start=${code}">Relier Telegram</a>`}
        ${whatsappReady ? html`<h2 id="whatsapp">Alertes WhatsApp ${o.whatsapp ? badge('ok', `+${o.whatsapp}`) : badge('off', 'Inactives')}</h2>${o.whatsapp ? html`<form method="post" action="/app/reglages/whatsapp/arreter"><button class="btn quiet">Arrêter sur WhatsApp</button></form>`
          : o.whatsapp_pending && o.whatsapp_code_until > new Date() ? html`<form method="post" action="/app/reglages/whatsapp/confirmer" class="form">${field('Code reçu sur WhatsApp', html`<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>`, `Envoyé au +${o.whatsapp_pending}. Il est valable 15 minutes.`)}<button class="btn">Confirmer</button></form>`
          : html`<form method="post" action="/app/reglages/whatsapp" class="form">${field('Numéro WhatsApp', html`<input name="phone" type="tel" value="${o.phone ? `+${o.phone}` : ''}" required>`, 'Un code de vérification y sera envoyé.')}<label class="check"><input type="checkbox" name="agree" value="1" required><span>J’accepte de recevoir ces alertes sur ce numéro</span></label><button class="btn">Recevoir le code</button></form>`}` : ''}
        <details><summary>Choisir les alertes envoyées</summary><form method="post" action="/app/reglages/alertes" class="form">${Object.entries(ALERTS).map(([k, label]) => html`<label class="check"><input type="checkbox" name="on" value="${k}" ${o.muted.includes(k) ? '' : raw('checked')}><span>${label}</span></label>`)}
          <p class="muted">Une alerte décochée reste visible dans la page Alertes. Les messages sur votre abonnement et votre sécurité partent toujours.</p><button class="btn quiet">Enregistrer</button></form></details></section>
      <section class="card" id="fermetures"><h2>Fermetures du Wi-Fi</h2><p>Chaque jour, pendant ces heures, vos routeurs coupent les clients et refusent les connexions, même sans internet. Un ticket jamais utilisé reste neuf. Un ticket déjà commencé garde sa date de fin.</p>
        ${old ? html`<p class="note wait">${plural(old, 'routeur a', 'routeurs ont')} des scripts anciens et ne ${old > 1 ? 'fermeront' : 'fermera'} pas. <a href="/app/routeurs">Reliez-${old > 1 ? 'les' : 'le'} à nouveau</a>.</p>` : ''}
        ${o.closures.length ? html`<ul class="rows">${o.closures.map((c: Row, i: number) => html`<li><div><b>De ${c.from} à ${c.to}</b><small>${c.label}</small></div><form method="post" action="/app/reglages/fermetures/retirer"><input type="hidden" name="n" value="${i}"><input type="hidden" name="from" value="${c.from}"><button class="btn quiet small">Retirer</button></form></li>`)}</ul>` : ''}
        ${o.closures.length < MAX_CLOSURES ? html`<form method="post" action="/app/reglages/fermetures" class="filters"><label>De <input type="time" name="from" required></label><label>à <input type="time" name="to" required></label><input name="label" maxlength="60" placeholder="Nuit" aria-label="Nom"><button class="btn quiet">Ajouter</button></form>` : ''}</section>
      <form method="post" action="/app/reglages/coupures" class="form card" id="coupures"><h2>Temps rendu après une coupure</h2><p>Quand un routeur revient en ligne, les tickets en cours pendant la coupure sont prolongés d’autant.</p>
        ${field('Rendre le temps', html`<select name="credit">${options([['', 'Seulement quand je le demande'], ['5', 'Dès 5 minutes de coupure'], ['15', 'Dès 15 minutes'], ['30', 'Dès 30 minutes'], ['60', 'Dès 1 heure'], ['180', 'Dès 3 heures']], o.credit_min ?? '')}</select>`, 'La plateforme voit seulement que le routeur ne répond plus. Elle ne sait pas si un client était connecté à cet instant.')}
        <button class="btn">Enregistrer</button></form>
      <form method="post" action="/app/reglages/fidelite" class="form card" id="fidelite"><h2>Fidélité ${o.loyalty_every ? badge('ok', 'Active') : badge('off', 'Inactive')}</h2><p>Offrez un ticket aux clients qui achètent souvent en ligne depuis le même appareil. Son code s’affiche avec celui de l’achat.</p>
        ${field('Ticket offert', html`<select name="plan">${options([['', 'Aucun : fidélité arrêtée'], ...plans.map((p) => [p.id, p.name] as [number, string])], o.loyalty_every ? o.loyalty_plan_id : '')}</select>`)}
        ${field('Tous les combien d’achats', html`<input name="every" type="number" min="2" max="50" value="${o.loyalty_every ?? 5}" required>`, 'Un changement remet les compteurs à zéro.')}<button class="btn">Enregistrer</button></form>
      <p>Votre mot de passe et la double vérification sont dans <a href="/app/profil">Mon accès</a>. Pour donner un accès à quelqu’un d’autre, ouvrez <a href="/app/associes">Associés</a>.</p>
      <section class="card" id="donnees"><h2>Vos données</h2><p>Un classeur Excel avec tout le compte : ventes, tickets, clients, vendeurs, versements, forfaits, routeurs et journal. Il contient des codes encore valables et des numéros de téléphone : gardez-le en lieu sûr.</p><a class="btn quiet" href="/app/export">Télécharger mes données</a></section>
      <section class="card" id="regles"><h2>Règles : ${def?.name}</h2>${def?.rules ? html`<ul>${def.rules.map((r) => html`<li>${r}</li>`)}</ul><p class="muted">Information générale relevée en décembre 2026, à confirmer auprès de l’${def.regulator}. Ce n’est pas un avis juridique.</p>` : html`<p>Les règles de ce pays n’ont pas été étudiées. Renseignez-vous auprès du régulateur des télécoms avant de vendre au public.</p>`}</section>`)
  })
  app.post('/app/reglages', async (req, reply) => {
    const b = body(req)
    const typed = text(b, 'phone', 'Téléphone', 30, false)
    const phone = typed ? phoneFor(req.org.country, typed) : ''
    if (phone === null) throw new UserError('Ce numéro de téléphone n’est pas valable. Ajoutez l’indicatif du pays.')
    if (!timezones.includes(String(b.timezone))) throw new UserError('Choisissez un fuseau horaire dans la liste.')
    await run(pool, 'update orgs set name = $2, phone = $3, portal_message = $4, timezone = $5 where id = $1', req.org.id, text(b, 'name', 'Nom', 80), phone, text(b, 'message', 'Message', 300, false), b.timezone)
    await pushAll(pool, req.org.id, 'L|')
    await log(pool, req.org.id, req.user.email, 'Réglages de l’activité modifiés.')
    flash(reply, 'Réglages enregistrés. Les pages de connexion se mettent à jour dans la minute.')
    return reply.redirect('/app/reglages')
  })
  app.post('/app/reglages/alertes', async (req, reply) => {
    const on = [body(req).on ?? []].flat()
    await run(pool, 'update orgs set muted = $2 where id = $1', req.org.id, Object.keys(ALERTS).filter((k) => !on.includes(k)))
    await log(pool, req.org.id, req.user.email, 'Choix des alertes modifié.')
    flash(reply, 'Choix des alertes enregistré.')
    return reply.redirect('/app/reglages#alertes')
  })
  /** Modifie les fermetures, puis prévient les routeurs et les pages de connexion. */
  const close = (req: FastifyRequest, change: (list: Row[]) => Row[]) => tx(async (db) => {
    const list = change((await one(db, 'select closures from orgs where id = $1 for update', req.org.id))!.closures)
    await run(db, 'update orgs set closures = $2 where id = $1', req.org.id, JSON.stringify(list))
    await syncHours(db, req.org.id)
    await pushAll(db, req.org.id, 'L|')
    await log(db, req.org.id, req.user.email, list.length ? `Wi-Fi fermé chaque jour ${closureText({ closures: list })}.` : 'Plus aucune fermeture du Wi-Fi.')
  })
  app.post('/app/reglages/fermetures', async (req, reply) => {
    const b = body(req)
    const c = { label: text(b, 'label', 'Nom', 60, false), from: text(b, 'from', 'Début', 5), to: text(b, 'to', 'Fin', 5) }
    if (minutes(c.from) < 0 || minutes(c.to) < 0 || c.from === c.to) throw new UserError('Choisissez une heure de début et une heure de fin différentes.')
    await close(req, (list) => {
      if (list.length >= MAX_CLOSURES) throw new UserError(`${MAX_CLOSURES} fermetures au plus. Retirez-en une d’abord.`)
      return [...list, c]
    })
    flash(reply, `Le Wi-Fi fermera chaque jour de ${c.from} à ${c.to}. Vos routeurs l’appliquent dans la minute.`)
    return reply.redirect('/app/reglages#fermetures')
  })
  app.post('/app/reglages/fermetures/retirer', async (req, reply) => {
    const b = body(req)
    await close(req, (list) => list.filter((c, i) => !(i === Number(b.n) && c.from === b.from)))
    flash(reply, 'Fermeture retirée.')
    return reply.redirect('/app/reglages#fermetures')
  })
  app.post('/app/reglages/fidelite', async (req, reply) => {
    const b = body(req)
    const plan = b.plan ? found(await one(pool, 'select id, name from plans where id = $1 and org_id = $2 and archived_at is null', id(b.plan), req.org.id)) : null
    const every = plan ? integer(b, 'every', 'Tous les combien d’achats', 2, 50) : null
    if (every !== req.org.loyalty_every || (plan?.id ?? null) !== req.org.loyalty_plan_id) {
      await run(pool, 'update orgs set loyalty_every = $2, loyalty_plan_id = $3, loyalty_since = now() where id = $1', req.org.id, every, plan?.id ?? null)
      await log(pool, req.org.id, req.user.email, plan ? `Fidélité : un ticket « ${plan.name} » offert tous les ${every} achats en ligne.` : 'Fidélité arrêtée.')
    }
    flash(reply, plan ? 'Fidélité enregistrée.' : 'Fidélité arrêtée.')
    return reply.redirect('/app/reglages#fidelite')
  })
  app.post('/app/reglages/coupures', async (req, reply) => {
    const v = String(body(req).credit ?? '')
    if (!['', '5', '15', '30', '60', '180'].includes(v)) throw new UserError('Choisissez une durée dans la liste.')
    await run(pool, 'update orgs set credit_min = $2 where id = $1', req.org.id, v ? Number(v) : null)
    await log(pool, req.org.id, req.user.email, v ? `Temps rendu automatiquement dès ${v} minutes de coupure.` : 'Temps rendu seulement à la demande.')
    flash(reply, 'Réglage enregistré.')
    return reply.redirect('/app/reglages')
  })
  app.post('/app/reglages/telegram/essai', async (req, reply) => {
    await run(pool, 'insert into outbox (chat_id, text) select telegram_chat_id, $2 from orgs where id = $1 and telegram_chat_id is not null', req.org.id, `Essai réussi : les alertes de « ${req.org.name} » arrivent ici.`)
    flash(reply, 'Message d’essai envoyé.')
    return reply.redirect('/app/reglages')
  })
  app.post('/app/reglages/whatsapp', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req, reply) => {
    if (!whatsappReady) throw new UserError('Les alertes WhatsApp ne sont pas réglées sur cette plateforme.')
    const b = body(req)
    if (b.agree !== '1') throw new UserError('Cochez la case pour accepter de recevoir ces alertes.')
    const phone = phoneFor(req.org.country, text(b, 'phone', 'Numéro WhatsApp', 30))
    if (!phone) throw new UserError('Ce numéro de téléphone n’est pas valable. Ajoutez l’indicatif du pays.')
    const code = String(randomInt(1e6)).padStart(6, '0')
    await tx(async (db) => {
      await run(db, `update orgs set whatsapp_pending = $2, whatsapp_code = $3, whatsapp_code_until = now() + interval '15 minutes' where id = $1`, req.org.id, phone, sha256(`${req.org.id}:${code}`))
      await run(db, 'insert into outbox (whatsapp, text) values ($1, $2)', phone, `Votre code pour recevoir les alertes de « ${req.org.name} » : ${code}. Si vous n’avez rien demandé, ignorez ce message.`)
    })
    flash(reply, 'Code envoyé sur WhatsApp.')
    return reply.redirect('/app/reglages#alertes')
  })
  app.post('/app/reglages/whatsapp/confirmer', async (req, reply) => {
    const limit = throttle(`whatsapp:${req.org.id}`)
    const o = req.org
    if (!o.whatsapp_pending || !(o.whatsapp_code_until > new Date()) || sha256(`${o.id}:${String(body(req).code ?? '').trim()}`) !== o.whatsapp_code) {
      limit.fail()
      throw new UserError('Ce code est faux ou trop ancien.')
    }
    limit.clear()
    await run(pool, `update orgs set whatsapp = whatsapp_pending, whatsapp_pending = '', whatsapp_code = '', whatsapp_code_until = null where id = $1`, o.id)
    await log(pool, o.id, req.user.email, `Alertes WhatsApp reliées au +${o.whatsapp_pending}.`)
    flash(reply, 'Les alertes arriveront aussi sur WhatsApp.')
    return reply.redirect('/app/reglages#alertes')
  })
  app.post('/app/reglages/whatsapp/arreter', async (req, reply) => {
    await run(pool, `update orgs set whatsapp = '' where id = $1`, req.org.id)
    await log(pool, req.org.id, req.user.email, 'Alertes WhatsApp arrêtées.')
    flash(reply, 'Alertes WhatsApp arrêtées.')
    return reply.redirect('/app/reglages#alertes')
  })
  app.post('/app/reglages/telegram/arreter', async (req, reply) => {
    await run(pool, 'update orgs set telegram_chat_id = null where id = $1', req.org.id)
    await log(pool, req.org.id, req.user.email, 'Alertes Telegram arrêtées.')
    flash(reply, 'Alertes arrêtées.')
    return reply.redirect('/app/reglages')
  })

  // Vente en ligne
  app.get('/app/en-ligne', async (req, reply) => {
    const o = req.org
    const names = providersFor(o.country)
    const pageNo = Math.max(1, Number(query(req).page) || 1)
    const [accounts, list] = await Promise.all([
      many(pool, 'select * from pay_accounts where org_id = $1', o.id),
      many(pool, `select p.*, pl.name plan, r.name router, r.timezone, t.code from payments p join plans pl on pl.id = p.plan_id join routers r on r.id = p.router_id left join tickets t on t.payment_id = p.id
        where p.org_id = $1 order by p.created_at desc limit 51 offset $2`, o.id, (pageNo - 1) * 50),
    ])
    const card = (name: string) => {
      const a = accounts.find((x) => x.provider === name)
      return html`<details class="card" ${a || names.length === 1 ? raw('open') : ''}><summary>${providers[name]!.name} ${a?.enabled ? badge('ok', a.pay_live ? 'Ouvert' : 'Ouvert en mode essai') : badge('off', 'Fermé')}</summary>
        <form method="post" class="form"><input type="hidden" name="provider" value="${name}">
        ${field('Mode', html`<select name="live">${options([['0', 'Essai, aucun argent réel'], ['1', 'Réel']], a?.pay_live ? '1' : '0')}</select>`)}
        ${field(name === 'pawapay' ? 'Clé API' : 'Clé secrète', html`<input name="token" type="password" autocomplete="off" placeholder="${a?.pay_token_enc ? 'Déjà enregistrée. Laissez vide pour la garder.' : ''}">`, 'Créée dans le tableau de bord du prestataire, dans le même mode. Elle est enregistrée chiffrée.')}
        ${field('Nom affiché au client', html`<input name="label" maxlength="60" value="${a?.label ?? ''}" placeholder="Orange Money, MTN, Moov">`, 'Utile si vous ouvrez plusieurs prestataires : citez les opérateurs acceptés par celui-ci.')}
        <label class="check"><input type="checkbox" name="enabled" value="1" ${a?.enabled ? raw('checked') : ''}><span>Ouvrir la vente en ligne avec ${providers[name]!.name}</span></label>
        <button class="btn">Vérifier et enregistrer</button></form></details>`
    }
    return page(req, reply, 'Vente en ligne', html`${guideLink('en-ligne')}
      <p>Vos clients paient par Mobile Money depuis la page de connexion et reçoivent leur code aussitôt. <b>L’argent arrive directement sur votre compte marchand</b> : ${config.appName} ne le touche jamais et ne prend aucune commission. Seuls les frais de votre prestataire s’appliquent.</p>
      ${names.length ? html`${names.map(card)}<section class="card">${field('Adresse de notification', html`<input readonly class="code" value="${config.publicUrl}/notifications/${o.webhook_key}">`, 'La même pour tous. À recopier dans le tableau de bord de chaque prestataire (« webhook » ou « callback »). Sans elle, un paiement est tout de même vérifié, un peu plus tard.')}</section>`
        : html`<section class="card"><h2>Pas encore disponible : ${countries[o.country]?.name}</h2><p>Aucun prestataire de paiement n’est branché pour ce pays. Les tickets imprimés et les vendeurs fonctionnent normalement.</p></section>`}
      ${list.length ? html`<section class="card"><h2>Paiements</h2><div class="scroll"><table><thead><tr><th>Date</th><th>Forfait</th><th>Routeur</th><th>Prestataire</th><th>État</th><th>Ticket</th><th class="n">Montant</th></tr></thead><tbody>
        ${list.slice(0, 50).map((p) => html`<tr><td>${when(p.created_at, p.timezone)}</td><td>${p.plan}</td><td>${p.router}</td><td>${providers[p.provider]?.name ?? p.provider}</td><td>${badge(p.status === 'paid' ? 'ok' : p.status === 'review' ? 'bad' : p.status === 'pending' ? 'wait' : 'off', PAY[p.status]!)}${p.live ? '' : html` <small>essai</small>`}${p.detail ? html`<br><small>${p.detail}</small>` : ''}</td><td class="code">${p.code}</td><td class="n">${money(p.amount, o as any)}</td></tr>`)}</tbody></table></div></section>${pager(new URLSearchParams(), pageNo, list.length > 50)}` : ''}`)
  })
  app.post('/app/en-ligne', async (req, reply) => {
    const b = body(req)
    const name = String(b.provider)
    if (!providersFor(req.org.country).includes(name)) throw new UserError('Choisissez un prestataire dans la liste.')
    const live = b.live === '1'
    const enabled = b.enabled === '1'
    const typed = text(b, 'token', 'Clé', 2000, false)
    const known = await one(pool, 'select * from pay_accounts where org_id = $1 and provider = $2', req.org.id, name)
    const secret = typed || (known?.pay_live === live && known.pay_token_enc ? open(known.pay_token_enc) : '')
    if (!secret && name !== 'demo') throw new UserError('Collez la clé de votre prestataire. Une clé d’essai ne marche pas en mode réel, et inversement.')
    if (!await providers[name]!.verify({ token: secret, live }).catch(() => { throw new UserError('Le prestataire ne répond pas. Réessayez dans un instant.', 502) })) {
      throw new UserError('Le prestataire refuse cette clé. Vérifiez qu’elle correspond bien au mode choisi.')
    }
    if (enabled && await one(pool, 'select 1 from pay_accounts where org_id = $1 and provider <> $2 and enabled and pay_live <> $3', req.org.id, name, live)) {
      throw new UserError('Un autre prestataire est ouvert dans l’autre mode. Un client ne doit pas voir un mode essai à côté d’un vrai paiement : fermez-le d’abord.')
    }
    await run(pool, `insert into pay_accounts (org_id, provider, pay_live, pay_token_enc, label, enabled) values ($1, $2, $3, $4, $5, $6)
      on conflict (org_id, provider) do update set pay_live = excluded.pay_live, pay_token_enc = excluded.pay_token_enc, label = excluded.label, enabled = excluded.enabled`,
    req.org.id, name, live, secret ? seal(secret) : null, text(b, 'label', 'Nom affiché au client', 60, false), enabled)
    await log(pool, req.org.id, req.user.email, `Vente en ligne ${enabled ? 'ouverte' : 'fermée'} : ${providers[name]!.name}, mode ${live ? 'réel' : 'essai'}.`)
    flash(reply, `${providers[name]!.name} : ${enabled ? 'la vente en ligne est ouverte.' : 'réglages enregistrés, vente fermée.'}`)
    return reply.redirect('/app/en-ligne')
  })

  app.get('/app/journal', async (req: FastifyRequest, reply) => {
    const q = query(req)
    const pageNo = Math.max(1, Number(q.page) || 1)
    const search = (q.q ?? '').trim().slice(0, 60)
    const date = (d?: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(d!)) ? d! : null)
    const [list, authors] = await Promise.all([
      many(pool, `select * from audit where org_id = $1 and ($3 = '' or what ilike '%' || $3 || '%') and ($4 = '' or author = $4)
        and ($5::date is null or (at at time zone $7)::date >= $5::date) and ($6::date is null or (at at time zone $7)::date <= $6::date) order by id desc limit 51 offset $2`,
      req.org.id, (pageNo - 1) * 50, search.replace(/[%_\\]/g, '\\$&'), q.auteur ?? '', date(q.du), date(q.au), req.org.timezone),
      many(pool, 'select distinct author from audit where org_id = $1 order by author limit 100', req.org.id),
    ])
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])
    return page(req, reply, 'Journal', html`<p>Tout ce qui a été fait sur votre compte. Rien ne peut y être modifié ni effacé.</p>
      <form class="filters" method="get"><input name="q" type="search" value="${search}" placeholder="Chercher un mot" aria-label="Chercher un mot"><select name="auteur" aria-label="Auteur">${options([['', 'Tout le monde'], ...authors.map((a) => [a.author, a.author] as [string, string])], q.auteur)}</select>
        <label>Du <input type="date" name="du" value="${date(q.du) ?? ''}"></label><label>au <input type="date" name="au" value="${date(q.au) ?? ''}"></label><button class="btn quiet">Filtrer</button></form>
      ${list.length ? html`<section class="card"><ul class="rows">${list.slice(0, 50).map((a) => html`<li><div>${a.what}<small>${a.author}</small></div><small>${when(a.at, req.org.timezone)}</small></li>`)}</ul></section>` : html`<p>Rien ne correspond.</p>`}${pager(params, pageNo, list.length > 50)}`)
  })
}
