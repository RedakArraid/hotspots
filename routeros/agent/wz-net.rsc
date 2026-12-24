# Deuxieme connexion internet. Lance toutes les 30 s quand elle est activee, meme sans la plateforme.
# La connexion principale n'est jamais modifiee : le secours ajoute deux routes plus precises, puis les retire.
# Commentaire de la tache wz-net : <s secours, p partage>,<port>,<1 si le port etait dans un pont>
:global wzNet; :global wzNet1; :global wzNet2
:local tag "wifizone-net2"
:local s [:tostr [/system/scheduler/get [find where name="wz-net"] comment]]
:local mode [:pick $s 0 1]
:local port [:pick $s 2 [:find $s "," 2]]

# Passerelles du moment
:local g1 ""
:foreach i in=[/ip/route/find where dst-address=0.0.0.0/0 routing-table=main active !(comment="$tag")] do={ :if ($g1 = "") do={ :set g1 [:tostr [/ip/route/get $i immediate-gw]] } }
:if ([:typeof [:find $g1 ";"]] = "num") do={ :set g1 [:pick $g1 0 [:find $g1 ";"]] }
:local g2 ""
:foreach i in=[/ip/dhcp-client/find where interface=$port status=bound] do={ :set g2 ([:tostr [/ip/dhcp-client/get $i gateway]] . "%" . $port) }

# Une route a nous : la creer, la corriger ou la retirer
:local put do={
  :local had [/ip/route/find where dst-address=$dst routing-table=$table comment="wifizone-net2"]
  :if ([:len $gw] = 0) do={
    :if ([:len $had] > 0) do={ /ip/route/remove $had; :return true }
  } else={
    :if ([:len $had] = 0) do={ /ip/route/add dst-address=$dst gateway=$gw routing-table=$table distance=$far comment="wifizone-net2"; :return true }
    :if ([:tostr [/ip/route/get $had gateway]] != $gw) do={ /ip/route/set $had gateway=$gw; :return true }
  }
  :return false
}
# Chaque connexion est testee par sa propre adresse, a travers elle seulement
:local x [$put dst=1.0.0.1/32 table=main gw=$g1 far=1]
:set x [$put dst=149.112.112.112/32 table=main gw=$g2 far=1]

:local on2 ([:len [/ip/route/find where dst-address=0.0.0.0/1 comment="$tag"]] > 0)
:if ([:typeof $wzNet1] != "num") do={ :if ($on2) do={ :set wzNet1 0 } else={ :set wzNet1 4 } }
:if ([:typeof $wzNet2] != "num") do={ :set wzNet2 4 }
:local ok1 ($g1 != "")
:if ($ok1) do={ :set ok1 ([/ping 1.0.0.1 count=3] > 0) }
:local ok2 ($g2 != "")
:if ($ok2) do={ :set ok2 ([/ping 149.112.112.112 count=3] > 0) }
# Coupee apres deux essais rates de suite, rendue apres quatre essais reussis
:if ($ok1) do={ :if ($wzNet1 < 4) do={ :set wzNet1 ($wzNet1 + 1) } } else={ :if ($wzNet1 > 2) do={ :set wzNet1 2 } else={ :set wzNet1 0 } }
:if ($ok2) do={ :if ($wzNet2 < 4) do={ :set wzNet2 ($wzNet2 + 1) } } else={ :if ($wzNet2 > 2) do={ :set wzNet2 2 } else={ :set wzNet2 0 } }

:local use2 $on2
:if (($wzNet1 = 0) && ($wzNet2 > 0) && $ok2) do={ :set use2 true }
:if (($wzNet1 = 4) || ($wzNet2 = 0)) do={ :set use2 false }

:local gw ""
:if ($use2) do={ :set gw $g2 }
:local moved [$put dst=0.0.0.0/1 table=main gw=$gw far=1]
:if ([$put dst=128.0.0.0/1 table=main gw=$gw far=1]) do={ :set moved true }
:if ($mode = "p") do={
  # Partage : la table des clients de la deuxieme connexion. Vide, ils reprennent la route normale.
  :set gw $g2
  :if ($wzNet2 = 0) do={ :set gw "" }
  :if ([$put dst=0.0.0.0/0 table="wz-net2" gw=$gw far=1]) do={ :set moved true }
}
:if ($moved) do={
  # Une connexion ouverte garderait l'ancienne adresse et resterait bloquee
  :onerror e in={ /ip/firewall/connection/remove [find] } do={}
}
:if ($use2 != $on2) do={
  :if ($use2) do={ :log warning "wifizone: connexion principale coupee, la deuxieme prend le relais" } else={ :log info "wifizone: retour a la connexion principale" }
}
:local n1 0; :local n2 0; :local n3 0
:if ($wzNet1 > 0) do={ :set n1 1 }
:if ($wzNet2 > 0) do={ :set n2 1 }
:if ($use2) do={ :set n3 1 }
:set wzNet "$n1,$n2,$n3"
