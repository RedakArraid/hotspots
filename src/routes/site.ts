import type { FastifyInstance } from 'fastify'
import { currentUser, openSession } from '../auth.ts'
import { billAmount, PERIODS, platform } from '../billing.ts'
import { config } from '../config.ts'
import { countries } from '../countries.ts'
import { many, pool } from '../db.ts'
import { demoUser } from '../demo.ts'
import { UserError } from '../errors.ts'
import { money, plural } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { query } from '../input.ts'
import { options, shell } from '../layout.ts'
import { providers, providersFor } from '../payments.ts'
import { legalLinks } from './legal.ts'

const site = (title: string, content: Raw, demo: boolean) => shell(title, html`<header class="top"><a class="brand" href="/">${config.appName}</a><nav aria-label="Menu"><a href="/tarifs">Tarifs</a>${demo ? html`<a href="/demo">Démo</a>` : ''}<a href="/connexion">Se connecter</a></nav></header>
  <main id="main" class="site">${content}</main><footer class="site">${legalLinks}</footer>`, 'client')
const start = config.signup ? html`<a class="btn" href="/inscription">Créer mon compte</a>` : ''

/** Pages publiques : présentation, tarifs et démonstration. */
export default async function (app: FastifyInstance) {
  app.get('/', async (req, reply) => {
    if (await currentUser(req)) return reply.redirect('/app')
    const p = await platform()
    return reply.type('text/html').send(site('Gérer une zone Wi-Fi MikroTik', html`
      <section class="lead"><div><h1>Vendez vos tickets <span class="nowrap">Wi-Fi</span> et sachez où va l’argent.</h1>
        <p>${config.appName} relie vos routeurs MikroTik, crée vos tickets et tient les comptes de chaque vendeur.</p>
        <div class="btns">${start}${p.demo ? html`<a class="btn quiet" href="/demo">Voir la démo</a>` : ''}</div>
        <p class="muted">${config.trialDays ? `${config.trialDays} jours d’essai gratuit, sans carte ni engagement.` : 'Sans engagement.'}</p></div>
        <div class="fan" aria-hidden="true"><div class="stub"><strong>h4x9mtr</strong><span>1 heure · 100 F</span></div><div class="stub"><strong>k7m4pqx</strong><span>24 heures · 300 F</span></div><div class="stub"><strong>w3v8dcy</strong><span>7 jours · 1 500 F</span></div></div></section>
      <section class="why">
        <article><h2>0 % de commission</h2><p>Un client qui paie par Mobile Money vous paie directement, sur votre propre compte marchand. Vous payez l’abonnement, et les frais de votre prestataire.</p></article>
        <article><h2>Le ticket s’arrête à l’heure</h2><p>Chaque routeur compte lui-même la durée des tickets. Si la plateforme ou internet se coupe, les tickets commencés continuent et finissent à l’heure prévue.</p></article>
        <article><h2>Vos vendeurs travaillent au téléphone</h2><p>Un vendeur voit ses tickets, les envoie par WhatsApp et connaît sa dette. Vous fixez ses limites et vous encaissez en un geste.</p></article>
        <article><h2>Le temps perdu est rendu</h2><p>Après une longue coupure de courant, les tickets en cours sont prolongés tout seuls. Vous pouvez aussi décider au cas par cas.</p></article>
      </section>
      <section><h2>Démarrer en trois étapes</h2><ol class="guide big"><li><b>Collez une ligne dans WinBox.</b> Elle relie le routeur et peut aussi créer le hotspot.</li><li><b>Choisissez vos prix.</b> Vous venez de MikhMon ? Vos profils et vos codes en circulation sont repris.</li><li><b>Imprimez ou vendez.</b> En planche, sur rouleau de caisse, par WhatsApp ou en ligne.</li></ol></section>
      <section class="cta"><h2>Il faut un routeur MikroTik</h2><p>RouterOS 7.19 ou plus récent. Vérifiez aussi les règles de votre pays avant de vendre un accès au public : elles sont résumées dans votre compte.</p><div class="btns">${start}<a class="btn quiet" href="/tarifs">Voir les tarifs</a></div></section>`, p.demo))
  })

  app.get('/tarifs', async (req, reply) => {
    const [p, prices] = await Promise.all([platform(), many(pool, 'select * from prices')])
    const open = Object.entries(countries).filter(([, c]) => prices.some((x) => x.currency === c.currency))
    const q = query(req)
    const code = open.some(([k]) => k === q.pays) ? q.pays! : open.some(([k]) => k === 'CI') ? 'CI' : open[0]?.[0]
    const n = Math.min(1000, Math.max(1, Math.trunc(Number(q.routeurs)) || 1))
    const c = code ? countries[code]! : undefined
    const price = c && prices.find((x) => x.currency === c.currency)!
    const pay = code ? providersFor(code).filter((k) => k !== 'demo').map((k) => providers[k]!.name) : []
    return reply.type('text/html').send(site('Tarifs', html`<h1>Un prix par routeur, rien sur vos ventes</h1>
      ${price && c ? html`<form method="get" class="filters"><label>Pays <select name="pays">${options(open.map(([k, x]) => [k, x.name]), code)}</select></label><label>Routeurs <input type="number" name="routeurs" min="1" max="1000" value="${n}"></label><button class="btn quiet">Calculer</button></form>
        <section class="today"><div class="hero"><span>${plural(n, 'routeur')}</span><strong>${money(price.per_router * n, c)}</strong><p>par mois${n > 1 ? `, soit ${money(price.per_router, c)} par routeur` : ''}</p></div>
          <dl>${PERIODS.filter((m) => m > 1).map((m) => html`<div><dt>${m} mois</dt><dd>${money(billAmount(price, n, m), c)}${m === 12 && price.free_months ? html` <small>(${price.free_months} offerts)</small>` : ''}</dd></div>`)}</dl></section>`
      : html`<p class="note wait">Les prix ne sont pas encore publiés. L’essai${config.trialDays ? ` de ${config.trialDays} jours` : ''} est gratuit.</p>`}
      <section class="card"><h2>Ce que vous payez, et à qui</h2><table><tbody>
        <tr><td>Abonnement</td><td>${price && c ? `${money(price.per_router, c)} par routeur et par mois, à ${config.appName}` : `Par routeur et par mois, à ${config.appName}`}</td></tr>
        <tr><td>Commission sur vos ventes</td><td><b>0 %</b>, sur les tickets papier comme sur les ventes en ligne</td></tr>
        <tr><td>Paiement en ligne</td><td>Les frais de votre prestataire, prélevés par lui sur votre compte marchand${pay.length ? ` (${pay.join(', ')})` : ''}</td></tr>
        <tr><td>Mise en service</td><td>Gratuite. Matériel et connexion internet non compris</td></tr></tbody></table></section>
      <section class="card"><h2>Tout est compris</h2><p>Tickets, vendeurs, associés, clients et paiements en ligne ne sont pas limités ni vendus en option. Seul le nombre de routeurs compte.</p></section>
      <section class="faq"><h2>Questions fréquentes</h2>
        <details><summary>Que se passe-t-il si j’arrête de payer ?</summary><p>Les tickets déjà créés fonctionnent jusqu’à leur fin. Vous gardez l’accès à vos comptes et à l’export. Seules la création de tickets et la vente en ligne s’arrêtent.</p></details>
        <details><summary>L’abonnement se renouvelle-t-il tout seul ?</summary><p>Non. Vous recevez un rappel avant la fin, et vous payez quand vous voulez. Les jours restants sont gardés.</p></details>
        <details><summary>Et si j’ajoute un routeur en cours de route ?</summary><p>Vous payez pour le nouveau nombre de routeurs. Les jours qui vous restaient sont convertis à valeur égale.</p></details></section>
      <div class="btns">${start}${p.demo ? html`<a class="btn quiet" href="/demo">Voir la démo</a>` : ''}</div>`, p.demo))
  })

  app.get('/demo', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req, reply) => {
    // Une personne déjà connectée garde sa session.
    if (await currentUser(req)) return reply.redirect('/app')
    if (!(await platform()).demo) throw new UserError('La démonstration est fermée pour le moment.', 404)
    await openSession(reply, (await demoUser()).id, 1)
    return reply.redirect('/app')
  })
}
