#!/bin/bash
set -euo pipefail
VERSION=7.25.3
SHA=ef2a64816834a4b178a7e21e2976377b3dd5c79dff4cba9d2e3deb3b0518b1d5
D=/donnees
mkdir -p "$D"; cd "$D"

if [ ! -f routeur.img ]; then
  if [ ! -f chr.zip ]; then
    echo "Téléchargement de RouterOS $VERSION (45 Mo)…"
    curl -fsSL --retry 3 -o chr.tmp "https://download.mikrotik.com/routeros/$VERSION/chr-$VERSION.img.zip"
    mv chr.tmp chr.zip
  fi
  echo "$SHA  chr.zip" | sha256sum -c --quiet || { rm -f chr.zip; echo "Téléchargement abîmé. Relancez."; exit 1; }
  unzip -p chr.zip > neuf.img && mv neuf.img routeur.img
  rm -f configure
fi

# Après un arrêt, il reste un espace réseau vide qui bloquerait le téléphone virtuel.
ip netns delete client 2>/dev/null || rm -f /run/netns/client
mkdir -p /dev/net; [ -e /dev/net/tun ] || mknod /dev/net/tun c 10 200
ip tuntap add tap0 mode tap
# Vu du routeur, 10.0.2.2 est ce conteneur : on y renvoie vers la plateforme.
socat TCP-LISTEN:3000,fork,reuseaddr TCP:app:3000 &
echo "Démarrage du routeur virtuel, une à trois minutes…"
qemu-system-x86_64 -cpu max -m 512 -display none -monitor none -serial null \
  -drive file=routeur.img,format=raw,if=virtio \
  -device virtio-net-pci,netdev=wan,mac=02:00:00:00:01:01 -netdev user,id=wan,hostfwd=tcp::2222-:22,hostfwd=tcp::8291-:8291,hostfwd=tcp::8080-:80 \
  -device virtio-net-pci,netdev=lan,mac=02:00:00:00:01:02 -netdev tap,id=lan,ifname=tap0,script=no,downscript=no &
qemu=$!
trap 'kill $qemu 2>/dev/null || true; exit 0' TERM INT

if [ ! -f configure ]; then
  until routeur ':put pret' 2>/dev/null | grep -q pret; do kill -0 $qemu; sleep 3; done
  mdp=$(tr -dc a-z0-9 </dev/urandom | head -c 12 || true)
  sed "s/wzTestPass \"CHANGEZ-MOI\"/wzTestPass \"$mdp\"/" /opt/routeur/rb5009-hotspot.rsc > /tmp/hotspot.rsc
  cp /opt/routeur/usine.rsc /tmp/usine.rsc
  for f in usine hotspot; do
    sshpass -p '' scp -q -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -P 2222 /tmp/$f.rsc admin@127.0.0.1:/
    routeur "/import $f.rsc; /file/remove $f.rsc"
  done
  # Le téléphone virtuel est branché directement, sans borne Wi-Fi ni VLAN.
  routeur '/interface/bridge/port/set [find where interface=ether2] pvid=20; /interface/bridge/vlan/set [find where vlan-ids=20] tagged=bridge untagged=ether2'
  [ "$(routeur ':put [:len [/ip/hotspot/find where name="hotspot-wifizone"]]' | tr -dc 0-9)" = 1 ] || { echo "La configuration du routeur a échoué."; exit 1; }
  touch configure
fi

rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
Xvnc :1 -geometry 500x820 -depth 24 -SecurityTypes None -localhost yes >/tmp/vnc.log 2>&1 &
sleep 1
DISPLAY=:1 openbox >/dev/null 2>&1 &
printf '<!doctype html><meta http-equiv="refresh" content="0;url=vnc.html?autoconnect=1&resize=scale">' > /usr/share/novnc/index.html
websockify --web=/usr/share/novnc 6080 127.0.0.1:5901 >/tmp/web.log 2>&1 &
for i in $(seq 1 40); do nouveau-client && break; sleep 5; done
cat <<'M'

  Tout est prêt.
    Plateforme        http://localhost:3000
    Téléphone client  http://localhost:6080
    WinBox            127.0.0.1   utilisateur admin, sans mot de passe
M
wait $qemu
