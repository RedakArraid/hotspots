# Wifizone

Plateforme de gestion de zones Wi-Fi payantes, pour routeurs MikroTik. Un gérant y crée ses tickets, les confie à des vendeurs, suit sa caisse site par site et peut vendre en ligne par Mobile Money.

Lancement prévu en Côte d'Ivoire et au Bénin. Les autres pays s'ouvrent par configuration.

## Fonctions

| Domaine | Fonctions |
|---|---|
| Routeurs | Ajout en collant une ligne dans WinBox, installation guidée du hotspot, import depuis MikhMon, état, diagnostic, actions groupées, mise à jour de RouterOS, historique des coupures |
| Forfaits | Prix, durée ou sans limite, vitesse, nombre d'appareils, volume maximum, ticket réservé au premier téléphone |
| Tickets | Lots de 1 à 1 000, valables sur un ou tous les routeurs, impression avec QR code, suspension, temps rendu après une coupure |
| Clients | Identifiant permanent, recharge, relance par WhatsApp, liste de tous les connectés, appareils bloqués ou toujours autorisés |
| Vendeurs | Tickets confiés, commission, dette, versements, reçus, et leur propre accès pour vendre depuis leur téléphone |
| Ventes | Rapports PDF et Excel, bénéfice par routeur, ventes par heure, affluence, clients fidèles |
| Vente en ligne | pawaPay, FedaPay ou Paystack, sur le compte marchand du gérant ; le client choisit |
| Fermetures | Plages horaires choisies par le gérant : le routeur coupe et refuse les clients tout seul, même sans internet |
| Fidélité | Un ticket offert tous les N achats en ligne d'un même appareil |
| Page de connexion | Couleurs, logo, annonce, prix affichés, aperçu et retour à une ancienne version |
| Associés | Gérant, technicien ou lecture seule, limités à certains routeurs si besoin |
| Alertes | Dans la plateforme et sur Telegram, au choix du gérant |
| Interface | Recherche partout, premiers pas, thème clair ou sombre par personne, connexion par e-mail ou téléphone |
| Services | Demandes d'installation à distance, suivies par l'équipe |
| Sécurité | Double vérification, alerte de nouvel appareil, journal impossible à modifier, dépannage par l'équipe avec accord du gérant |
| Application mobile | Android et iOS, pour les gérants et les vendeurs. Le vendeur peut vendre sans réseau |
| Équipe | Comptes, abonnements payés en ligne, tarifs publics, parrainage, démonstration publique, pages légales |

Trois choix importants :

- **Les tickets expirent sur le routeur.** Si la plateforme tombe, les tickets déjà envoyés se vendent, fonctionnent et s'arrêtent à l'heure.
- **L'argent des gérants ne passe jamais par la plateforme.** Chaque gérant branche son propre compte marchand.
- **Le routeur appelle la plateforme, jamais l'inverse.** Aucune adresse IP publique ni redirection de port n'est nécessaire.

## Installer en production

Il faut un serveur Linux avec [Docker](https://docs.docker.com/engine/install/) (1 Go de mémoire suffit pour commencer) et un nom de domaine qui pointe vers lui, ports 80 et 443 ouverts.

```sh
git clone https://github.com/RedakArraid/hotspots.git
cd hotspots
./deploy/install.sh https://wifi.mondomaine.com
docker compose exec app node scripts/admin.ts vous@exemple.com "Votre nom"
```

La dernière commande affiche un lien pour choisir le mot de passe de l'équipe. Le certificat HTTPS est obtenu automatiquement.

**Serveur partagé avec d'autres sites, où Traefik tient déjà les ports 80 et 443 :** `./deploy/install.sh https://mondomaine.com traefik`. Le réseau Docker `traefik-public` et le fournisseur de certificats `letsencrypt` doivent exister ; sinon, adaptez `docker-compose.traefik.yml`. Faites aussi pointer `www` et `api` vers le serveur : l’API répond sur `https://api.mondomaine.com/v1`.

**Comptes de test**, un par rôle : `docker compose exec app node scripts/comptes-test.ts`. Fermez-les avant d'ouvrir au public avec la même commande suivie de `--fermer`.

Ensuite : [relier un routeur](docs/ROUTEUR.md), [brancher les paiements et Telegram](docs/SERVICES.md), [exploiter et sauvegarder](docs/EXPLOITATION.md), et [les essais à faire avec le vrai matériel](docs/ESSAIS.md).

## Essayer sans matériel

**Avec un routeur MikroTik et un téléphone virtuels**, sur un Mac : suivez [docs/SIMULATEUR.md](docs/SIMULATEUR.md).

**Avec des données de démonstration seulement :**

```sh
docker compose -f docker-compose.dev.yml up --build -d
docker compose -f docker-compose.dev.yml exec app node scripts/demo.ts
```

La seconde commande crée un compte de démonstration avec trois routeurs simulés et affiche ses identifiants. Ouvrez http://localhost:3000.

## Application mobile

Le dossier `mobile/` contient une seule application pour Android et iOS. L'essayer sur un téléphone, puis la publier : [docs/APPLICATION.md](docs/APPLICATION.md).

## Développer

Node.js 22.18 ou plus récent et PostgreSQL 16 ou plus récent. Le TypeScript s'exécute sans compilation.

```sh
npm ci
cp .env.example .env      # remplir PUBLIC_URL, APP_KEY et ajouter DATABASE_URL
npm run dev
npm run typecheck
TEST_DATABASE_URL=postgres://utilisateur:motdepasse@localhost:5432/postgres npm test
```

Les tests créent puis suppriment leur propre base. L'utilisateur doit donc pouvoir créer une base.

| Dossier | Contenu |
|---|---|
| `src/` | Application : `agent.ts` parle aux routeurs, `payments.ts` aux prestataires, `routes/` contient les pages |
| `src/countries.ts` | Fiche de chaque pays : devise, téléphone, paiements, règles |
| `routeros/agent/` | Scripts installés sur les routeurs |
| `routeros/base/` | Configuration complète d'un RB5009 et d'un hAP ax3 |
| `mobile/` | Application Android et iOS (React Native, Expo) |
| `simulateur/` | Routeur RouterOS et téléphone virtuels |
| `migrations/` | Structure de la base, appliquée au démarrage |

## Ouvrir un pays

Ajoutez une ligne dans `src/countries.ts`. Sans prestataire de paiement, les tickets imprimés et les vendeurs fonctionnent. Pour un nouveau prestataire, écrivez un module sur le modèle de `src/pay/pawapay.ts`, déclarez-le dans `src/payments.ts`, puis ajoutez ses adresses à `PAYMENT_HOSTS` dans `src/routeros.ts`.

## Avant d'ouvrir au public

Vendre un accès internet est réglementé. En Côte d'Ivoire, l'ARTCI interdit de revendre un abonnement privé sans licence ou autorisation. Au Bénin, l'ARCEP demande une déclaration pour un lieu unique et une autorisation au-delà. Faites confirmer votre situation par écrit.
