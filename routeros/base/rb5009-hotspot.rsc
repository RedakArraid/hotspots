# RB5009UG+S+IN : ajoute le hotspot WIFIZONE a la configuration d'usine MikroTik.
# ether1 = box internet, ether2 = hAP ax3, ether3 a ether8 = reseau prive.
# A lancer UNE fois : /import rb5009-hotspot.rsc verbose=yes
# Le script verifie tout avant de modifier quoi que ce soit.

# ----- A MODIFIER -----
# Mot de passe du client de test (utilisateur : test)
:global wzTestPass "CHANGEZ-MOI"
# ----- FIN -----

:if ($wzTestPass = "CHANGEZ-MOI") do={:error "Modifiez wzTestPass en haut du fichier. Rien n'a ete change."}
:if ([/system/device-mode/get hotspot] != true) do={:error "Hotspot bloque par device-mode : voir l'etape 'Autoriser le hotspot' du guide. Rien n'a ete change."}
:if ([:len [/interface/bridge/find name="bridge"]] = 0) do={:error "Pont 'bridge' absent : configuration d'usine non trouvee. Rien n'a ete change."}
:if ([:len [/interface/vlan/find name="vlan-hotspot"]] > 0) do={:error "Script deja applique. Rien n'a ete change."}
:if ([:len [/ip/firewall/filter/find comment="defconf: drop all not coming from LAN"]] = 0) do={:error "Pare-feu d'usine absent. Rien n'a ete change."}
:if ([:len [/ip/firewall/filter/find comment="defconf: drop all from WAN not DSTNATed"]] = 0) do={:error "Pare-feu d'usine absent. Rien n'a ete change."}

/system/identity/set name=rb5009-wifizone

# Reseau des clients, separe du reseau prive (VLAN 20)
/interface/vlan/add name=vlan-hotspot interface=bridge vlan-id=20
/ip/address/add address=10.20.0.1/22 interface=vlan-hotspot
/ip/pool/add name=pool-hotspot ranges=10.20.0.10-10.20.3.254
/ip/dhcp-server/network/add address=10.20.0.0/22 gateway=10.20.0.1 dns-server=10.20.0.1
/ip/dhcp-server/add name=dhcp-hotspot interface=vlan-hotspot address-pool=pool-hotspot lease-time=1h disabled=no

# Les clients n'accedent ni au reseau prive, ni a la box, ni a l'administration du routeur
/ip/firewall/address-list
add list=reseaux-prives address=10.0.0.0/8
add list=reseaux-prives address=172.16.0.0/12
add list=reseaux-prives address=192.168.0.0/16
/ip/firewall/filter
add chain=input action=accept in-interface=vlan-hotspot protocol=udp dst-port=53,67 comment="wifizone: DNS et DHCP clients" place-before=[find comment="defconf: drop all not coming from LAN"]
add chain=forward action=drop in-interface=vlan-hotspot dst-address-list=reseaux-prives comment="wifizone: clients vers reseaux prives" place-before=[find comment="defconf: drop all from WAN not DSTNATed"]
# Sans cela, FastTrack contournerait les limites de debit des clients
set [find comment="defconf: fasttrack"] in-interface-list=LAN

# Hotspot (debits : envoi/reception du client)
/ip/hotspot/profile/add name=hsprof-wifizone hotspot-address=10.20.0.1 dns-name=wifizone.lan login-by=cookie,http-chap,mac-cookie
/ip/hotspot/user/profile/add name=standard rate-limit=2M/5M shared-users=1
/ip/hotspot/user/add name=test password=$wzTestPass profile=standard limit-uptime=1h
/ip/hotspot/add name=hotspot-wifizone interface=vlan-hotspot address-pool=pool-hotspot profile=hsprof-wifizone addresses-per-mac=2 disabled=no

# Le VLAN 20 sort uniquement vers le hAP ax3 (ether2). La connexion peut couper quelques secondes.
/interface/bridge/vlan/add bridge=bridge vlan-ids=20 tagged=bridge,ether2
/interface/bridge/set [find name="bridge"] vlan-filtering=yes
/system/script/environment/remove [find where name="wzTestPass"]
:put "Termine."
