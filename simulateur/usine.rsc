# Imite la configuration d'usine d'un RB5009, que rb5009-hotspot.rsc attend.
# Pour le simulateur seulement : ne pas importer sur un vrai routeur.
/interface/bridge/add name=bridge
/interface/bridge/port/add bridge=bridge interface=ether2
/ip/address/add address=192.168.88.1/24 interface=bridge
/interface/list/add name=WAN
/interface/list/add name=LAN
/interface/list/member/add list=LAN interface=bridge
/interface/list/member/add list=WAN interface=ether1
/ip/dns/set allow-remote-requests=yes
/ip/firewall/filter
add action=accept chain=input connection-state=established,related,untracked
add action=accept chain=input in-interface=ether1 protocol=tcp dst-port=22,80,8291 comment="simulateur: WinBox, WebFig et terminal"
add action=drop chain=input comment="defconf: drop all not coming from LAN" in-interface-list=!LAN
add action=accept chain=forward dst-address=10.0.2.2 protocol=tcp dst-port=3000 comment="simulateur: la plateforme tourne sur cet ordinateur"
add action=fasttrack-connection chain=forward comment="defconf: fasttrack" connection-state=established,related
add action=accept chain=forward connection-state=established,related,untracked
add action=drop chain=forward connection-state=invalid
add action=drop chain=forward comment="defconf: drop all from WAN not DSTNATed" connection-nat-state=!dstnat connection-state=new in-interface-list=WAN
/ip/firewall/nat/add chain=srcnat action=masquerade out-interface-list=WAN
