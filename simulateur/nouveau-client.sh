#!/bin/bash
# Remplace le téléphone virtuel par un autre : nouvelle adresse MAC, navigateur vide.
set -euo pipefail
N="ip netns exec client"
pkill -x chromium || true
ip netns add client 2>/dev/null || true
# L'interface change d'espace réseau une seule fois.
if ip link show tap0 >/dev/null 2>&1; then ip link set tap0 netns client; fi
mac=$(printf '02:%02x:%02x:%02x:%02x:%02x' $((RANDOM % 256)) $((RANDOM % 256)) $((RANDOM % 256)) $((RANDOM % 256)) $((RANDOM % 256)))
$N ip link set lo up
$N ip addr flush dev tap0
$N ip link set tap0 down
$N ip link set tap0 address "$mac" up
mkdir -p /etc/netns/client
cat > /tmp/dhcp.sh <<'S'
#!/bin/sh
[ "$1" = bound ] || exit 0
ip addr add "$ip/$mask" dev "$interface"
ip route replace default via "$router"
echo "nameserver $dns" > /etc/netns/client/resolv.conf
S
chmod +x /tmp/dhcp.sh
$N busybox udhcpc -i tap0 -n -q -t 10 -s /tmp/dhcp.sh >/dev/null 2>&1 || { echo "Le Wi-Fi client ne répond pas encore. Réessayez dans une minute."; exit 1; }
rm -rf /tmp/telephone
# --no-sandbox : le conteneur isole déjà ce navigateur, qui sert seulement aux essais.
DISPLAY=:1 setsid ip netns exec client chromium --no-sandbox --user-data-dir=/tmp/telephone --no-first-run \
  --test-type --disable-features=Translate,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable --lang=fr --accept-lang=fr --window-position=0,0 --window-size=500,820 \
  http://wifizone.lan/login >/tmp/chromium.log 2>&1 </dev/null &
echo "Téléphone virtuel prêt, adresse MAC $mac : http://localhost:6080"
