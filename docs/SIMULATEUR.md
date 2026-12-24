# Tout simuler sur un Mac, sans matériel

Une seule commande lance sur votre Mac la plateforme, un routeur MikroTik virtuel et un téléphone virtuel. Le téléphone n'a internet que par ce routeur, comme un vrai client.

Parcours complet essayé sous Linux (puce Intel/AMD). Il n'a pas encore été essayé sur un Mac.

| Élément | Où le trouver |
|---|---|
| Plateforme | http://localhost:3000 |
| Téléphone du client | http://localhost:6080 |
| Routeur, avec WinBox | `127.0.0.1`, utilisateur `admin`, mot de passe vide |

## 1. Installer deux logiciels

**Docker Desktop.** Regardez d'abord votre puce : menu Pomme, « À propos de ce Mac ».

- « Puce : Apple M… » : prenez la version *Apple silicon*.
- « Processeur : … Intel » : prenez la version *Intel chip*.

Téléchargez-le sur [la page Mac de Docker](https://docs.docker.com/desktop/setup/install/mac-install/), ouvrez-le et attendez qu'il indique qu'il tourne. Dans Settings, Resources, laissez-lui au moins 4 Go de mémoire.

**WinBox**, l'outil de MikroTik : prenez la version macOS sur [mikrotik.com/download/winbox](https://mikrotik.com/download/winbox). Il est facultatif, voir l'étape 4.

## 2. Lancer

Ouvrez l'application Terminal et collez :

```sh
git clone https://github.com/RedakArraid/hotspots.git
cd hotspots
docker compose -f docker-compose.sim.yml up --build
```

Si macOS propose d'installer les outils de développement pour `git`, acceptez puis recommencez.

Le premier lancement télécharge environ 1 à 2 Go. Le routeur met ensuite une à trois minutes à démarrer. Attendez le message **« Tout est prêt »** et laissez cette fenêtre ouverte.

## 3. Créer votre compte

1. Ouvrez http://localhost:3000 et créez un compte. Tout reste sur votre Mac.
2. Créez un forfait. Pour voir un ticket expirer vite, choisissez une durée de 5 minutes.
3. Routeurs, Ajouter un routeur. La page affiche une ligne à copier.

### Votre espace équipe

C'est l'espace de l'exploitant : vous, qui proposez la plateforme aux gérants. Dans une seconde fenêtre Terminal, dans le dossier `hotspots` :

```sh
docker compose -f docker-compose.sim.yml exec app node scripts/admin.ts vous@exemple.com "Votre nom"
```

Ouvrez le lien affiché et choisissez votre mot de passe. Prenez une autre adresse e-mail que celle de votre compte de gérant. Pour voir les deux espaces à la fois, ouvrez l'un des deux dans une fenêtre de navigation privée.

## 4. Relier le routeur

**Avec WinBox :** connectez-vous à `127.0.0.1` avec l'utilisateur `admin`, sans mot de passe. S'il demande un nouveau mot de passe, annulez. Ouvrez New Terminal, collez la ligne et validez.

**Sans WinBox :** ouvrez une seconde fenêtre Terminal, allez dans le dossier avec `cd hotspots`, puis tapez la commande suivante. Collez ensuite la ligne.

```sh
docker compose -f docker-compose.sim.yml exec simulateur routeur
```

La page de la plateforme change dès que le routeur répond.

## 5. Jouer le client

1. Créez un lot de quelques tickets et attendez qu'ils ne soient plus « en route ».
2. Ouvrez http://localhost:6080 : c'est l'écran du téléphone, sur la page de connexion.
3. Tapez le code d'un ticket. Le téléphone a maintenant internet.
4. Sur la plateforme, le ticket passe « En cours » et la vente apparaît, en moins d'une minute.

Autres essais :

| Essai | Comment |
|---|---|
| Achat en ligne | Vente en ligne, « Paiement fictif », ouvrez la vente. Sur le téléphone : « Voir les tarifs et acheter » |
| Deuxième client | `docker compose -f docker-compose.sim.yml exec simulateur nouveau-client` |
| Panne de la plateforme | `docker compose -f docker-compose.sim.yml stop app`, puis `start app`. Les tickets continuent et s'arrêtent à l'heure |
| Blocage, coupure, redémarrage | Page du routeur sur la plateforme |

## Arrêter et reprendre

- Arrêter : Ctrl+C dans la fenêtre du lancement. Tout est conservé.
- Reprendre : la même commande `docker compose … up`, plus rapide que la première fois.
- Tout effacer et repartir de zéro : `docker compose -f docker-compose.sim.yml down -v`.

## Ce que le simulateur ne montre pas

- **Le Wi-Fi.** Le téléphone est relié par un câble virtuel. La portée, les canaux et le hAP ax3 demandent le vrai appareil.
- **La vitesse.** La licence gratuite du routeur virtuel limite chaque port à 1 Mbit/s en envoi.
- **Un vrai paiement**, et la liaison HTTPS avec un nom de domaine.

La configuration du hotspot et les scripts sont ceux qui iront sur le vrai RB5009.

## En cas de problème

| Symptôme | À faire |
|---|---|
| « port is already allocated » | Un autre programme utilise 3000, 6080, 8080 ou 8291. Fermez-le et relancez |
| « Cannot connect to the Docker daemon » | Ouvrez Docker Desktop et attendez qu'il tourne |
| Le téléphone affiche une erreur | `docker compose -f docker-compose.sim.yml exec simulateur nouveau-client` |
| Vous avez donné un mot de passe à `admin` | Ajoutez `-e ROUTEUR_MDP=lemotdepasse` après `exec` pour la commande `routeur` |
| Le routeur reste « À relier » | Dans le terminal du routeur : `/log/print where message~"wifizone"` |

Le simulateur n'est ouvert qu'à votre Mac. Ne vous en servez pas en production : ses clés sont publiques.
