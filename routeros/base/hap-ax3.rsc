# hAP ax3 : point d'acces Wi-Fi seul, le RB5009 fait tout le reste.
# ether1 = cable vers ether2 du RB5009.
# A lancer avec :
# /system/reset-configuration no-defaults=yes run-after-reset=hap-ax3.rsc

# ----- A MODIFIER -----
# Pays ou se trouve la borne, seul reglage qui change d'un pays a l'autre.
# Cote d'Ivoire : "Ivory Coast"
# Benin : "Benin" si RouterOS le propose (voir le guide, il peut manquer)
:global wzPays "CHANGEZ-MOI"
# Wi-Fi prive : nom et mot de passe (8 caracteres minimum)
:global wzSsidPrive "Prive"
:global wzPassPrive "CHANGEZ-MOI"
# Wi-Fi des clients, sans mot de passe : la page de connexion fait le controle
:global wzSsidClients "WIFIZONE"
# ----- FIN -----

# Attendre que les ports et les radios soient prets (60 s au plus)
:local n 0
:while (($n < 60) && (([:len [/interface/wifi/find]] < 2) || ([:len [/interface/ethernet/find]] < 5))) do={:delay 1s; :set n ($n + 1)}

/system/identity/set name=hap-ax3-wifizone
/interface/bridge/add name=bridge
/interface/bridge/port
add bridge=bridge interface=ether1
add bridge=bridge interface=ether2
add bridge=bridge interface=ether3
add bridge=bridge interface=ether4
add bridge=bridge interface=ether5
/ip/dhcp-client/add interface=bridge disabled=no

# Administration possible depuis le reseau prive seulement
/interface/list/add name=LAN
/interface/list/member/add list=LAN interface=bridge
/ip/neighbor/discovery-settings/set discover-interface-list=LAN
/tool/mac-server/set allowed-interface-list=LAN
/tool/mac-server/mac-winbox/set allowed-interface-list=LAN

:if (($wzPays = "CHANGEZ-MOI") || ($wzPassPrive = "CHANGEZ-MOI")) do={:error "wifizone: pays ou mot de passe non rempli, Wi-Fi laisse eteint"}

/interface/wifi/datapath/add name=dp-prive bridge=bridge
/interface/wifi/datapath/add name=dp-clients bridge=bridge vlan-id=20 client-isolation=yes bridge-horizon=1
/interface/wifi/security/add name=sec-prive authentication-types=wpa2-psk,wpa3-psk passphrase=$wzPassPrive
:do {/interface/wifi/configuration/add name=cfg-prive mode=ap ssid=$wzSsidPrive country=$wzPays security=sec-prive datapath=dp-prive} on-error={:error "wifizone: pays refuse par RouterOS, Wi-Fi laisse eteint"}
/interface/wifi/configuration/add name=cfg-clients mode=ap ssid=$wzSsidClients datapath=dp-clients

/interface/wifi/set [find default-name=wifi1] configuration=cfg-prive disabled=no
/interface/wifi/set [find default-name=wifi2] configuration=cfg-prive disabled=no
/interface/wifi/add name=clients1 master-interface=wifi1 configuration=cfg-clients disabled=no
/interface/wifi/add name=clients2 master-interface=wifi2 configuration=cfg-clients disabled=no
:log info "wifizone: hAP ax3 configure"
