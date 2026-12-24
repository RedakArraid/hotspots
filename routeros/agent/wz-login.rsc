# Premiere connexion d'un ticket : fixer sa date de fin. Si l'heure n'est pas sure,
# wz-tick s'en charge dans la minute qui suit sa confirmation.
:local u $user
:local m $"mac-address"
# Fermeture programmee : plages en minutes UTC, plus 1000, dans le commentaire de la tache wz-tick
:local shut false
:if ([/system/ntp/client/get status] = "synchronized") do={
  :local t ([:tonsec [:timestamp]] / 1000000000)
  :local mn (1000 + (($t - (($t / 86400) * 86400)) / 60))
  :local h [:tostr [/system/scheduler/get [find where name="wz-tick"] comment]]
  :while ([:len $h] > 8) do={
    :if (($mn >= [:tonum [:pick $h 0 4]]) && ($mn < [:tonum [:pick $h 5 9]])) do={ :set shut true }
    :set h [:pick $h 10 [:len $h]]
  }
}
:if ($shut) do={
  /ip/hotspot/user/reset-counters [find where name=$u comment~"^wz,N,"]
  /ip/hotspot/cookie/remove [find where user=$u]
  /ip/hotspot/active/remove [find where user=$u]
} else={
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
}
