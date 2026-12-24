# Wifizone

Plateforme de gestion de zones Wi-Fi payantes, pour routeurs MikroTik. Un gérant y crée ses tickets, les confie à des vendeurs, suit sa caisse site par site et peut vendre en ligne par Mobile Money.

Lancement prévu en Côte d'Ivoire et au Bénin. Les autres pays s'ouvrent par configuration.

## Ce que fait la première version

| Domaine | Fonctions |
|---|---|
| Routeurs | Ajout en collant une ligne dans WinBox, état, clients connectés, déconnexion, redémarrage, historique des coupures |
| Forfaits | Prix, durée, vitesse, nombre d'appareils, volume maximum |
| Tickets | Lots de 1 à 1 000, impression avec QR code, recherche, suppression groupée, alerte de stock |
| Vendeurs | Tickets confiés, commission, dette calculée à chaque ticket utilisé, versements, reçus, rappel WhatsApp |
| Ventes | Par jour, routeur, vendeur et forfait, export pour Excel |
| Vente en ligne | Paiement par pawaPay sur le compte marchand du gérant, code remis après confirmation |
| Alertes | Routeur hors ligne ou revenu, vente en ligne, sur Telegram |
| Sécurité | Double vérification, blocage d'appareils, journal impossible à modifier |
| Aide | Demandes suivies, avec le nom de la personne qui s'en occupe |
| Équipe | Comptes, abonnements, limites de routeurs, réponses aux demandes |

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

Ensuite : [relier un routeur](docs/ROUTEUR.md), [brancher les paiements et Telegram](docs/SERVICES.md), [exploiter et sauvegarder](docs/EXPLOITATION.md).

## Essayer sans matériel

**Avec un routeur MikroTik et un téléphone virtuels**, sur un Mac : suivez [docs/SIMULATEUR.md](docs/SIMULATEUR.md).

**Avec des données de démonstration seulement :**

```sh
docker compose -f docker-compose.dev.yml up --build -d
docker compose -f docker-compose.dev.yml exec app node scripts/demo.ts
```

La seconde commande crée un compte de démonstration avec trois routeurs simulés et affiche ses identifiants. Ouvrez http://localhost:3000.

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
| `simulateur/` | Routeur RouterOS et téléphone virtuels |
| `migrations/` | Structure de la base, appliquée au démarrage |

## Ouvrir un pays

Ajoutez une ligne dans `src/countries.ts`. Sans prestataire de paiement, les tickets imprimés et les vendeurs fonctionnent. Pour un nouveau prestataire, écrivez un module sur le modèle de `src/pay/pawapay.ts`, déclarez-le dans `src/payments.ts`, puis ajoutez ses adresses à `PAYMENT_HOSTS` dans `src/routeros.ts`.

## Avant d'ouvrir au public

Vendre un accès internet est réglementé. En Côte d'Ivoire, l'ARTCI interdit de revendre un abonnement privé sans licence ou autorisation. Au Bénin, l'ARCEP demande une déclaration pour un lieu unique et une autorisation au-delà. Faites confirmer votre situation par écrit.
