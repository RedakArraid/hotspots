# Essais à faire avec le vrai matériel

Tout ce qui pouvait être simulé l'a été (résultats en bas de page). Il reste ces essais, dans l'ordre. Arrêtez-vous au premier qui échoue et notez ce que vous voyez.

Il vous faut : le RB5009, le hAP ax3, un ordinateur avec WinBox, deux téléphones, et la plateforme installée sur un serveur avec un nom de domaine.

## 1. Les deux routeurs, 1 heure, possible en France

- [ ] Configurez les deux appareils en suivant [ROUTEUR.md](ROUTEUR.md). Le pays du Wi-Fi est celui où vous êtes.
- [ ] Reliez le RB5009 à la plateforme : il passe « En ligne ». C'est aussi le premier essai de la liaison HTTPS avec un vrai certificat.
- [ ] Ouvrez son diagnostic : toutes les lignes affichent « Bon ».

## 2. Le Wi-Fi, 1 heure, possible en France

- [ ] Les deux réseaux Wi-Fi, privé et clients, apparaissent sur un téléphone.
- [ ] Un iPhone et un Android ouvrent seuls la page de connexion.
- [ ] Un ticket donne accès à internet. Un forfait à 2 Mbit/s donne environ 2 Mbit/s sur un site de mesure.
- [ ] Un client n'atteint ni votre box, ni l'administration du routeur.
- [ ] Marchez avec le téléphone : notez la distance où la page ne s'ouvre plus.

## 3. Les pannes, 30 minutes, possible en France

- [ ] Débranchez internet 15 minutes : l'alerte arrive, puis le temps est rendu aux tickets en cours.
- [ ] Débranchez le courant du RB5009 : au retour, les tickets marchent et leur fin est juste.
- [ ] Si vous utilisez l'installation guidée sur un routeur avec Wi-Fi intégré, essayez-la d'abord sur un appareil sans clients : cette partie n'a pas pu être simulée.

## 4. Un vrai paiement, avec un numéro Mobile Money ivoirien ou béninois

- [ ] Ouvrez un compte marchand chez un prestataire (voir [SERVICES.md](SERVICES.md)) et faites d'abord un achat en mode essai.
- [ ] Passez en réel avec un forfait à petit prix. Achetez depuis le Wi-Fi client **sans autre internet sur le téléphone** : la page de paiement doit s'ouvrir avant toute connexion.
- [ ] Le code s'affiche, le montant arrive sur votre compte marchand, la vente apparaît sur la plateforme.
- [ ] Refusez un second paiement : aucun code n'est remis.
- [ ] Refaites ces essais pour l'abonnement d'un gérant, avec le compte marchand de l'équipe.

## 5. Une centaine de clients, sur le premier site

- [ ] Commencez avec 10 à 20 vrais clients pendant une soirée, puis augmentez.
- [ ] Aux heures pleines, regardez l'affluence sur la plateforme, et dans WinBox le processeur (System, Resources) et le nombre d'appareils par bande Wi-Fi.
- [ ] Une seule borne pour 100 téléphones risque d'être juste, surtout en 2,4 GHz. Si les clients au loin se plaignent, ajoutez une borne avant de changer de routeur.

## Ce qui a été simulé

Le 24 décembre 2026, avec RouterOS 7.25.3 virtuel sur un seul processeur émulé, et des clients reliés par câble virtuel :

| Essai simulé | Résultat |
|---|---|
| 100 clients se connectent au même instant | 100 acceptés, le plus lent en 6 secondes |
| Ces 100 clients chargent des pages pendant une minute | 393 réussies sur 393. Lent (11 s en médiane) car la licence d'essai limite à 1 Mbit/s |
| 100 tickets finissent au même instant | Tous coupés en un peu plus d'une minute |
| 100 achats au même instant, paiement fictif | 100 codes différents remis, en environ une demi-seconde |
| 300 routeurs de 100 clients chacun, simulés sans RouterOS | Aucun échange raté, 15 ms ou moins pour 95 % d'entre eux |

Ces chiffres disent que les scripts et la plateforme tiennent la charge. Ils ne disent rien de la portée, des interférences ni de la vitesse du vrai Wi-Fi.
