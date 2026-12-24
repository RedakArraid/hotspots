# Premiere connexion d'un ticket : fixer sa date de fin. Si l'heure n'est pas sure,
# wz-tick s'en charge dans la minute qui suit sa confirmation.
:local u $user
:local m $"mac-address"
:if ([/system/ntp/client/get status] = "synchronized") do={
  :foreach i in=[/ip/hotspot/user/find where name=$u comment~"^wz,N,"] do={
    :local c [/ip/hotspot/user/get $i comment]
    :local now ([:tonsec [:timestamp]] / 1000000000)
    /ip/hotspot/user/set $i comment=("wz,A," . ($now + [:tonum [:pick $c 5 [:len $c]]]) . "," . $now . "," . $m)
  }
}
