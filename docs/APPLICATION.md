# Application mobile

Une seule application, écrite une fois en React Native avec [Expo](https://docs.expo.dev/), pour Android (7 ou plus récent) et iPhone (iOS 16.4 ou plus récent). Elle s'ouvre sur deux espaces :

| Espace | Contenu |
|---|---|
| Vendeur | Vendre un ticket, l'envoyer par WhatsApp, SMS ou QR code, ses ventes, ce qu'il doit |
| Gérant | Ventes, routeurs, tickets, vendeurs, encaissements, alertes, selon ses droits sur le site |

Le client final n'installe rien : il garde la page de connexion du Wi-Fi. La création des forfaits, l'ajout de routeurs, l'impression, les paiements et les réglages restent sur le site.

## Sans réseau

- **Vendeur** : les prochains tickets de chaque forfait (60 au plus) sont gardés sur son téléphone. Il continue à vendre pendant une coupure, et les ventes partent toutes seules au retour du réseau. Créer un nouveau ticket demande du réseau.
- **Gérant** : l'application montre les derniers chiffres lus et leur âge. Les actions demandent du réseau.
- Un envoi répété après une réponse perdue n'est compté qu'une fois, y compris un encaissement.
- Si deux téléphones ouvrent le même compte vendeur, celui qui est hors ligne peut donner un ticket déjà vendu par l'autre. Il en est averti au retour du réseau. Donnez plutôt un accès par personne.

## L'essayer sur un vrai téléphone

Le téléphone et le Mac doivent être sur le même Wi-Fi.

### 1. Lancer la plateforme pour le téléphone

Il faut Docker Desktop, et [Node.js](https://nodejs.org/) 22.18 ou plus récent. Dans le dossier `hotspots` :

```sh
export ADRESSE=$(ipconfig getifaddr en0)
echo $ADRESSE
```

Le Mac affiche son adresse, par exemple `192.168.1.20`. Si rien ne s'affiche, elle se trouve dans Réglages Système, Wi-Fi, Détails.

**Avec des ventes et des routeurs inventés**, le plus rapide :

```sh
PUBLIC_URL=http://$ADRESSE:3000 docker compose -f docker-compose.dev.yml up --build -d
docker compose -f docker-compose.dev.yml exec app node scripts/demo.ts
```

La seconde commande affiche l'e-mail et le mot de passe du gérant. Laissez-la tourner : elle fait vivre les routeurs. Si elle répond que la base contient déjà des comptes, effacez cette base d'essai avec `docker compose -f docker-compose.dev.yml down`, puis recommencez.

**Avec le simulateur de routeur** ([SIMULATEUR.md](SIMULATEUR.md)), et le compte que vous y avez déjà : `docker compose -f docker-compose.sim.yml up --build`, dans la même fenêtre que la ligne `export`. Le site s'ouvre alors à l'adresse du Mac, plus à `localhost`.

La plateforme d'essai est visible de tout votre Wi-Fi, avec des clés publiques. Faites-le chez vous, pas sur un réseau partagé.

### 2. Ouvrir l'application avec Expo Go

1. Installez **Expo Go** depuis l'App Store ou Google Play.
2. Dans une autre fenêtre Terminal :

   ```sh
   cd hotspots/mobile
   npm install
   npm start
   ```

3. Visez le QR code affiché : avec l'appareil photo sur iPhone, depuis Expo Go sur Android. Acceptez l'accès au réseau local.
4. Dans l'application, tapez l'adresse du Mac avec le port, par exemple `192.168.1.20:3000`.

Pour jouer le vendeur : comme gérant, ouvrez un vendeur, « Donner un accès », ouvrez le lien et choisissez un mot de passe. Déconnectez-vous, puis entrez comme vendeur avec son numéro. Coupez ensuite le Wi-Fi du téléphone et vendez un ticket.

**« Project is incompatible »** : Expo Go des magasins suit la dernière version d'Expo. Ce projet utilise la 58. Le passage des magasins à la 59 est annoncé pour début janvier 2027. Ensuite, sur Android, installez Expo Go 58 depuis [expo.dev/go](https://expo.dev/go) ; sur iPhone, utilisez l'installation directe ci-dessous.

### 3. Installer la vraie application, sans Expo Go

Téléphone branché au Mac par câble, dans `hotspots/mobile` :

| Téléphone | Il faut | Commande |
|---|---|---|
| Android | [Android Studio](https://developer.android.com/studio), et le débogage USB activé sur le téléphone | `npx expo run:android --device` |
| iPhone | Xcode 26.4 ou plus récent, et un compte Apple gratuit | `npx expo run:ios --device` |

Avec un compte Apple gratuit, l'application s'arrête après 7 jours et ne va que sur vos propres appareils. Il suffit de relancer la commande.

## Publier, plus tard

Rien n'est publié pour l'instant. Il faudra :

| À fournir | Détail |
|---|---|
| La plateforme en ligne, en `https` | Les équipes de contrôle des magasins ouvrent l'application et doivent pouvoir s'y connecter |
| Compte [Google Play Console](https://play.google.com/console/signup) | 25 $ une seule fois, pièce d'identité. Un compte personnel récent doit d'abord faire essayer l'application par 12 personnes pendant 14 jours |
| Compte [Apple Developer](https://developer.apple.com/programs/enroll/) | 99 $ par an. Au nom d'une société, Apple demande aussi un numéro D-U-N-S, gratuit |
| Un compte d'essai pour le contrôle | Un gérant et un vendeur, avec quelques ventes |
| L'adresse de la page Confidentialité | Elle existe sur le site, dès que vos informations légales sont remplies |

À décider avant la première publication, car on ne peut plus le changer ensuite : l'identifiant `com.redakarraid.wifizone`, dans `mobile/app.json`. Le nom et l'icône, eux, se changent à tout moment.

Pour que personne n'ait à taper l'adresse du serveur, l'application publiée utilise celle de `mobile/.env.production` : `https://api.digitalwifizone.com`. Changez-la pour une autre plateforme. Pendant les essais avec Expo Go, l'adresse se tape : celle du site ou celle de l'API, les deux marchent.

Les clés de signature (`.jks`, `.p8`, `.p12`) ne vont jamais dans Git, et sont exclues par `mobile/.gitignore`.

## Pas encore fait

- **Notifications** quand l'application est fermée. Elles demandent un compte Firebase (Google) et le compte Apple payant. D'ici là, les alertes arrivent sur Telegram.

## Comment ça marche

- Avec une adresse en `api.`, toutes les demandes partent sous `/v1` et les liens ouvrent le site, à la même adresse sans `api.` (`mobile/src/lib/address.ts`).
- L'application lit `/api/v1/…` (`src/routes/api.ts`). Ses actions passent par les mêmes adresses que le site, donc par les mêmes règles et le même journal (`src/mobile.ts`).
- La session est un jeton gardé dans le coffre du téléphone. Elle dure 90 jours pour un gérant, 60 pour un vendeur. Changer le mot de passe du gérant ou suspendre le vendeur la coupe.
- L'application refuse une adresse en `http`, sauf sur un réseau local.

```sh
cd mobile
npm run typecheck
npm test
```
