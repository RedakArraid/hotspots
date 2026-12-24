import type { FastifyInstance } from 'fastify'
import { platform } from '../billing.ts'
import { config } from '../config.ts'
import type { Row } from '../db.ts'
import { esc, html, raw, type Raw } from '../html.ts'
import { shell } from '../layout.ts'

/** Informations de l'exploitant, saisies dans Équipe puis Plateforme. */
export const COMPANY: [key: string, label: string, hint?: string][] = [
  ['name', 'Nom ou raison sociale'], ['form', 'Forme juridique et capital', 'Par exemple : SARL au capital de 1 000 000 F'], ['address', 'Adresse du siège'],
  ['registry', 'Numéro au registre du commerce (RCCM)'], ['tax', 'Numéro de contribuable (NCC ou IFU)'], ['director', 'Directeur ou directrice de la publication'],
  ['email', 'Adresse e-mail'], ['phone', 'Téléphone'], ['host', 'Hébergeur', 'Nom, adresse et pays du serveur'], ['authorisation', 'Déclaration ou autorisation', 'Références auprès de l’ARTCI, de l’ARCEP ou de l’APDP'],
  ['law', 'Droit applicable et tribunal', 'Par exemple : droit ivoirien, tribunal de commerce d’Abidjan'],
]
const LABEL = Object.fromEntries(COMPANY.map(([k, l]) => [k, l]))

export const legalLinks = html`<p class="legal"><a href="/tarifs">Tarifs</a> <a href="/conditions">Conditions</a> <a href="/confidentialite">Confidentialité</a> <a href="/mentions-legales">Mentions légales</a></p>`

