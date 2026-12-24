# Cree le hotspot de %%APP%% s'il n'y en a pas encore. Tout est verifie avant de modifier quoi que ce soit.
:if ([:len [/ip/hotspot/find]] = 0) do={
  :local ports %%PORTS%%
  :local ssid "%%SSID%%"
  :local mode true
  :onerror e in={ :set mode [/system/device-mode/get hotspot] } do={}
  :if ($mode = false) do={ :error "Le hotspot est bloque par MikroTik. Tapez : /system/device-mode/update hotspot=yes puis debranchez et rebranchez l'alimentation dans les 5 minutes. Collez ensuite une nouvelle ligne d'installation. Rien n'a ete change." }
  :foreach p in=$ports do={
    :if ([:len [/interface/find where name=$p]] = 0) do={ :error "Le port $p n'existe pas sur ce routeur. Rien n'a ete change." }
    :if (([:len [/ip/dhcp-client/find where interface=$p]] > 0) || ([:len [/interface/list/member/find where interface=$p list=WAN]] > 0)) do={ :error "Le port $p recoit internet : choisissez-en un autre. Rien n'a ete change." }
  }
  :local radios [:toarray ""]
  :local kind ""
  :if ([:len $ssid] > 0) do={
    :onerror e in={ :foreach i in=[/interface/wifi/find where !(configuration.mode="station")] do={ :set radios ($radios, [/interface/wifi/get $i name]) }; :if ([:len $radios] > 0) do={ :set kind "wifi" } } do={}
    :if ($kind = "") do={ :onerror e in={ [:parse ":global wzRadios [:toarray \"\"]; :foreach i in=[/interface/wireless/find] do={ :set wzRadios (\$wzRadios, [/interface/wireless/get \$i name]) }"]; :global wzRadios; :set radios $wzRadios; :if ([:len $radios] > 0) do={ :set kind "wireless" } } do={} }
    :if ($kind = "") do={ :error "Ce routeur n'a pas de Wi-Fi integre. Choisissez plutot le port ou la borne est branchee. Rien n'a ete change." }
  }
  :local net "10.20"
  :if ([:len [/ip/address/find where address~"^10\\.20\\."]] > 0) do={ :set net "10.77" }

  # Reseau des clients, separe du reste
  /interface/bridge/add name=bridge-hotspot comment="wifizone"
  :foreach p in=($ports, $radios) do={
    /interface/bridge/port/remove [find where interface=$p]
    # Meme horizon : les clients de deux ports ne se voient pas
    /interface/bridge/port/add bridge=bridge-hotspot interface=$p horizon=1 comment="wifizone"
  }
  /ip/address/add address="$net.0.1/22" interface=bridge-hotspot comment="wifizone"
  /ip/pool/add name=pool-hotspot ranges="$net.0.10-$net.3.254"
  /ip/dhcp-server/network/add address="$net.0.0/22" gateway="$net.0.1" dns-server="$net.0.1" comment="wifizone"
  /ip/dhcp-server/add name=dhcp-hotspot interface=bridge-hotspot address-pool=pool-hotspot lease-time=1h disabled=no
  :if ([/ip/dns/get allow-remote-requests] != true) do={
    /ip/dns/set allow-remote-requests=yes
    # Le resolveur ne doit pas repondre a internet
    :foreach c in=[/ip/dhcp-client/find] do={ :foreach proto in={"udp";"tcp"} do={ /ip/firewall/filter/add chain=input action=drop in-interface=[/ip/dhcp-client/get $c interface] protocol=$proto dst-port=53 comment="wifizone: DNS ferme a internet" } }
  }

  # Les clients n'accedent ni au reseau prive, ni a l'administration du routeur
  :foreach a in={"10.0.0.0/8";"172.16.0.0/12";"192.168.0.0/16"} do={
    :if ([:len [/ip/firewall/address-list/find where list=reseaux-prives address=$a]] = 0) do={ /ip/firewall/address-list/add list=reseaux-prives address=$a }
  }
  :local first [/ip/firewall/filter/find where chain=input dynamic=no]
  :local r1 [/ip/firewall/filter/add chain=input action=accept in-interface=bridge-hotspot protocol=udp dst-port=53,67 comment="wifizone: DNS et DHCP clients"]
  :local r2 [/ip/firewall/filter/add chain=input action=drop in-interface=bridge-hotspot protocol=tcp dst-port=21,22,23,8291,8728,8729 comment="wifizone: administration fermee aux clients"]
  :local r3 [/ip/firewall/filter/add chain=forward action=drop in-interface=bridge-hotspot dst-address-list=reseaux-prives comment="wifizone: clients vers reseaux prives"]
  :local top [/ip/firewall/filter/find where dynamic=no !(comment~"^wifizone") !(comment~"defconf: special")]
  :if ([:len $top] > 0) do={ /ip/firewall/filter/move $r1 destination=($top->0); /ip/firewall/filter/move $r2 destination=($top->0); /ip/firewall/filter/move $r3 destination=($top->0) }
  # FastTrack contournerait les limites de debit des clients
  :foreach i in=[/ip/firewall/filter/find where action=fasttrack-connection dynamic=no] do={
    :if ([:len [/interface/list/find where name=LAN]] > 0) do={ /ip/firewall/filter/set $i in-interface-list=LAN } else={ /ip/firewall/filter/disable $i }
  }
  :if ([:len [/ip/firewall/nat/find where chain=srcnat action=masquerade disabled=no]] = 0) do={
    /ip/firewall/nat/add chain=srcnat action=masquerade src-address="$net.0.0/22" comment="wifizone"
  }

  /ip/hotspot/profile/add name=hsprof-wifizone hotspot-address="$net.0.1" dns-name=wifizone.lan login-by=cookie,http-chap,mac-cookie
  /ip/hotspot/add name=hotspot-wifizone interface=bridge-hotspot address-pool=pool-hotspot profile=hsprof-wifizone addresses-per-mac=2 disabled=no

  # Wi-Fi integre : reseau ouvert, la page de connexion protege l'acces
  :foreach r in=$radios do={
    :if ($kind = "wifi") do={ /interface/wifi/set [find where name=$r] configuration.mode=ap configuration.ssid=$ssid security.authentication-types="" disabled=no }
    :if ($kind = "wireless") do={
      :global wzRadio $r; :global wzSsid $ssid
      [:parse ":global wzRadio; :global wzSsid; /interface/wireless/security-profiles/add name=hotspot-ouvert mode=none; /interface/wireless/set [find where name=\$wzRadio] mode=ap-bridge ssid=\$wzSsid security-profile=hotspot-ouvert default-forwarding=no disabled=no"]
    }
  }
  /system/script/environment/remove [find where name~"^wzRadio"]
  /system/script/environment/remove [find where name="wzSsid"]
  :put "Hotspot cree."
}

