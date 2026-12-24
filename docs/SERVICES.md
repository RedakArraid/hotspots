# Brancher les services

## Telegram

1. Dans Telegram, écrivez à `@BotFather`, envoyez `/newbot` et suivez les questions.
2. Copiez le jeton dans `TELEGRAM_BOT_TOKEN` du fichier `.env`, puis `docker compose up -d`.
3. Chaque gérant relie son téléphone depuis Réglages, Alertes Telegram.

L'équipe relie le sien depuis Plateforme, Alertes de l'équipe : demandes d'aide, nouveaux comptes et abonnements payés.

## Alertes WhatsApp

WhatsApp n'autorise une entreprise à écrire la première qu'avec un compte professionnel et un modèle de message approuvé. Meta facture chaque message remis : ces frais sont pour l'exploitant de la plateforme.

1. Sur developers.facebook.com, créez une application, ajoutez WhatsApp et enregistrez un numéro d'envoi.
2. Dans WhatsApp Manager, créez un modèle de catégorie Utilité, en français, avec une seule variable et du texte des deux côtés. Par exemple : `Alerte de votre zone Wi-Fi : {{1}} Détails sur la plateforme.` Attendez son approbation.
3. Créez un jeton permanent d'utilisateur système, avec le droit `whatsapp_business_messaging`.
4. Dans `.env`, remplissez `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` (l'identifiant du numéro, pas le numéro) et `WHATSAPP_TEMPLATE` (le nom du modèle), puis `docker compose up -d`.
5. Chaque gérant relie son numéro dans Réglages, Alertes. Un code lui est envoyé : sans confirmation, rien d'autre ne part.

Cette liaison est écrite d'après la documentation de Meta et essayée contre un serveur simulé. **Elle n'a pas encore servi avec un vrai compte.**

## E-mails

Ils servent au mot de passe oublié, aux rappels d'abonnement et aux demandes d'aide. Dans `.env`, remplissez `SMTP_URL` et `MAIL_FROM` avec les accès de votre fournisseur d'e-mail, puis relancez. Sans eux, l'équipe crée à la main les liens de nouveau mot de passe.

## Paiement en ligne avec pawaPay

Chaque gérant utilise son propre compte marchand pawaPay. La plateforme demande un paiement et vérifie son état, mais l'argent va directement au gérant.

1. Ouvrez un compte sur pawapay.io et commencez par l'environnement d'essai (sandbox).
2. Créez une clé API dans son tableau de bord.
3. Sur la plateforme : Vente en ligne, mode Essai, collez la clé.
4. Recopiez l'adresse de notification dans le tableau de bord pawaPay, pour les dépôts (deposits).
5. Faites un achat d'essai depuis un téléphone relié au Wi-Fi client.
6. Passez en mode réel avec la clé de production.

Un code n'est remis qu'après confirmation par le serveur de pawaPay. Une notification reçue déclenche une vérification, mais n'est jamais crue sur parole. Si elle se perd, la plateforme vérifie elle-même.

| État d'un paiement | Sens |
|---|---|
| En attente | Le client n'a pas encore validé |
| Payé | L'argent est reçu, le ticket est créé |
| Refusé, Abandonné | Rien n'a été débité |
| À vérifier | Montant différent ou attente anormale : comparez avec le tableau de bord du prestataire |

pawaPay ne liste pas Celtiis (Bénin) dans sa grille relevée en décembre 2026.

## FedaPay et Paystack

| Prestataire | Pays ouverts ici | Clé à coller |
|---|---|---|
| FedaPay | Côte d'Ivoire, Bénin, Sénégal, Togo, Burkina Faso, Mali, Niger, Guinée | Clé secrète, d'essai ou réelle |
| Paystack | Côte d'Ivoire, Ghana, Nigeria, Kenya | Clé secrète : `sk_test_…` pour l'essai, `sk_live_…` en réel |

La marche à suivre est la même que pour pawaPay, et l'adresse de notification est commune. Si un gérant active plusieurs prestataires, le client choisit au moment de payer.

Un routeur relié avant l'ajout de ces prestataires bloque leur page de paiement : ouvrez sa page et choisissez « Relier à nouveau ».

Ces deux liaisons sont écrites d'après la documentation des prestataires et essayées contre des serveurs simulés. **Aucune n'a encore servi avec un vrai compte** : faites un achat d'essai avant d'ouvrir la vente. Il en va de même pour pawaPay.