const PAGES: Record<string, { title: string; body: (v: (k: string) => Raw) => Raw }> = {
  'mentions-legales': {
    title: 'Mentions légales',
    body: (v) => html`<h2>Éditeur</h2><p>${config.appName} est édité par ${v('name')}, ${v('form')}.</p>
      <ul><li>Siège : ${v('address')}</li><li>Registre du commerce : ${v('registry')}</li><li>Numéro de contribuable : ${v('tax')}</li><li>E-mail : ${v('email')}</li><li>Téléphone : ${v('phone')}</li><li>Publication : ${v('director')}</li><li>Déclaration ou autorisation : ${v('authorisation')}</li></ul>
      <h2>Hébergement</h2><p>${v('host')}</p>
      <h2>Rôle de la plateforme</h2><p>${config.appName} fournit un logiciel de gestion à des exploitants de zones Wi-Fi. Chaque exploitant vend l’accès à internet sous sa propre responsabilité et avec ses propres autorisations.</p>`,
  },
  conditions: {
    title: 'Conditions générales',
    body: (v) => html`<p>Ces conditions lient ${v('name')} (« la plateforme ») et toute personne qui ouvre un compte de gestion (« le gérant »).</p>
      <h2>1. Le service</h2><p>Le service permet de créer des tickets d’accès Wi-Fi, de suivre des vendeurs et des ventes, de surveiller des routeurs MikroTik et de vendre en ligne. La plateforme ne fournit ni connexion internet, ni matériel.</p>
      <h2>2. Obligations du gérant</h2><ul><li>Obtenir les déclarations et autorisations exigées dans son pays avant de vendre un accès au public.</li><li>Avoir le droit de partager la connexion internet utilisée.</li><li>Respecter les règles d’identification et de conservation des données qui s’appliquent à lui.</li><li>Garder ses accès secrets, et répondre de ceux qu’il donne à ses associés et vendeurs.</li></ul>
      <h2>3. Essai et abonnement</h2><p>${config.trialDays ? `Un nouveau compte bénéficie de ${config.trialDays} jours d’essai gratuit, sans engagement. ` : ''}L’abonnement se paie d’avance, par routeur et par mois, au prix affiché sur la page <a href="/tarifs">Tarifs</a>. Il n’est jamais renouvelé automatiquement. À son terme, les tickets déjà créés continuent de fonctionner. La création de tickets et la vente en ligne s’arrêtent jusqu’au renouvellement.</p>
      <h2>4. Vente en ligne</h2><p>Les paiements des internautes arrivent directement sur le compte marchand du gérant. La plateforme ne reçoit pas ces sommes et ne prélève aucune commission. Le gérant répond envers ses clients de la fourniture de l’accès et des remboursements.</p>
      <h2>5. Disponibilité</h2><p>La plateforme fait son possible pour que le service soit disponible, sans le garantir à tout instant. Les tickets déjà envoyés à un routeur restent utilisables pendant une interruption de la plateforme.</p>
      <h2>6. Suspension et fin</h2><p>La plateforme peut suspendre un compte en cas de fraude, d’usage illégal ou de risque pour la sécurité, après avoir prévenu le gérant sauf urgence. Le gérant peut fermer son compte à tout moment en le demandant à l’équipe, et exporter ses ventes avant.</p>
      <h2>7. Responsabilité</h2><p>La plateforme ne répond pas des pertes dues au réseau, au matériel, au prestataire de paiement ou à une mauvaise utilisation du service. Rien dans ces conditions n’écarte une responsabilité que la loi interdit d’écarter.</p>
      <h2>8. Changements et litiges</h2><p>Un changement de prix ou de conditions est annoncé avant de s’appliquer, et ne touche pas une période déjà payée. Droit applicable et tribunal : ${v('law')}.</p>`,
  },
  confidentialite: {
    title: 'Confidentialité',
    body: (v) => html`<p>Cette page explique quelles données sont enregistrées, pourquoi, et comment les faire corriger ou supprimer.</p>
      <h2>Qui est responsable</h2><p>${v('name')} est responsable des données des gérants. Pour les données des internautes et des vendeurs, le responsable est le gérant de la zone Wi-Fi, et ${config.appName} agit pour son compte.</p>
      <h2>Données enregistrées</h2><div class="scroll"><table><thead><tr><th>Personne</th><th>Données</th><th>Raison</th><th>Durée</th></tr></thead><tbody>
        <tr><td>Internaute</td><td>Adresse MAC de l’appareil, heure de connexion, volume échangé pendant la connexion</td><td>Faire fonctionner et limiter le ticket</td><td>${config.keepMonths} mois au plus après la fin du ticket</td></tr>
        <tr><td>Internaute qui paie en ligne</td><td>4 derniers chiffres du numéro, montant, référence du paiement</td><td>Retrouver un ticket payé, traiter une réclamation</td><td>${config.keepMonths} mois pour les 4 chiffres. Le montant et la référence sont gardés avec la comptabilité</td></tr>
        <tr><td>Vendeur</td><td>Nom, téléphone, ventes et versements</td><td>Tenir les comptes entre le gérant et le vendeur</td><td>Tant que le compte du gérant existe</td></tr>
        <tr><td>Gérant et associé</td><td>Nom, e-mail, téléphone, journal des actions, demandes d’aide</td><td>Donner l’accès, assurer la sécurité, aider</td><td>Tant que le compte existe</td></tr></tbody></table></div>
      <p>Les sites visités par les internautes ne sont pas enregistrés par la plateforme. Le numéro complet d’un acheteur est traité par le prestataire de paiement, pas par ${config.appName}.</p>
      <h2>Qui y a accès</h2><p>Le gérant de la zone Wi-Fi, ses associés, l’équipe de ${config.appName} quand elle l’aide, l’hébergeur (${v('host')}), le prestataire de paiement et, si le gérant les a activés, Telegram et WhatsApp pour les alertes. Les données ne sont pas vendues.</p>
      <h2>Vos droits</h2><p>Vous pouvez demander à voir, corriger ou supprimer vos données. Internaute ou vendeur : adressez-vous au gérant de la zone Wi-Fi. Gérant : écrivez à ${v('email')}. Vous pouvez aussi saisir l’autorité de protection des données de votre pays : l’ARTCI en Côte d’Ivoire, l’APDP au Bénin.</p>
      <h2>Cookies</h2><p>Seuls des cookies nécessaires sont utilisés : un pour rester connecté, un pour afficher un message après une action. Il n’y a ni publicité ni mesure d’audience.</p>`,
  },
}

export function legalPage(name: string, p: Row): string {
  const def = PAGES[name]!
  const value = (k: string) => p.company[k] ? raw(esc(p.company[k])) : html`<mark>[à compléter : ${LABEL[k]!.toLowerCase()}]</mark>`
  return shell(def.title, html`<main id="main" class="portal wide"><p class="brand"><a href="/">${config.appName}</a></p><h1>${def.title}</h1>
    <p class="note wait">Modèle à faire relire par un juriste avant l’ouverture au public.</p>${def.body(value)}${legalLinks}</main>`, 'client')
}

export default async function (app: FastifyInstance) {
  for (const name of Object.keys(PAGES)) {
    app.get(`/${name}`, async (_req, reply) => reply.type('text/html').send(legalPage(name, await platform())))
  }
}
