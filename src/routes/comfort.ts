import type { FastifyInstance } from 'fastify'
import { requireOrg } from '../auth.ts'
import { platform } from '../billing.ts'
import { config } from '../config.ts'
import { token } from '../crypto.ts'
import { many, one, pool, run } from '../db.ts'
import { day, plural, when } from '../format.ts'
import { html, type Raw } from '../html.ts'
import { empty, page } from '../layout.ts'
import { whatsapp } from '../share.ts'

/** Identifiant dans l'adresse, titre, contenu. */
const GUIDES: [string, string, Raw][] = [
  ['installation', 'Mettre un premier site en service', html`<ol><li>Créez vos <a href="/app/forfaits">forfaits</a> : prix, durée, vitesse.</li><li><a href="/app/routeurs/nouveau">Ajoutez le routeur</a> et collez la ligne dans WinBox. S’il n’a pas de hotspot, touchez « Créer aussi le hotspot ».</li><li>Créez un petit lot de 5 tickets et essayez-en un avec votre téléphone.</li><li>Regardez <a href="/app/connectes">Connectés</a> : votre téléphone y apparaît dans la minute.</li></ol>`],
  ['mikhmon', 'Passer de MikhMon à la plateforme', html`<ol><li>Reliez le routeur sans rien effacer.</li><li>Sur sa page, ouvrez « Importer depuis MikhMon » et vérifiez les prix et les durées.</li><li>Validez. Les codes déjà imprimés marchent toujours.</li><li>Ensuite, ne créez plus de tickets avec MikhMon sur ce routeur : les deux outils se gêneraient.</li></ol>`],
  ['vendeurs', 'Travailler avec un vendeur', html`<p>Confiez-lui un lot, ou ouvrez-lui un accès depuis sa fiche. Sa dette ne commence qu’à la première connexion du ticket : un ticket perdu ne lui coûte rien. Quand il vous paie, notez le versement et envoyez-lui le reçu.</p>`],
  ['tickets', 'Un client dit que son ticket ne marche pas', html`<ol><li>Cherchez le code dans <a href="/app/tickets">Tickets</a>.</li><li>« Terminé » : le temps court depuis la première connexion, même téléphone éteint.</li><li>« En route » : le routeur est hors ligne, attendez son retour.</li><li>« En cours » sur un autre appareil : ouvrez le ticket et libérez l’appareil.</li></ol>`],
  ['forfaits', 'Bien régler un forfait', html`<p>Un <a href="/app/forfaits">forfait</a> fixe le prix, la durée et la vitesse. Choisissez une vitesse prédéfinie, puis ajustez-la. La durée court dès la première connexion. Cochez « Réserver au premier téléphone » pour qu’un code ne soit pas partagé. Un changement de prix ne touche pas les tickets déjà créés.</p>`],
  ['clients', 'Suivre un client régulier', html`<p>Dans <a href="/app/clients">Clients réguliers</a>, donnez-lui un identifiant qui ne change pas. À chaque paiement, ouvrez sa fiche et rechargez : la vente est comptée et son temps s’ajoute. Ceux dont l’accès se termine bientôt apparaissent en haut, avec un message WhatsApp prêt à envoyer.</p>`],
  ['connectes', 'Voir qui est connecté', html`<p>La page <a href="/app/connectes">Connectés</a> réunit tous vos routeurs, avec le temps restant et le volume. « Déconnecter » coupe la session, mais le code marche encore. « Bloquer » interdit l’appareil sur tous vos routeurs, jusqu’à ce que vous le débloquiez dans Appareils.</p>`],
  ['associes', 'Donner un accès à quelqu’un', html`<p>Dans <a href="/app/associes">Associés</a>, invitez la personne et choisissez ses droits : associé, gestionnaire, technicien ou lecture seule. Vous pouvez la limiter à certains routeurs. Un vendeur ne passe pas par là : son accès se donne depuis sa fiche.</p>`],
  ['abonnement', 'Votre abonnement', html`<p>La page <a href="/app/abonnement">Abonnement</a> montre la date de fin et permet de payer en ligne. Un rappel part 7, 3 et 1 jours avant. Une fois l’abonnement terminé, les tickets déjà créés marchent toujours : seules la création et la vente en ligne s’arrêtent.</p>`],
  ['pannes', 'Coupure de courant ou d’internet', html`<p>Les tickets gardent leur date de fin. Au retour, le temps perdu est rendu tout seul si la coupure dépasse le seuil choisi dans vos <a href="/app/reglages">réglages</a>. Sinon, ouvrez la page du routeur et touchez « Rendre le temps ». Une petite batterie (onduleur) pour le routeur et la borne évite la plupart des coupures.</p>`],
  ['en-ligne', 'Vendre en ligne', html`<p>Ouvrez un compte marchand chez un prestataire proposé dans <a href="/app/en-ligne">Vente en ligne</a>, essayez en mode essai, puis passez en réel avec un achat à petit prix. Après avoir ajouté un prestataire, reliez à nouveau les routeurs reliés avant ce changement : ils doivent laisser passer sa page de paiement.</p>`],
  ['securite', 'Garder son compte en sécurité', html`<p>Activez la double vérification dans <a href="/app/profil">Mon accès</a>. Donnez un accès à chaque associé au lieu de partager le vôtre. Ne donnez jamais votre mot de passe à l’équipe : autorisez-la plutôt depuis la page <a href="/app/aide">Aide</a>, pour 24 heures.</p>`],
  ['fermetures', 'Fermer le Wi-Fi la nuit', html`<p>Dans vos <a href="/app/reglages#fermetures">réglages</a>, ajoutez une plage horaire. Chaque jour, vos routeurs coupent les clients et refusent les connexions pendant ce temps, même sans internet. Un ticket jamais utilisé reste neuf. Un ticket déjà commencé garde sa date de fin : prévenez vos clients, la page de connexion affiche l’horaire.</p>`],
  ['fidelite', 'Offrir un ticket aux habitués', html`<p>Dans vos <a href="/app/reglages#fidelite">réglages</a>, choisissez un forfait et un nombre d’achats. Un client qui paie en ligne depuis le même appareil reçoit le ticket offert à côté de son code. Un téléphone qui change d’adresse Wi-Fi repart de zéro.</p>`],
  ['distance', 'Régler un routeur à distance', html`<p>Ouvrez la page du routeur, puis « Réglages à distance ». Vous devez d’abord les autoriser en collant une nouvelle ligne sur le routeur : la plateforme ne peut pas se donner ce droit seule.</p><ul><li>Wi-Fi : nouveau nom, et nouveau mot de passe si le réseau en a déjà un.</li><li>Deuxième box : en secours, ou pour répartir les clients.</li><li>Comptes MikroTik : un accès WinBox pour un technicien, sans lui donner le vôtre.</li></ul><p>Si un changement coupe la liaison, le routeur remet l’ancien réglage en cinq minutes environ. Faites-le tout de même quand il y a peu de clients.</p>`],
  ['services', 'Demander de l’aide pour l’installation', html`<p>La page <a href="/app/services">Services</a> envoie une demande à l’équipe : installation du hotspot, ou plusieurs box sur un seul routeur. L’équipe confirme le prix et la date avant de commencer.</p>`],
]

