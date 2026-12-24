# Premiere connexion d'un ticket : fixer sa date de fin. Si l'heure n'est pas sure,
# wz-tick s'en charge dans la minute qui suit sa confirmation.
:local u $user
:local m $"mac-address"
# Ticket reserve au premier telephone qui l'utilise
:if ($lock = 1) do={
  :foreach i in=[/ip/hotspot/user/find where name=$u comment~"^wz,"] do={
    # Vide tant qu'aucun telephone n'est retenu, zero apres une liberation
    :local kept [:tostr [/ip/hotspot/user/get $i mac-address]]
    :if (([:len $kept] = 0) || ($kept = "00:00:00:00:00:00")) do={ /ip/hotspot/user/set $i mac-address=$m }
  }
}
:if ([/system/ntp/client/get status] = "synchronized") do={
  :foreach i in=[/ip/hotspot/user/find where name=$u comment~"^wz,N,"] do={
    :local c [/ip/hotspot/user/get $i comment]
    :local now ([:tonsec [:timestamp]] / 1000000000)
    /ip/hotspot/user/set $i comment=("wz,A," . ($now + [:tonum [:pick $c 5 [:len $c]]]) . "," . $now . "," . $m)
  }
}
