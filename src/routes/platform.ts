import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireTeam } from '../auth.ts'
import { platform } from '../billing.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { open, seal, token } from '../crypto.ts'
import { many, pool, run } from '../db.ts'
import { UserError } from '../errors.ts'
import { html } from '../html.ts'
import { amount, body, integer, text } from '../input.ts'
import { badge, field, flash, options, page } from '../layout.ts'
import { mailReady } from '../mail.ts'
import { providers } from '../payments.ts'
import { telegramBot } from '../telegram.ts'
import { COMPANY } from './legal.ts'

const currencies = [...new Map(Object.values(countries).map((c) => [c.currency, c.decimals]))]

/** Réglages de la plateforme elle-même, réservés à l'équipe. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireTeam)

  app.get('/equipe/plateforme', async (req, reply) => {
    const [p, prices, bot] = await Promise.all([platform(), many(pool, 'select * from prices order by currency'), telegramBot()])
    let code = p.telegram_link_code
    if (bot && !p.telegram_chat_id && !code) {
      code = token(18)
      await run(pool, 'update platform set telegram_link_code = $1', code)
    }
    const dec = Object.fromEntries(currencies)
    return page(req, reply, 'Plateforme', html`
      <p><a href="/equipe/demarrage">Premiers réglages : ce qui est prêt et ce qui manque</a></p>
      <section class="card" id="prix"><h2>Prix de l’abonnement</h2>${prices.length ? html`<ul class="rows">${prices.map((r) => html`<li><div><b>${r.per_router / 10 ** dec[r.currency]!} ${r.currency} par routeur et par mois</b><small>${r.free_months ? `${r.free_months} mois offerts sur 12` : 'Sans remise annuelle'}</small></div>
          <form method="post" action="/equipe/plateforme/prix/${r.currency}/retirer" data-confirm="Retirer ce prix ? Les gérants ne pourront plus payer dans cette devise."><button class="linkish bad">Retirer</button></form></li>`)}</ul>` : html`<p class="note wait">Aucun prix n’est fixé : les gérants ne peuvent pas encore payer leur abonnement.</p>`}
        <form method="post" action="/equipe/plateforme/prix" class="form"><h2>Fixer un prix</h2>${field('Devise', html`<select name="currency">${options(currencies.map(([c]) => [c, c]), 'XOF')}</select>`)}
          ${field('Prix par routeur et par mois', html`<input name="price" inputmode="decimal" required>`)}${field('Mois offerts pour 12 mois payés d’un coup', html`<input name="free" type="number" min="0" max="6" value="0" required>`)}
          <button class="btn">Enregistrer le prix</button><p class="muted">Il s’affiche aussitôt sur la page <a href="/tarifs">Tarifs</a>. Les périodes déjà payées ne changent pas.</p></form></section>
      <form method="post" action="/equipe/plateforme/encaissement" class="form card" id="encaissement"><h2>Encaisser les abonnements ${p.pay_provider ? badge('ok', p.pay_live ? 'Ouvert' : 'Mode essai') : badge('off', 'Fermé')}</h2>
        <p>Votre propre compte marchand, distinct de ceux des gérants.</p>
        ${field('Prestataire', html`<select name="provider">${options([['', 'Aucun'], ...Object.entries(providers).map(([k, v]) => [k, v.name] as [string, string])], p.pay_provider)}</select>`)}
        ${field('Mode', html`<select name="live">${options([['1', 'Réel'], ...(config.testPayments ? [['0', 'Essai, aucun argent réel'] as [string, string]] : [])], p.pay_provider && !p.pay_live ? '0' : '1')}</select>`)}
        ${field('Clé API', html`<input name="token" type="password" autocomplete="off" placeholder="${p.pay_token_enc ? 'Déjà enregistrée. Laissez vide pour la garder.' : ''}">`)}
        ${field('Adresse de notification', html`<input readonly class="code" value="${config.publicUrl}/notifications/${p.webhook_key}">`, 'À recopier dans le tableau de bord du prestataire.')}<button class="btn">Vérifier et enregistrer</button></form>
      <section class="card" id="alertes"><h2>Alertes de l’équipe ${p.telegram_chat_id ? badge('ok', 'Telegram relié') : ''} ${mailReady ? badge('ok', 'E-mail actif') : badge('off', 'E-mail non réglé')}</h2>
        <p>Demandes d’aide, nouveaux comptes et abonnements payés.${mailReady ? '' : ' Pour les e-mails, réglez SMTP_URL et MAIL_FROM dans .env.'}</p>
        ${p.telegram_chat_id ? html`<form method="post" action="/equipe/plateforme/telegram/arreter"><button class="btn quiet">Arrêter sur Telegram</button></form>` : bot ? html`<a class="btn" href="https://t.me/${bot}?start=${code}">Relier Telegram</a>` : html`<p class="muted">Telegram n’est pas réglé (TELEGRAM_BOT_TOKEN).</p>`}</section>
      <form method="post" action="/equipe/plateforme/parrainage" class="form card" id="parrainage"><h2>Parrainage</h2>${field('Jours offerts au parrain', html`<input name="days" type="number" min="0" max="365" value="${p.referral_days}" required>`, 'Quand un filleul paie son premier abonnement. 0 : parrainage fermé.')}<button class="btn quiet">Enregistrer</button></form>
      <section class="card"><h2>Démonstration publique ${p.demo ? badge('ok', 'Ouverte') : badge('off', 'Fermée')}</h2><p>Un compte fictif en lecture seule, ouvert à tous depuis <a href="/">la page d’accueil</a>.</p>
        <form method="post" action="/equipe/plateforme/demo"><input type="hidden" name="on" value="${p.demo ? 0 : 1}"><button class="btn quiet">${p.demo ? 'Fermer la démo' : 'Ouvrir la démo'}</button></form></section>
      <form method="post" action="/equipe/plateforme/societe" class="form card" id="societe"><h2>Informations légales</h2><p>Elles remplissent les <a href="/mentions-legales">mentions légales</a>, les <a href="/conditions">conditions</a> et la page <a href="/confidentialite">confidentialité</a>. Ce qui manque y apparaît en surbrillance.</p>
        ${COMPANY.map(([k, label, hint]) => field(label, html`<input name="${k}" value="${p.company[k] ?? ''}" maxlength="250">`, hint))}<button class="btn">Enregistrer</button></form>`)
  })

  const done = (reply: any, message: string) => { flash(reply, message); return reply.redirect('/equipe/plateforme') }

  app.post('/equipe/plateforme/prix', async (req, reply) => {
    const b = body(req)
    const cur = currencies.find(([c]) => c === b.currency)
    if (!cur) throw new UserError('Choisissez une devise dans la liste.')
    const price = amount(b, 'price', 'Prix', cur[1])
    if (!price) throw new UserError('Le prix doit être supérieur à zéro.')
    await run(pool, `insert into prices (currency, per_router, free_months) values ($1, $2, $3)
      on conflict (currency) do update set per_router = excluded.per_router, free_months = excluded.free_months`, cur[0], price, integer(b, 'free', 'Mois offerts', 0, 6))
    await log(pool, null, req.user.email, `Prix de l’abonnement : ${b.price} ${cur[0]} par routeur et par mois.`)
    return done(reply, 'Prix enregistré.')
  })
  app.post('/equipe/plateforme/prix/:currency/retirer', async (req, reply) => {
    await run(pool, 'delete from prices where currency = $1', (req.params as any).currency)
    return done(reply, 'Prix retiré.')
  })
  app.post('/equipe/plateforme/encaissement', async (req, reply) => {
    const b = body(req)
    const name = String(b.provider ?? '')
    if (!name) {
      await run(pool, 'update platform set pay_provider = null, pay_token_enc = null')
      return done(reply, 'L’encaissement en ligne est fermé.')
    }
    if (!Object.hasOwn(providers, name)) throw new UserError('Choisissez un prestataire dans la liste.')
    const live = b.live !== '0'
    const p = await platform()
    const typed = text(b, 'token', 'Clé API', 2000, false)
    const secret = typed || (name === p.pay_provider && live === p.pay_live && p.pay_token_enc ? open(p.pay_token_enc) : '')
    if (!secret && name !== 'demo') throw new UserError('Collez la clé API de votre prestataire.')
    if (!await providers[name]!.verify({ token: secret, live }).catch(() => { throw new UserError('Le prestataire ne répond pas. Réessayez dans un instant.', 502) })) throw new UserError('Le prestataire refuse cette clé. Vérifiez qu’elle correspond bien au mode choisi.')
    await run(pool, 'update platform set pay_provider = $1, pay_live = $2, pay_token_enc = $3', name, live, secret ? seal(secret) : null)
    await log(pool, null, req.user.email, `Encaissement des abonnements : ${providers[name]!.name}.`)
    return done(reply, 'Encaissement enregistré.')
  })
  app.post('/equipe/plateforme/societe', async (req, reply) => {
    const b = body(req)
    await run(pool, 'update platform set company = $1', JSON.stringify(Object.fromEntries(COMPANY.map(([k, label]) => [k, text(b, k, label, 250, false)]))))
    return done(reply, 'Informations enregistrées.')
  })
  app.post('/equipe/plateforme/parrainage', async (req, reply) => {
    await run(pool, 'update platform set referral_days = $1', integer(body(req), 'days', 'Jours offerts', 0, 365))
    return done(reply, 'Parrainage enregistré.')
  })
  app.post('/equipe/plateforme/demo', async (req, reply) => {
    const on = body(req).on === '1'
    await run(pool, 'update platform set demo = $1', on)
    if (!on) await run(pool, 'delete from sessions where user_id in (select u.id from users u join orgs o on o.id = u.org_id where o.demo)')
    return done(reply, on ? 'La démo est ouverte.' : 'La démo est fermée.')
  })
  app.post('/equipe/plateforme/telegram/arreter', async (_req, reply) => {
    await run(pool, 'update platform set telegram_chat_id = null')
    return done(reply, 'Alertes Telegram arrêtées.')
  })
}
