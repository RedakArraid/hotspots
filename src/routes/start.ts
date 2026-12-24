import type { FastifyInstance } from 'fastify'
import { log } from '../audit.ts'
import { requireTeam } from '../auth.ts'
import { platform } from '../billing.ts'
import { config, secure } from '../config.ts'
import { one, pool, run, type Row } from '../db.ts'
import { UserError } from '../errors.ts'
import { plural } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { body } from '../input.ts'
import { badge, flash, page } from '../layout.ts'
import { mailReady, sendMail } from '../mail.ts'
import { whatsappReady } from '../whatsapp.ts'
import { COMPANY } from './legal.ts'

interface Step { key: string; done: boolean; label: string; help: unknown; optional?: boolean }

const env = (...names: string[]) => html`Dans le fichier <code>.env</code> du serveur, remplissez ${names.map((n, i) => html`${i ? ' et ' : ''}<code>${n}</code>`)}.`

/** Ce qu'il reste à régler avant d'ouvrir la plateforme à des gérants. Rien n'est rempli à la place de l'équipe. */
export async function teamSteps(user: Row, p: Row): Promise<Step[]> {
  const prices = (await one(pool, 'select count(*) n from prices'))!.n
  const missing = COMPANY.filter(([k]) => !p.company[k])
  return [
    { key: 'https', done: secure, label: 'Adresse publique en https', help: secure ? config.publicUrl : html`L’adresse actuelle est ${config.publicUrl}. ${env('PUBLIC_URL')}` },
    { key: 'prix', done: prices > 0, label: 'Prix de l’abonnement', help: html`Ce que paie un gérant par routeur et par mois. <a href="/equipe/plateforme#prix">Fixer le prix</a>` },
    { key: 'marchand', done: !!p.pay_provider && p.pay_live, label: 'Compte marchand', help: html`${p.pay_provider ? 'Il est en mode essai : aucun argent réel n’est reçu.' : 'Pour recevoir les abonnements payés en ligne.'} <a href="/equipe/plateforme#encaissement">Brancher le compte</a>` },
    { key: 'societe', done: !missing.length, label: 'Informations légales', help: html`${missing.length ? `Il manque : ${missing.map(([, label]) => label[0]!.toLowerCase() + label.slice(1)).join(', ')}.` : 'Complètes.'} <a href="/equipe/plateforme#societe">Remplir</a>` },
    { key: 'email', done: mailReady, label: 'Serveur d’e-mail', help: mailReady ? 'Réglé. Envoyez-vous un essai ci-dessous.' : html`Sert au mot de passe oublié et aux rappels d’abonnement. ${env('SMTP_URL', 'MAIL_FROM')}` },
    { key: 'double', done: user.totp_enabled, label: 'Double vérification de votre accès', help: html`Votre accès ouvre tous les comptes. <a href="/equipe/securite">Protéger</a>` },
    { key: 'telegram', optional: true, done: !!p.telegram_chat_id, label: 'Alertes Telegram de l’équipe', help: config.telegramToken ? html`<a href="/equipe/plateforme#alertes">Relier votre téléphone</a>` : env('TELEGRAM_BOT_TOKEN') },
    { key: 'whatsapp', optional: true, done: whatsappReady, label: 'Alertes WhatsApp des gérants', help: html`Demande un compte professionnel WhatsApp chez Meta, qui facture chaque message. ${env('WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_TEMPLATE')}` },
    { key: 'parrainage', optional: true, done: p.referral_days > 0, label: 'Parrainage', help: html`Fermé tant que le nombre de jours offerts est à zéro. <a href="/equipe/plateforme#parrainage">Choisir les jours</a>` },
    { key: 'contact', optional: true, done: !!config.supportContact, label: 'Contact d’urgence affiché aux gérants', help: env('SUPPORT_CONTACT') },
  ]
}

export async function stepsNote(user: Row, p: Row): Promise<Raw | string> {
  const left = (await teamSteps(user, p)).filter((s) => !s.done && !s.optional)
  return left.length ? html`<p class="note wait">Premiers réglages : il reste ${plural(left.length, 'point')}, dont « ${left[0]!.label} ». <a href="/equipe/demarrage">Voir la liste</a></p>` : ''
}

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireTeam)

  app.get('/equipe/demarrage', async (req, reply) => {
    const p = await platform()
    const steps = await teamSteps(req.user, p)
    const skipped = (s: Step) => !s.done && p.steps_skipped.includes(s.key)
    const needed = steps.filter((s) => !s.optional)
    const done = needed.filter((s) => s.done).length
    const list = (rows: Step[]) => html`<ul class="rows">${rows.map((s) => html`<li><div><b>${s.label}</b><small>${s.help}</small></div><div class="btns">${s.done ? badge('ok', 'Fait') : skipped(s) ? badge('off', 'Laissé de côté') : badge(s.optional ? 'off' : 'wait', 'À faire')}
      ${s.optional && !s.done ? html`<form method="post" action="/equipe/demarrage/cote"><input type="hidden" name="key" value="${s.key}"><button class="linkish">${skipped(s) ? 'Reprendre' : 'Laisser de côté'}</button></form>` : ''}</div></li>`)}</ul>`
    return page(req, reply, 'Premiers réglages', html`<p>${done === needed.length ? 'Tout l’essentiel est prêt.' : `${done} sur ${needed.length} réglages essentiels sont prêts.`} Après un changement dans <code>.env</code>, tapez <code>docker compose up -d</code> sur le serveur. Les étapes de chaque service sont dans <code>docs/SERVICES.md</code>.</p>
      <section class="card"><h2>Essentiels</h2>${list(needed)}</section>
      <section class="card"><h2>Facultatifs</h2>${list(steps.filter((s) => s.optional))}</section>
      ${mailReady ? html`<form method="post" action="/equipe/demarrage/email"><button class="btn quiet">M’envoyer un e-mail d’essai</button></form>` : ''}
      <p><a href="/equipe/plateforme">Tous les réglages de la plateforme</a></p>`)
  })
  app.post('/equipe/demarrage/cote', async (req, reply) => {
    const key = String(body(req).key)
    if (!(await teamSteps(req.user, await platform())).some((s) => s.key === key && s.optional)) throw new UserError('Ce réglage est essentiel.')
    await run(pool, `update platform set steps_skipped = case when $1 = any(steps_skipped) then array_remove(steps_skipped, $1) else steps_skipped || $1::text end`, key)
    return reply.redirect('/equipe/demarrage')
  })
  app.post('/equipe/demarrage/email', async (req, reply) => {
    await sendMail(req.user.email, 'E-mail d’essai', 'Ce message confirme que la plateforme peut envoyer des e-mails.').catch((e) => { throw new UserError(`Le serveur d’e-mail a refusé : ${e.message}`, 502) })
    await log(pool, null, req.user.email, 'E-mail d’essai envoyé.')
    flash(reply, `E-mail envoyé à ${req.user.email}. Regardez aussi dans les indésirables.`)
    return reply.redirect('/equipe/demarrage')
  })
}