/** Alertes, guides et parrainage. */
export default async function (app: FastifyInstance) {
  app.addHook('preHandler', requireOrg)

  app.get('/app/alertes', async (req, reply) => {
    const list = await many(pool, 'select * from notices where org_id = $1 order by id desc limit 100', req.org.id)
    if (list[0] && !req.org.demo) await run(pool, 'update users set seen_notice = greatest(seen_notice, $2) where id = $1', req.user.id, list[0].id)
    return page(req, reply, 'Alertes', list.length ? html`<section class="card"><ul class="rows">${list.map((n) => html`<li class="${n.id > req.user.seen_notice ? 'fresh' : ''}"><div>${n.text}</div><small>${when(n.at, req.org.timezone)}</small></li>`)}</ul></section>`
      : empty('Aucune alerte', 'Coupures, retours en ligne, ventes en ligne et rappels d’abonnement apparaîtront ici.'))
  })

  app.get('/app/guides', async (req, reply) => page(req, reply, 'Guides', html`<div class="faq">${GUIDES.map(([slug, title, content]) => html`<details id="${slug}"><summary>${title}</summary>${content}</details>`)}</div><p>Pas de réponse ici ? <a href="/app/aide">Écrivez à l’équipe</a>.</p>`))

  app.get('/app/parrainage', async (req, reply) => {
    const days = (await platform()).referral_days
    if (!days) return page(req, reply, 'Parrainage', html`<p>Le parrainage n’est pas ouvert pour le moment.</p>`)
    const code = req.org.ref_code ?? (await one(pool, 'update orgs set ref_code = coalesce(ref_code, $2) where id = $1 returning ref_code', req.org.id, token(6)))!.ref_code
    const list = await many(pool, 'select name, created_at, referral_paid from orgs where referred_by = $1 order by id desc limit 100', req.org.id)
    const link = `${config.webUrl}/inscription?parrain=${code}`
    return page(req, reply, 'Parrainage', html`<section class="card"><p>Quand une personne inscrite avec votre lien paie son premier abonnement, vous recevez <b>${plural(days, 'jour')}</b> d’abonnement.</p>
      <pre class="cmd"><code>${link}</code></pre><div class="btns"><button type="button" class="btn quiet" data-copy=".cmd code">Copier le lien</button><a class="btn" target="_blank" rel="noopener" href="${whatsapp(`Je gère mes tickets Wi-Fi avec ${config.appName}. Pour essayer : ${link}`)}">Partager sur WhatsApp</a></div></section>
      ${list.length ? html`<section class="card"><h2>Vos filleuls</h2><ul class="rows">${list.map((o) => html`<li><div><b>${o.name}</b><small>Inscription le ${day(o.created_at, req.org.timezone)}</small></div><span>${o.referral_paid ? 'Jours reçus' : 'Pas encore abonné'}</span></li>`)}</ul></section>` : ''}`)
  })
}
