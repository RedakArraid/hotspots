# Relier un routeur MikroTik

Il faut RouterOS 7.19 ou plus récent : les versions plus anciennes ne vérifient pas seules les certificats HTTPS.

## 1. Avoir un hotspot en place

**Votre routeur a déjà un hotspot** (MikhMon ou autre) : passez à l'étape 2. Vos utilisateurs actuels ne sont pas modifiés ; ceux de MikhMon s'importent ensuite depuis la page du routeur. Seules les pages `login.html` et `status.html` sont remplacées.

**Votre routeur n'a pas de hotspot** : à l'étape 2, touchez « Créer aussi le hotspot » sur la page qui affiche la ligne. Essayez d'abord sur un appareil sans clients.

**RB5009 et hAP ax3 neufs** : le dossier `routeros/base` contient leur configuration complète.

1. Mettez les deux appareils à jour : System, Packages, Check For Updates, canal stable.
2. Sur le RB5009, tapez `/system/device-mode/print`. Si `hotspot` est à `no`, tapez `/system/device-mode/update hotspot=yes`, puis débranchez et rebranchez l'alimentation dans les 5 minutes. MikroTik exige ce geste.
3. Remplissez la partie « A MODIFIER » de `rb5009-hotspot.rsc`, glissez le fichier dans Files, puis tapez `/import rb5009-hotspot.rsc verbose=yes`.
4. Remplissez `hap-ax3.rsc`, glissez-le dans Files, puis tapez `/system/reset-configuration no-defaults=yes run-after-reset=hap-ax3.rsc`.
5. Branchez : box vers ether1 du RB5009, ether2 du RB5009 vers ether1 du hAP ax3.
6. Supprimez les deux fichiers de Files : ils contiennent des mots de passe.

Le pays du Wi-Fi (`wzPays`) doit être celui où se trouve la borne : `France` pour un essai en France, `Ivory Coast` en Côte d'Ivoire. Pour le Bénin, vérifiez avec la touche Tab que RouterOS le propose. Changez-le quand vous déplacez la borne.

## 2. Coller la ligne d'installation

Sur la plateforme : Routeurs, Ajouter un routeur. Copiez la ligne affichée, collez-la dans New Terminal de WinBox. La page change dès que le routeur répond.

Cette ligne installe :

| Élément | Rôle |
|---|---|
| `wz-agent` | Contacte la plateforme toutes les 30 secondes, toutes les 10 pendant un achat |
| `wz-tick` | Coupe chaque minute les tickets arrivés à leur fin |
| `wz-login` | Fixe la fin d'un ticket à sa première connexion |
| Walled garden | Laisse voir la plateforme et la page de paiement avant connexion |
| NTP | Met le routeur à l'heure |

## 3. Vérifier

- [ ] Le routeur est « En ligne » sur la plateforme.
- [ ] Créez un lot de 2 tickets : il cesse d'être « en route » en moins d'une minute.
- [ ] Un téléphone sur le Wi-Fi client voit la page de connexion, et un code donne accès à internet.
- [ ] Le ticket passe « En cours » et la vente apparaît sur l'accueil.
- [ ] Débranchez internet du RB5009 : le téléphone reste connecté au Wi-Fi, et le routeur passe hors ligne après 3 minutes.

## Comment les tickets expirent

La fin est écrite dans le commentaire du ticket sur le routeur, à la première connexion. `wz-tick` coupe le ticket à cette heure, avec ou sans plateforme. En secours, RouterOS limite aussi la durée de connexion cumulée (`limit-uptime`).

Après une coupure de courant, un MikroTik peut avoir une mauvaise heure. Les scripts attendent que l'heure soit confirmée par NTP ou par la plateforme avant de couper ou de démarrer un décompte. Un client ne perd donc pas de temps par erreur.

## Ce qui a été essayé

Sur RouterOS 7.25.3 virtuel (CHR), le 24 décembre 2026 : `rb5009-hotspot.rsc`, l'installation, 300 tickets, la connexion d'un client, la fin d'un ticket pendant que la plateforme était éteinte, un achat avec le paiement fictif, le blocage, la coupure, le redémarrage, `uninstall.rsc`, l'import de 131 tickets MikhMon, l'installation guidée sur un routeur vide, la réservation au premier téléphone, la recharge d'un client, la durée illimitée, la page de connexion personnalisée et 100 clients à la fois.

Pas encore essayé : le Wi-Fi du hAP ax3 (seule la syntaxe de `hap-ax3.rsc` est vérifiée), le Wi-Fi créé par l'installation guidée, la mise à jour de RouterOS depuis la plateforme, les deux appareils réels, et la liaison en HTTPS avec un vrai certificat. La marche à suivre est dans [ESSAIS.md](ESSAIS.md).

## En cas de problème

| Symptôme | À faire |
|---|---|
| Le routeur n'apparaît pas | `/log/print where message~"wifizone"` affiche la raison |
| Erreur de certificat | Vérifiez l'heure (`/system/clock/print`) et la version de RouterOS |
| « Heure pas encore confirmée » | `/system/ntp/client/print` doit indiquer `synchronized` |
| La page de paiement ne s'ouvre pas | Ajoutez son adresse : `/ip/hotspot/walled-garden/add dst-host=... comment="wifizone"` |
| Routeur remplacé ou remis à zéro | Page du routeur, « Relier à nouveau » : les tickets y sont recréés |
| Revenir en arrière | Importez `routeros/uninstall.rsc`, puis `/ip/hotspot/reset-html` |

## Essai avec la plateforme sur un ordinateur

Avec `docker-compose.dev.yml`, lancez `PUBLIC_URL=http://ADRESSE-DU-PC:3000 docker compose -f docker-compose.dev.yml up --build -d`. Le routeur doit pouvoir joindre cette adresse. Les tickets fonctionnent, mais pas l'achat en ligne depuis un téléphone client : la configuration du RB5009 interdit aux clients d'atteindre le réseau privé.
