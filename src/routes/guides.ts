import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { html } from '../html.ts'
import { page } from '../layout.ts'

const GUIDES = [
  ['tableau-de-bord', 'Tableau de bord', '2 min', 'Suivez vos ventes du jour, comparez avec la semaine dernière, consultez les ventes en direct, l’état des routeurs et les alertes récentes.'],
  ['tickets', 'Tickets et diagnostic', '4 min', 'Utilisez le champ de vérification pour contrôler un code, un compte client ou une adresse MAC. Surveillez le stock par forfait et filtrez par état (En stock, Connectés, Expirés).'],
  ['comptes-clients', 'Comptes clients', '3 min', 'Créez des accès nominatifs (identifiant + mot de passe) rechargeables pour vos abonnés réguliers. Choisissez un routeur précis ou tous vos routeurs.'],
  ['clients-connectes', 'Clients connectés', '2 min', 'Voyez en temps réel chaque appareil connecté sur l’ensemble de vos routeurs, sa consommation et son temps restant. Déconnectez ou bloquez en un clic.'],
  ['forfaits', 'Forfaits', '2 min', 'Définissez le prix (0 pour gratuit), la durée, la vitesse prédéfinie (Standard, Rapide, Sans limite) et le verrouillage sur un seul téléphone (MAC).'],
  ['vendeurs', 'Vendeurs et encaissements', '4 min', 'Confiez des lots de tickets à vos vendeurs : leur dette se calcule automatiquement à chaque première connexion. Donnez-leur accès à leur espace vendeur ou relancez-les sur WhatsApp.'],
  ['associes', 'Associés et rôles', '2 min', 'Invitez un associé (gestion complète) ou un collaborateur en lecture seule grâce à un lien d’invitation sécurisé valable 7 jours.'],
  ['en-ligne', 'Vente en ligne Mobile Money', '3 min', 'Choisissez entre l’encaissement plateforme (10 % de commission, reversement Wave/MoMo ou conversion en crédit) ou votre propre compte marchand pawaPay (0 % de commission).'],
  ['credit', 'Mon crédit et abonnement', '2 min', 'Prolongez votre accès par Mobile Money. Le bandeau jaune vous prévient 10 jours avant la fin de votre crédit.'],
  ['parrainage', 'Parrainage', '2 min', 'Partagez votre lien ou code sur WhatsApp. Dès que votre invité effectue sa première recharge d’au moins 3 000 F, vous gagnez jusqu’à 25 jours bonus.'],
  ['services', 'Services MikroTik et MULTI-WAN', '3 min', 'Commandez la configuration à distance de votre hotspot ou un équilibrage MULTI-WAN (2, 3 ou 4 box Internet).'],
  ['exports', 'Exports CSV', '2 min', 'Exportez vos ventes, tickets, vendeurs, versements et journal d’audit au format CSV compatible Excel.'],
] as const

export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/guides', async (req, reply) => {
    return page(req, reply, 'Guides rapides', html`
      <p class="muted">L’essentiel pour maîtriser chaque écran en quelques minutes.</p>
      <div class="two">${GUIDES.map(([slug, title, dur, body]) => html`<section class="card" id="${slug}">
        <div class="card-head"><h2>${title}</h2><span class="badge wait">${dur}</span></div>
        <p>${body}</p>
      </section>`)}</div>`)
  })
}
