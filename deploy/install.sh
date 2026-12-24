#!/bin/sh
# Prépare .env avec des secrets neufs, puis démarre la plateforme.
# Usage : ./deploy/install.sh https://wifi.mondomaine.com
# Serveur partagé où Traefik tourne déjà : ./deploy/install.sh https://mondomaine.com traefik
set -eu
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "Installez d'abord Docker : https://docs.docker.com/engine/install/"; exit 1; }

if [ ! -f .env ]; then
  url="${1:-}"
  case "$url" in https://*) ;; *) echo "Usage : ./deploy/install.sh https://wifi.mondomaine.com"; exit 1 ;; esac
  umask 077
  hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
  sed -e "s|^PUBLIC_URL=.*|PUBLIC_URL=${url%/}|" -e "s|^APP_KEY=.*|APP_KEY=$(hex 32)|" -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$(hex 24)|" .env.example > .env
  if [ "${2:-}" = traefik ]; then
    # Serveur partagé : lu par toutes les commandes docker compose lancées dans ce dossier.
    domain="${url#https://}"
    printf '\nCOMPOSE_FILE=docker-compose.yml:docker-compose.traefik.yml\nDOMAIN=%s\n' "${domain%/}" >> .env
  fi
  echo "Fichier .env créé. Gardez-en une copie en lieu sûr : sans APP_KEY, les clés de paiement enregistrées sont perdues."
fi
mkdir -p backups
docker compose up -d --build
echo "Plateforme démarrée : $(grep '^PUBLIC_URL=' .env | cut -d= -f2-)"
echo "Créez votre accès d'équipe : docker compose exec app node scripts/admin.ts vous@exemple.com \"Votre nom\""
