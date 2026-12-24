# Apres un changement de reseau : si la plateforme n'a pas repondu en 4 minutes, l'ancien reglage revient.
# wz-agent retire la tache wz-undo des que la plateforme repond.
:global wzFail
:local t [/system/scheduler/find where name="wz-undo"]
:if ([:len $t] > 0) do={
  :local n ([:tonum [/system/scheduler/get $t comment]] + 1)
  :if ($n < 5) do={ /system/scheduler/set $t comment=$n } else={
    :local s [/system/script/find where name="wz-undo"]
    :log warning "wifizone: plateforme injoignable apres le changement, retour a l'ancien reglage"
    :onerror e in={ /system/script/run $s } do={ :log error "wifizone: retour impossible ($e)" }
    :set wzFail ($wzFail . [/system/script/get $s comment] . ",")
    /system/scheduler/remove $t
    /system/script/remove $s
  }
}
