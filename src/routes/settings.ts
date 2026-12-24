import type { FastifyInstance, FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import { log } from '../audit.ts'
import { requireOrg, requireTeam } from '../auth.ts'
import { config } from '../config.ts'
import { countries, phoneFor, timezones } from '../countries.ts'
import { checkPassword, checkTotp, hashPassword, newTotpSecret, open, seal, sha256, token } from '../crypto.ts'
import { many, one, pool, run, tx, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { money, when } from '../format.ts'
import { html, raw, type Raw } from '../html.ts'
import { amount, body, id, integer, query, text } from '../input.ts'
import { badge, field, flash, guideLink, options, page, pager } from '../layout.ts'
import { pushAll } from '../ops.ts'
import { PLATFORM_COMMISSION_PCT, platformBalance, providers, providersFor } from '../payments.ts'
import { telegramBot } from '../telegram.ts'
import { checkNewPassword } from './auth.ts'
import { applyCreditRecharge } from './credit.ts'

const PAY: Record<string, string> = { pending: 'En attente', paid: 'Payé', failed: 'Refusé', abandoned: 'Abandonné', review: 'À vérifier' }
const PAYOUT_STATUS: Record<string, [string, 'ok' | 'wait' | 'bad' | 'off']> = {
  pending: ['En attente', 'wait'],
  paid: ['Versé', 'ok'],
  rejected: ['Refusé', 'bad'],
  applied_to_credit: ['Converti en crédit', 'ok'],
}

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
  return html`<section class="card" id="securite"><h2>Double vérification ${user.totp_enabled ? badge('ok', 'Active') : badge('wait', 'Inactive')}</h2>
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
  securityRoutes(app, '/app/reglages', '/app/reglages')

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
    const prefs = (o.notif_prefs ?? {}) as Record<string, boolean>
    const outages = (Array.isArray(o.outage_schedule) ? o.outage_schedule : []) as Row[]

    return page(req, reply, 'Réglages', html`
      <div class="two">
        <form method="post" class="form card" id="activite"><h2>Votre activité</h2>
          ${field('Nom', html`<input name="name" value="${o.name}" required maxlength="80">`, 'Affiché aux clients et sur les tickets.')}
          ${field('Téléphone pour les clients', html`<input name="phone" type="tel" value="${o.phone ? `+${o.phone}` : ''}">`, 'Affiché sur la page de connexion.')}
          ${field('Message aux clients', html`<textarea name="message" maxlength="300" rows="3">${o.portal_message}</textarea>`, 'Par exemple où acheter un ticket.')}
          ${field('Fuseau horaire', html`<select name="timezone">${options(timezones.map((z) => [z, z.replaceAll('_', ' ')]), o.timezone)}</select>`)}
          <button class="btn">Enregistrer</button><p class="muted">Pays : ${def?.name} · Devise : ${o.currency}.</p></form>

        <div>
          <form method="post" action="/app/reglages/profil" class="form card" id="profil">
            <h2>Profil</h2>
            ${field('Nom et prénom', html`<input name="name" value="${req.user.name}" required maxlength="80">`)}
            ${field('Téléphone', html`<input name="phone" type="tel" value="${req.user.phone ? `+${req.user.phone}` : ''}">`, 'Permet aussi la connexion par numéro.')}
            <button class="btn quiet">Enregistrer le profil</button>
          </form>
          ${await securityCards(req.user, '/app/reglages')}
        </div>
      </div>

      <details class="card fold" id="apparence">
        <summary>Apparence</summary>
        <form method="post" action="/app/reglages/apparence" class="form fold-body">
          ${field('Thème de l’interface', html`<select name="theme">${options([['auto', 'Automatique (selon l’appareil)'], ['light', 'Clair'], ['dark', 'Sombre']], o.theme ?? 'auto')}</select>`)}
          <button class="btn quiet">Appliquer le thème</button>
        </form>
      </details>

      <details class="card fold" id="notifications">
        <summary>Alertes et Telegram ${o.telegram_chat_id ? badge('ok', 'Reliées') : ''}</summary>
        <div class="fold-body">
          ${!bot ? html`<p class="muted">Les alertes Telegram ne sont pas configurées sur ce serveur, mais vos notifications restent visibles dans l’application.</p>` : o.telegram_chat_id ? html`<p>Vous êtes prévenu quand un routeur tombe, revient, ou quand un ticket est vendu en ligne.</p><div class="btns" style="margin-bottom:14px"><form method="post" action="/app/reglages/telegram/essai"><button class="btn quiet">Envoyer un essai</button></form><form method="post" action="/app/reglages/telegram/arreter"><button class="btn quiet">Arrêter les alertes</button></form></div>`
            : html`<p>Ouvrez ce lien sur votre téléphone, puis touchez Démarrer.</p><a class="btn" style="margin-bottom:14px" href="https://t.me/${bot}?start=${code}">Relier Telegram</a>`}
          <form method="post" action="/app/reglages/notifications" class="form">
            <label class="check"><input type="checkbox" name="offline" value="1" ${prefs.offline !== false ? raw('checked') : ''}><span>Routeur hors ligne</span></label>
            <label class="check"><input type="checkbox" name="online" value="1" ${prefs.online !== false ? raw('checked') : ''}><span>Routeur de nouveau en ligne</span></label>
            <label class="check"><input type="checkbox" name="restart" value="1" ${prefs.restart !== false ? raw('checked') : ''}><span>Redémarrages répétés</span></label>
            <label class="check"><input type="checkbox" name="sale" value="1" ${prefs.sale !== false ? raw('checked') : ''}><span>Ventes en ligne</span></label>
            <label class="check"><input type="checkbox" name="low_stock" value="1" ${prefs.low_stock !== false ? raw('checked') : ''}><span>Stock de tickets bas</span></label>
            <button class="btn quiet">Enregistrer mes préférences</button>
          </form>
        </div>
      </details>

      <details class="card fold" id="coupures">
        <summary>Coupures programmées</summary>
        <form method="post" action="/app/reglages/coupures" class="form fold-body">
          <p class="muted">Planifiez des plages horaires durant lesquelles le Wi-Fi est coupé.</p>
          ${outages.length ? html`<ul class="rows" style="margin-bottom:8px">${outages.map((s) => html`<li><span><b>${s.label}</b> · ${s.from} → ${s.to}</span></li>`)}</ul>` : ''}
          <div class="pair">
            <label>Libellé<input name="label" maxlength="60" placeholder="Fermeture nuit"></label>
            <label>Horaires<input name="range" maxlength="20" placeholder="02:00-06:00"></label>
          </div>
          <label class="check"><input type="checkbox" name="clear" value="1"><span>Effacer toutes les plages enregistrées</span></label>
          <button class="btn quiet">Enregistrer les coupures</button>
        </form>
      </details>

      <details class="card fold" id="fidelite">
        <summary>Programme de fidélité ${o.loyalty_enabled ? badge('ok', 'Actif') : ''}</summary>
        <form method="post" action="/app/reglages/fidelite" class="form fold-body">
          <p class="muted">Récompensez les clients réguliers qui achètent en ligne depuis le même téléphone.</p>
          <label class="check"><input type="checkbox" name="enabled" value="1" ${o.loyalty_enabled ? raw('checked') : ''}><span>Activer la fidélité</span></label>
          ${field('Récompense tous les… (achats payés)', html`<input name="every" type="number" min="2" max="50" value="${o.loyalty_every ?? 5}">`)}
          ${field('Forfait offert', html`<select name="plan_id">${options([['', 'Aucun'], ...plans.map((p) => [p.id, p.name] as [number, string])], o.loyalty_plan_id ?? '')}</select>`)}
          <button class="btn quiet">Enregistrer la fidélité</button>
        </form>
      </details>

      <details class="card fold" id="regles">
        <summary>Règles : ${def?.name}</summary>
        <div class="fold-body">${def?.rules ? html`<ul>${def.rules.map((r) => html`<li>${r}</li>`)}</ul><p class="muted">Information générale relevée en décembre 2026, à confirmer auprès de l’${def.regulator}. Ce n’est pas un avis juridique.</p>` : html`<p>Les règles de ce pays n’ont pas été étudiées. Renseignez-vous auprès du régulateur des télécoms avant de vendre au public.</p>`}</div>
      </details>`)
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

  app.post('/app/reglages/profil', async (req, reply) => {
    const b = body(req)
    const name = text(b, 'name', 'Nom', 80)
    const phone = text(b, 'phone', 'Téléphone', 30, false).replace(/\D/g, '')
    if (phone && await one(pool, 'select 1 from users where phone = $1 and id <> $2', phone, req.user.id)) {
      throw new UserError('Ce numéro de téléphone est déjà utilisé par un autre compte.')
    }
    await run(pool, 'update users set name = $2, phone = $3 where id = $1', req.user.id, name, phone)
    await log(pool, req.org.id, req.user.email, 'Profil mis à jour.')
    flash(reply, 'Profil enregistré.')
    return reply.redirect('/app/reglages#profil')
  })

  app.post('/app/reglages/apparence', async (req, reply) => {
    const theme = ['auto', 'light', 'dark'].includes(String(body(req).theme)) ? String(body(req).theme) : 'auto'
    await run(pool, 'update orgs set theme = $2 where id = $1', req.org.id, theme)
    flash(reply, 'Apparence enregistrée.')
    return reply.redirect('/app/reglages#apparence')
  })

  app.post('/app/reglages/notifications', async (req, reply) => {
    const b = body(req)
    const prefs = {
      offline: b.offline === '1',
      online: b.online === '1',
      restart: b.restart === '1',
      sale: b.sale === '1',
      low_stock: b.low_stock === '1',
    }
    await run(pool, 'update orgs set notif_prefs = $2::jsonb where id = $1', req.org.id, JSON.stringify(prefs))
    await log(pool, req.org.id, req.user.email, 'Préférences de notifications mises à jour.')
    flash(reply, 'Préférences de notifications enregistrées.')
    return reply.redirect('/app/reglages#notifications')
  })

  app.post('/app/reglages/coupures', async (req, reply) => {
    const b = body(req)
    let schedule: Row[] = Array.isArray(req.org.outage_schedule) ? [...req.org.outage_schedule] : []
    if (b.clear === '1') schedule = []
    else {
      const label = text(b, 'label', 'Libellé', 60, false)
      const range = text(b, 'range', 'Horaires', 20, false)
      const m = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(range)
      if (label && m) schedule.push({ label, from: m[1], to: m[2] })
    }
    await run(pool, 'update orgs set outage_schedule = $2::jsonb where id = $1', req.org.id, JSON.stringify(schedule))
    await log(pool, req.org.id, req.user.email, 'Plages de coupures programmées mises à jour.')
    flash(reply, 'Coupures programmées enregistrées.')
    return reply.redirect('/app/reglages#coupures')
  })

  app.post('/app/reglages/fidelite', async (req, reply) => {
    const b = body(req)
    const enabled = b.enabled === '1'
    const every = integer(b, 'every', 'Nombre d’achats', 2, 50)
    const planId = b.plan_id ? id(b.plan_id) : null
    if (planId && !await one(pool, 'select 1 from plans where id = $1 and org_id = $2 and archived_at is null', planId, req.org.id)) {
      throw new UserError('Choisissez un forfait valide.')
    }
    await run(pool, 'update orgs set loyalty_enabled = $2, loyalty_every = $3, loyalty_plan_id = $4 where id = $1',
      req.org.id, enabled, every, planId)
    await log(pool, req.org.id, req.user.email, `Programme de fidélité ${enabled ? `activé (tous les ${every} achats)` : 'désactivé'}.`)
    flash(reply, 'Programme de fidélité enregistré.')
    return reply.redirect('/app/reglages#fidelite')
  })

  app.post('/app/reglages/telegram/essai', async (req, reply) => {
    await run(pool, 'insert into outbox (chat_id, text) select telegram_chat_id, $2 from orgs where id = $1 and telegram_chat_id is not null', req.org.id, `Essai réussi : les alertes de « ${req.org.name} » arrivent ici.`)
    flash(reply, 'Message d’essai envoyé.')
    return reply.redirect('/app/reglages#notifications')
  })
  app.post('/app/reglages/telegram/arreter', async (req, reply) => {
    await run(pool, 'update orgs set telegram_chat_id = null where id = $1', req.org.id)
    await log(pool, req.org.id, req.user.email, 'Alertes Telegram arrêtées.')
    flash(reply, 'Alertes arrêtées.')
    return reply.redirect('/app/reglages#notifications')
  })

  // Vente en ligne (dual-mode : plateforme 10% OU propre compte marchand 0%)
  app.get('/app/en-ligne', async (req, reply) => {
    const o = req.org
    const u = o as any
    const names = providersFor(o.country)
    const pageNo = Math.max(1, Number(query(req).page) || 1)
    const [list, bal, payouts, todayOnline] = await Promise.all([
      many(pool, `select p.*, pl.name plan, r.name router, r.timezone, t.code from payments p join plans pl on pl.id = p.plan_id join routers r on r.id = p.router_id left join tickets t on t.payment_id = p.id
        where p.org_id = $1 order by p.created_at desc limit 51 offset $2`, o.id, (pageNo - 1) * 50),
      platformBalance(pool, o.id),
      many(pool, 'select * from payout_requests where org_id = $1 order by id desc limit 20', o.id),
      one(pool, `select count(*)::int n, coalesce(sum(amount), 0)::bigint amount from payments where org_id = $1 and status = 'paid' and (paid_at at time zone $2)::date = (now() at time zone $2)::date`, o.id, o.timezone),
    ])
    const todayNet = todayOnline!.amount - Math.round(todayOnline!.amount * PLATFORM_COMMISSION_PCT / 100)

    return page(req, reply, 'Vente en ligne', html`
      ${guideLink('en-ligne', 3)}
      <p>Vos tickets vendus sur votre portail, payés par Mobile Money. Deux modes au choix : <b>encaissement par la plateforme</b> (${PLATFORM_COMMISSION_PCT} % de commission, mise en route immédiate) ou <b>votre propre compte marchand</b> (0 % de commission).</p>

      ${!req.user.totp_enabled ? html`<div class="sec-alert">
        <span>🛡️ <b>Protégez votre argent :</b> ajoutez un code à 6 chiffres (double vérification) à votre connexion.</span>
        <a class="btn quiet small" href="/app/reglages#securite">Activer</a>
      </div>` : ''}

      <section class="today">
        <div class="hero"><span>Aujourd’hui</span><strong>${money(todayOnline!.amount, u)}</strong><p>${todayOnline!.n} vente${todayOnline!.n > 1 ? 's' : ''} en ligne</p></div>
        <dl>
          <div><dt>Pour vous (${o.online_mode === 'platform' ? `-${PLATFORM_COMMISSION_PCT} %` : '100 %'})</dt><dd>${money(o.online_mode === 'platform' ? todayNet : todayOnline!.amount, u)}</dd></div>
          <div><dt>Mode actif</dt><dd>${o.online_mode === 'platform' ? 'Plateforme' : 'Compte marchand'}</dd></div>
          <div><dt>À recevoir</dt><dd>${money(bal.available, u)}</dd></div>
        </dl>
      </section>

      <div class="two">
        <section class="card">
          <h2>À recevoir (mode plateforme)</h2>
          <p class="sum"><strong>${money(bal.available, u)}</strong></p>
          <ul class="rows" style="margin-bottom:14px">
            <li><span>Ventes en ligne (${bal.paidCount} tickets)</span><span class="n">${money(bal.gross, u)}</span></li>
            <li><span>Commission plateforme (${PLATFORM_COMMISSION_PCT} %)</span><span class="n">-${money(bal.commission, u)}</span></li>
            <li><span>Déjà demandé / versé</span><span class="n">-${money(bal.claimed, u)}</span></li>
          </ul>
          <form method="post" action="/app/en-ligne/retirer" class="form">
            ${field('Recevoir sur', html`<select name="method">${options([['wave', 'Wave'], ['mtn_momo', 'MTN MoMo'], ['orange_money', 'Orange Money']], o.payout_method ?? 'wave')}</select>`)}
            ${field('Numéro Mobile Money', html`<input name="phone" type="tel" value="${o.payout_phone}" placeholder="+225 07 00 00 00 00" required>`)}
            ${field(`Montant à recevoir (${o.currency})`, html`<input name="amount" inputmode="decimal" value="${bal.available > 0 ? bal.available / 10 ** o.decimals : ''}" required>`)}
            <button class="btn" ${bal.available > 0 ? '' : raw('disabled')}>Demander le versement</button>
          </form>
          <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
          <h3>Payer mes frais avec mes ventes</h3>
          <p class="muted">Convertissez votre solde disponible en jours de crédit sans frais ni commission de retrait (300 F / jour).</p>
          <form method="post" action="/app/en-ligne/payer-credit" class="btns">
            <input name="amount" inputmode="decimal" value="${bal.available >= 300 ? bal.available / 10 ** o.decimals : ''}" placeholder="Montant" style="width:140px" required>
            <button class="btn quiet small" ${bal.available >= 300 ? '' : raw('disabled')}>Convertir en crédit</button>
          </form>
        </section>

        <form method="post" class="form card"><h2>Configuration ${o.online_enabled ? badge('ok', o.pay_live ? 'Ouvert' : 'Ouvert en mode essai') : badge('off', 'Fermé')}</h2>
          ${field('Mode d’encaissement', html`<select name="online_mode">${options([['merchant', 'Mon propre compte marchand (0 % commission)'], ['platform', `Encaissé par ${config.appName} (${PLATFORM_COMMISSION_PCT} % commission)`]], o.online_mode ?? 'merchant')}</select>`)}
          ${names.length ? html`
            ${field('Prestataire', html`<select name="provider">${options(names.map((n) => [n, providers[n]!.name]), o.pay_provider)}</select>`)}
            ${field('Mode', html`<select name="live">${options([['0', 'Essai, aucun argent réel'], ['1', 'Réel']], o.pay_live ? '1' : '0')}</select>`)}
            ${field('Clé API (compte marchand)', html`<input name="token" type="password" autocomplete="off" placeholder="${o.pay_token_enc ? 'Déjà enregistrée. Laissez vide pour la garder.' : ''}">`, 'Requise uniquement en mode compte marchand.')}
            ${field('Adresse de notification', html`<input readonly class="code" value="${config.publicUrl}/notifications/${o.webhook_key}">`, 'À recopier dans le tableau de bord du prestataire.')}` : ''}
          <label class="check"><input type="checkbox" name="enabled" value="1" ${o.online_enabled ? raw('checked') : ''}><span>Ouvrir la vente en ligne</span></label>
          <button class="btn">Vérifier et enregistrer</button>
        </form>
      </div>

      ${payouts.length ? html`<section class="card"><h2>Demandes de versement</h2><ul class="rows">${payouts.map((pr) => {
        const st = PAYOUT_STATUS[pr.status] ?? ['En attente', 'wait']
        return html`<li><div><b>${money(pr.amount, u)}</b> · ${pr.method}${pr.phone ? ` · ${pr.phone}` : ''}<small>${when(pr.created_at, o.timezone)}${pr.note ? ` · ${pr.note}` : ''}</small></div>${badge(st[1], st[0])}</li>`
      })}</ul></section>` : ''}

      ${list.length ? html`<section class="card"><h2>Paiements</h2><div class="scroll"><table><thead><tr><th>Date</th><th>Forfait</th><th>Routeur</th><th>État</th><th>Ticket</th><th class="n">Montant</th></tr></thead><tbody>
        ${list.slice(0, 50).map((p) => html`<tr><td>${when(p.created_at, p.timezone)}</td><td>${p.plan}</td><td>${p.router}</td><td>${badge(p.status === 'paid' ? 'ok' : p.status === 'review' ? 'bad' : p.status === 'pending' ? 'wait' : 'off', PAY[p.status]!)}${p.live ? '' : html` <small>essai</small>`}${p.detail ? html`<br><small>${p.detail}</small>` : ''}</td><td class="code">${p.code}</td><td class="n">${money(p.amount, u)}</td></tr>`)}</tbody></table></div></section>${pager(new URLSearchParams(), pageNo, list.length > 50)}` : ''}`)
  })

  app.post('/app/en-ligne', async (req, reply) => {
    const b = body(req)
    const mode = b.online_mode === 'platform' ? 'platform' : 'merchant'
    const enabled = b.enabled === '1'
    if (mode === 'platform') {
      const providerName = b.provider && providers[String(b.provider)] ? String(b.provider) : (config.testPayments ? 'demo' : req.org.pay_provider)
      await run(pool, `update orgs set online_mode = 'platform', pay_provider = coalesce($2, pay_provider), online_enabled = $3 where id = $1`,
        req.org.id, providerName, enabled)
      await log(pool, req.org.id, req.user.email, `Vente en ligne mode plateforme ${enabled ? 'ouverte' : 'fermée'}.`)
      flash(reply, enabled ? 'Vente en ligne (mode plateforme) ouverte.' : 'Mode plateforme enregistré.')
      return reply.redirect('/app/en-ligne')
    }
    const name = String(b.provider)
    if (!providersFor(req.org.country).includes(name)) throw new UserError('Choisissez un prestataire dans la liste.')
    const live = b.live === '1'
    const typed = text(b, 'token', 'Clé API', 2000, false)
    const same = name === req.org.pay_provider && live === req.org.pay_live
    const secret = typed || (same && req.org.pay_token_enc ? open(req.org.pay_token_enc) : '')
    if (!secret && name !== 'demo') throw new UserError('Collez la clé API de votre prestataire. Une clé d’essai ne marche pas en mode réel, et inversement.')
    if (!await providers[name]!.verify({ token: secret, live }).catch(() => { throw new UserError('Le prestataire ne répond pas. Réessayez dans un instant.', 502) })) {
      throw new UserError('Le prestataire refuse cette clé. Vérifiez qu’elle correspond bien au mode choisi.')
    }
    await run(pool, `update orgs set online_mode = 'merchant', pay_provider = $2, pay_live = $3, pay_token_enc = $4, online_enabled = $5 where id = $1`, req.org.id, name, live, secret ? seal(secret) : null, enabled)
    await log(pool, req.org.id, req.user.email, `Vente en ligne ${enabled ? 'ouverte' : 'fermée'} : ${providers[name]!.name}, mode ${live ? 'réel' : 'essai'}.`)
    flash(reply, enabled ? 'La vente en ligne est ouverte.' : 'Réglages enregistrés. La vente en ligne est fermée.')
    return reply.redirect('/app/en-ligne')
  })

  app.post('/app/en-ligne/retirer', async (req, reply) => {
    const b = body(req)
    const sum = amount(b, 'amount', 'Montant à recevoir', req.org.decimals)
    const method = ['wave', 'mtn_momo', 'orange_money'].includes(String(b.method)) ? String(b.method) : 'wave'
    const phone = text(b, 'phone', 'Numéro Mobile Money', 30)
    await tx(async (db) => {
      const bal = await platformBalance(db, req.org.id)
      if (sum <= 0 || sum > bal.available) throw new UserError('Le montant dépasse votre solde disponible.')
      await run(db, 'update orgs set payout_method = $2, payout_phone = $3 where id = $1', req.org.id, method, phone)
      await run(db, `insert into payout_requests (org_id, amount, method, phone, status) values ($1, $2, $3, $4, 'pending')`, req.org.id, sum, method, phone)
      await log(db, req.org.id, req.user.email, `Demande de versement de ${money(sum, req.org as any)} sur ${method} (${phone}).`)
    })
    flash(reply, 'Votre demande de versement a été enregistrée.')
    return reply.redirect('/app/en-ligne')
  })

  app.post('/app/en-ligne/payer-credit', async (req, reply) => {
    const sum = amount(body(req), 'amount', 'Montant', req.org.decimals)
    const days = Math.floor(sum / 300)
    if (days < 1) throw new UserError('Le montant minimum pour convertir en crédit est de 300 F (1 jour).')
    const cost = days * 300
    await tx(async (db) => {
      const bal = await platformBalance(db, req.org.id)
      if (cost > bal.available) throw new UserError('Solde disponible insuffisant.')
      await run(db, `insert into payout_requests (org_id, amount, method, status, note, processed_at)
        values ($1, $2, 'credit', 'applied_to_credit', $3, now())`, req.org.id, cost, `Converti en ${days} jours de crédit`)
      await applyCreditRecharge(db, req.org.id, req.org.tier ?? 'starter', cost, days, 'ventes_en_ligne', req.user.email)
    })
    flash(reply, `${money(cost, req.org as any)} convertis en ${days} jour${days > 1 ? 's' : ''} de crédit !`)
    return reply.redirect('/app/en-ligne')
  })

  // Journal filtrable
  app.get('/app/journal', async (req: FastifyRequest, reply) => {
    const q = query(req)
    const search = (q.q ?? '').trim().toLowerCase().slice(0, 80)
    const du = /^\d{4}-\d{2}-\d{2}$/.test(q.du ?? '') ? q.du! : ''
    const au = /^\d{4}-\d{2}-\d{2}$/.test(q.au ?? '') ? q.au! : ''
    const acteur = (q.acteur ?? '').trim()
    const equipeOnly = q.equipe === '1'
    const pageNo = Math.max(1, Number(q.page) || 1)
    const [list, actors, total] = await Promise.all([
      many(pool, `select * from audit where org_id = $1
          and ($2 = '' or lower(author || ' ' || what || ' ' || subject) like '%' || $2 || '%')
          and ($3 = '' or (at at time zone $7)::date >= $3::date)
          and ($4 = '' or (at at time zone $7)::date <= $4::date)
          and ($5 = '' or author = $5)
          and ($6 = false or is_team = true)
        order by id desc limit 51 offset $8`,
      req.org.id, search.replace(/[%_\\]/g, '\\$&'), du, au, acteur, equipeOnly, req.org.timezone, (pageNo - 1) * 50),
      many(pool, 'select distinct author from audit where org_id = $1 order by author', req.org.id),
      one(pool, 'select count(*)::int n from audit where org_id = $1', req.org.id),
    ])
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][])
    return page(req, reply, 'Journal', html`
      <p class="muted">Tout ce qui a été fait sur votre compte. Personne ne peut modifier ni effacer une ligne (${total!.n.toLocaleString('fr-FR')} lignes).</p>
      <form method="get" class="filters card">
        <input name="q" type="search" value="${search}" placeholder="Chercher un acteur ou un sujet" style="flex:1;min-width:200px">
        <label>Du <input type="date" name="du" value="${du}"></label>
        <label>Au <input type="date" name="au" value="${au}"></label>
        <select name="acteur" aria-label="Acteur">${options([['', 'Tous les acteurs'], ...actors.map((a) => [a.author, a.author] as [string, string])], acteur)}</select>
        <label class="check"><input type="checkbox" name="equipe" value="1" ${equipeOnly ? raw('checked') : ''}><span>Interventions de l’assistance seulement</span></label>
        <button class="btn quiet">Rechercher</button>
        ${search || du || au || acteur || equipeOnly ? html`<a href="/app/journal">Effacer</a>` : ''}
      </form>
      <section class="card scroll"><table>
        <thead><tr><th>Date</th><th>Action</th><th>Acteur</th><th>Sujet</th></tr></thead>
        <tbody>${list.slice(0, 50).map((a) => html`<tr>
          <td style="white-space:nowrap">${when(a.at, req.org.timezone)}</td>
          <td>${a.what}</td>
          <td>${a.is_team ? badge('wait', a.author) : a.author}</td>
          <td>${a.subject || '—'}</td>
        </tr>`)}</tbody>
      </table></section>${pager(params, pageNo, list.length > 50)}`)
  })
}
