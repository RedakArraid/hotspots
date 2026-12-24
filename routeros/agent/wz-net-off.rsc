# Retire tout ce que la deuxieme connexion a ajoute, et rend le port a son pont.
:global wzNet; :global wzNet1; :global wzNet2
:local tag "wifizone-net2"
:local s ""
:foreach i in=[/system/scheduler/find where name="wz-net"] do={ :set s [:tostr [/system/scheduler/get $i comment]] }
/system/scheduler/remove [find where name="wz-net"]
# Un test en cours remettrait des routes : attendre sa fin
:local k 0
:while (($k < 20) && ([:len [/system/script/job/find where script="wz-net"]] > 0)) do={ :delay 1s; :set k ($k + 1) }
/ip/route/remove [find where comment="$tag"]
/ip/firewall/mangle/remove [find where comment="$tag"]
/ip/firewall/filter/remove [find where comment="$tag"]
/ip/firewall/nat/remove [find where comment="$tag"]
/interface/list/member/remove [find where comment="$tag"]
/ip/dhcp-client/remove [find where comment="$tag"]
/routing/table/remove [find where comment="$tag"]
:if ([:len $s] > 3) do={
  :local c [:find $s "," 2]
  :if ([:pick $s ($c + 1) ($c + 2)] = "1") do={ /interface/bridge/port/enable [find where interface=[:pick $s 2 $c]] }
}
:onerror e in={ /ip/firewall/connection/remove [find] } do={}
:set wzNet; :set wzNet1; :set wzNet2
