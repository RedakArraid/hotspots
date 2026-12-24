#!/bin/bash
# Terminal du routeur virtuel : une commande en argument, ou une par ligne.
ros() {
  sshpass -p "${ROUTEUR_MDP:-}" ssh -n -q -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=8 -p 2222 admin@127.0.0.1 "$@"
}
if [ $# -gt 0 ]; then ros "$@"; exit; fi
echo "Collez une commande puis validez. Ctrl+D pour quitter."
while read -r -e -p 'routeur> ' ligne; do
  [ -z "$ligne" ] || ros "$ligne" || echo "Le routeur ne répond pas ou a refusé. Avez-vous changé son mot de passe ?"
done
echo
