# Fait expirer les tickets sur le routeur, meme sans la plateforme. Lance chaque minute.
# Commentaire d'un ticket :
#   wz,N,<duree en s>                 jamais utilise
#   wz,A,<fin>,<debut>,<mac>          utilise, a signaler
#   wz,R,<fin>,<debut>,<mac>          utilise, signale
#   wz,X,<fin>,<debut>,<mac>          termine, a signaler puis supprimer
:global wzClock
:local ok ($wzClock = true)
:if ([/system/ntp/client/get status] = "synchronized") do={ :set ok true }

# Apres une coupure de courant, l'heure peut etre fausse : attendre qu'elle soit confirmee.
:if ($ok) do={
  :local now ([:tonsec [:timestamp]] / 1000000000)
  :foreach a in=[/ip/hotspot/active/find] do={
    :onerror e in={
      :local g [/ip/hotspot/active/get $a]
      :foreach i in=[/ip/hotspot/user/find where name=($g->"user") comment~"^wz,N,"] do={
        :local c [/ip/hotspot/user/get $i comment]
        /ip/hotspot/user/set $i comment=("wz,A," . ($now + [:tonum [:pick $c 5 [:len $c]]]) . "," . $now . "," . ($g->"mac-address"))
      }
    } do={}
  }
  # Venu puis reparti avant que l'heure soit confirmee
  :foreach i in=[/ip/hotspot/user/find where comment~"^wz,N," uptime>0s] do={
    :local c [/ip/hotspot/user/get $i comment]
    /ip/hotspot/user/set $i comment=("wz,A," . ($now + [:tonum [:pick $c 5 [:len $c]]]) . "," . $now . "," . [:tostr [/ip/hotspot/user/get $i mac-address]])
  }
  :foreach i in=[/ip/hotspot/user/find where comment~"^wz,[AR],"] do={
    :local c [/ip/hotspot/user/get $i comment]
    :if ([:tonum [:pick $c 5 15]] <= $now) do={
      :local u [/ip/hotspot/user/get $i name]
      /ip/hotspot/user/set $i disabled=yes comment=("wz,X" . [:pick $c 4 [:len $c]])
      /ip/hotspot/cookie/remove [find where user=$u]
      /ip/hotspot/active/remove [find where user=$u]
    }
  }
}
