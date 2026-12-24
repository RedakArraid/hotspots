# Echange avec la plateforme. Lance toutes les 10 s, n'appelle que toutes les 30 s
# sauf si la plateforme demande d'aller vite (achat en cours).
:global wzBusy; :global wzBatch; :global wzFail; :global wzClock
:global wzCount; :global wzFast; :global wzDown
:local url "%%URL%%"
:local auth "Content-Type: text/plain,X-Router-Token: %%TOKEN%%"

:local up ([:tonsec [/system/resource/get uptime]] / 1000000000)
:local run true
:if ([:typeof $wzBusy] = "num") do={ :if (($up - $wzBusy) < 180) do={ :set run false } }
:if ([:typeof $wzCount] != "num") do={ :set wzCount 0 }
:if ($wzFast != true) do={
  :if (($wzCount % 3) != 0) do={ :set run false }
  :set wzCount ($wzCount + 1)
}

:if ($run) do={
  :set wzBusy $up
  :local reboot false
  :local update false
  # Position de lecture des tickets deja presents (import), ou vide
  :local imp ""
  :onerror err in={
    :local go true
    :local turn 0
    :while ($go && ($turn < 60)) do={
      :set go false
      :set turn ($turn + 1)
      :set wzBusy ([:tonsec [/system/resource/get uptime]] / 1000000000)

      :local clock 0
      :if ($wzClock = true) do={ :set clock 1 }
      :if ([/system/ntp/client/get status] = "synchronized") do={ :set clock 1 }

      :local host ""
      :foreach h in=[/ip/hotspot/find where disabled=no] do={
        :if ($host = "") do={
          :local p [/ip/hotspot/profile/find where name=[/ip/hotspot/get $h profile]]
          :set host [:tostr [/ip/hotspot/profile/get $p dns-name]]
          :if ($host = "") do={ :set host [:tostr [/ip/hotspot/profile/get $p hotspot-address]] }
        }
      }

      # Tickets actives (A) ou termines (X), pas encore connus de la plateforme
      :local lines ""
      :local done [:toarray ""]
      :local n 0
      :foreach i in=[/ip/hotspot/user/find where comment~"^wz,[AX],"] do={
        :if ($n < 100) do={
          :set lines ($lines . "C|" . [/ip/hotspot/user/get $i name] . "|" . [/ip/hotspot/user/get $i comment] . "\n")
          :set done ($done, $i)
          :set n ($n + 1)
        }
      }
      :if ($n = 100) do={ :set go true }

      # Clients connectes
      :local total 0
      :foreach a in=[/ip/hotspot/active/find] do={
        :set total ($total + 1)
        :if ($total <= 200) do={
          :onerror e in={
            :local g [/ip/hotspot/active/get $a]
            :set lines ($lines . "S|" . ($g->"user") . "|" . ($g->"mac-address") . "|" . ($g->"address") . "|" . ([:tonsec ($g->"uptime")] / 1000000000) . "|" . ($g->"bytes-in") . "|" . ($g->"bytes-out") . "\n")
          } do={}
        }
      }

      # Import demande par le gerant : profils puis utilisateurs, 100 a la fois
      :if ([:len $imp] > 0) do={
        :local from [:tonum $imp]
        :if ($from = 0) do={
          :foreach i in=[/ip/hotspot/user/profile/find where !(name~"^wz[0-9]")] do={
            :local g [/ip/hotspot/user/profile/get $i]
            :local o [:pick [:tostr ($g->"on-login")] 0 200]
            :local a [:find $o "(\""]
            :local b [:find $o "\")"]
            :local meta ""
            :if (([:typeof $a] = "num") && ([:typeof $b] = "num")) do={ :set meta [:pick $o ($a + 2) $b] }
            :set lines ($lines . "Q|" . ($g->"name") . "|" . ($g->"rate-limit") . "|" . ($g->"shared-users") . "|" . $meta . "\n")
          }
        }
        :local k 0
        :foreach i in=[/ip/hotspot/user/find where !(comment~"^wz,")] do={
          :if (($k >= $from) && ($k < ($from + 100))) do={
            :local g [/ip/hotspot/user/get $i]
            :local max 0
            :if ([:typeof ($g->"limit-uptime")] = "time") do={ :set max ([:tonsec ($g->"limit-uptime")] / 1000000000) }
            :local off 0
            :if (($g->"disabled") = true) do={ :set off 1 }
            :set lines ($lines . "U|" . ($g->"name") . "|" . ($g->"password") . "|" . ($g->"profile") . "|" . $max . "|" . ($g->"limit-bytes-total") . "|" . $off . "|" . ([:tonsec ($g->"uptime")] / 1000000000) . "|" . ($g->"comment") . "\n")
          }
          :set k ($k + 1)
        }
        :set lines ($lines . "N|" . $from . "|" . $k . "\n")
        :set imp ""
      }

      :local up2 ([:tonsec [/system/resource/get uptime]] / 1000000000)
      :local body ("wz1|" . $wzBatch . "|" . $wzFail . "|" . [/system/resource/get version] . "|" . [/system/resource/get board-name] . "|" . $up2 . "|" . $clock . "|" . $host . "|" . $total . "|3\n" . $lines)
      :local r ([/tool/fetch url="$url/agent" http-method=post http-header-field=$auth http-data=$body output=user as-value %%CERT%%]->"data")
      :if ([:pick $r 0 4] != "wz1|") do={ :error "reponse inattendue de la plateforme" }
      :if ([:typeof [:find $r "\nend\n"]] = "nil") do={ :error "reponse incomplete de la plateforme" }
      :set wzFail ""
      :set wzBatch ""
      :if ($wzDown = true) do={ :set wzDown false; :log info "wifizone: liaison retablie" }

      # La plateforme a enregistre ces tickets
      :foreach i in=$done do={
        :onerror e in={
          :local c [/ip/hotspot/user/get $i comment]
          :if ([:pick $c 3 4] = "A") do={ /ip/hotspot/user/set $i comment=("wz,R" . [:pick $c 4 [:len $c]]) }
          :if (([:pick $c 3 4] = "X") && ([:typeof [:find $body ("|" . $c . "\n")]] != "nil")) do={ /ip/hotspot/user/remove $i }
        } do={}
      }

      # Une ligne par ordre : numero|ordre|valeurs|
      :while ([:len $r] > 0) do={
        :local e [:find $r "\n"]
        :local line [:pick $r 0 $e]
        :set r [:pick $r ($e + 1) [:len $r]]
        :local f [:toarray ""]
        :while ([:typeof [:find $line "|"]] != "nil") do={
          :local p [:find $line "|"]
          :set f ($f, [:tostr [:pick $line 0 $p]])
          :set line [:pick $line ($p + 1) [:len $line]]
        }
        :local id ($f->0)
        :local op ($f->1)
        :local x ($f->2)
        :if ($id = "wz1") do={
          :local now ([:tonsec [:timestamp]] / 1000000000)
          :local gap ($now - [:tonum $op])
          :set wzClock (($gap > -90) && ($gap < 90))
          :set wzFast ($x = "1")
          :set wzBatch ($f->3)
          :if ([:len $wzBatch] > 0) do={ :set go true }
        } else={ :if ([:len $op] = 1) do={
          :onerror e in={
            :if ($op = "P") do={
              :if ([:len [/ip/hotspot/user/profile/find where name=$x]] = 0) do={ /ip/hotspot/user/profile/add name=$x }
              /ip/hotspot/user/profile/set [find where name=$x] rate-limit=($f->3) shared-users=[:tonum ($f->4)] on-login=(":local lock " . ($f->5) . "\n" . [/system/script/get [find where name="wz-login"] source])
            }
            # T : ajouter un ticket s'il manque. E : ajouter ou remplacer.
            :if (($op = "T") || ($op = "E")) do={
              :local had [/ip/hotspot/user/find where name=$x]
              :if (($op = "E") || ([:len $had] = 0)) do={
                :local c ("wz,N," . ($f->4))
                :if ([:len ($f->6)] > 0) do={ :set c ("wz,R," . ($f->6) . "," . ($f->7) . "," . ($f->9)) }
                :local off ($f->10)
                :if ([:len $had] = 0) do={
                  :local pw ($f->8)
                  :if ([:len $pw] = 0) do={ :set pw $x }
                  /ip/hotspot/user/add name=$x password=$pw profile=($f->3) comment=$c
                } else={
                  # Deja commence ici, sans que la plateforme le sache encore : garder cette fin.
                  :if (([:len ($f->6)] = 0) && ([/ip/hotspot/user/get $had comment]~"^wz,[AR],")) do={ :set c [/ip/hotspot/user/get $had comment] }
                }
                :local i [/ip/hotspot/user/find where name=$x]
                /ip/hotspot/user/set $i profile=($f->3) limit-uptime=[:totime (($f->4) . "s")] limit-bytes-total=[:tonum ($f->5)] comment=$c
                :if ($off = "1") do={ /ip/hotspot/user/set $i disabled=yes } else={ /ip/hotspot/user/set $i disabled=no }
                :if ([:len ($f->9)] > 0) do={ /ip/hotspot/user/set $i mac-address=($f->9) }
                :if (($f->11) = "1") do={ /ip/hotspot/user/reset-counters $i }
              }
            }
            # Suspendre ou retablir
            :if ($op = "S") do={
              :foreach i in=[/ip/hotspot/user/find where name=$x comment~"^wz,[NAR],"] do={
                :if (($f->3) = "1") do={ /ip/hotspot/user/set $i disabled=yes } else={ /ip/hotspot/user/set $i disabled=no }
              }
            }
            # Liberer l'appareil : le ticket servira au prochain telephone
            :if ($op = "F") do={ /ip/hotspot/user/set [find where name=$x] mac-address=00:00:00:00:00:00 }
            # Supprimer : seulement un ticket jamais utilise
            :if ($op = "D") do={ /ip/hotspot/user/remove [find where name=$x comment~"^wz,N,"] }
            # Couper : le ticket ne servira plus
            :if ($op = "C") do={
              :foreach i in=[/ip/hotspot/user/find where name=$x comment~"^wz,[AR],"] do={
                :local c [/ip/hotspot/user/get $i comment]
                /ip/hotspot/user/set $i disabled=yes comment=("wz,X" . [:pick $c 4 [:len $c]])
              }
              /ip/hotspot/user/remove [find where name=$x comment~"^wz,N,"]
            }
            :if (($op = "C") || ($op = "K") || ($op = "F") || (($op = "S") && (($f->3) = "1"))) do={
              /ip/hotspot/cookie/remove [find where user=$x]
              /ip/hotspot/active/remove [find where user=$x]
            }
            # B : bloquer. G : toujours autoriser. U : revenir a la normale
            :if (($op = "B") || ($op = "U") || ($op = "G")) do={
              /ip/hotspot/ip-binding/remove [find where mac-address=$x comment="wifizone"]
            }
            :if ($op = "B") do={
              /ip/hotspot/ip-binding/add mac-address=$x type=blocked comment="wifizone"
              /ip/hotspot/active/remove [find where mac-address=$x]
              /ip/hotspot/host/remove [find where mac-address=$x]
            }
            :if ($op = "G") do={ /ip/hotspot/ip-binding/add mac-address=$x type=bypassed comment="wifizone" }
            # Pages de connexion affichees aux clients
            :if ($op = "L") do={
              :foreach h in=[/ip/hotspot/find] do={
                :local dir [/ip/hotspot/profile/get [find where name=[/ip/hotspot/get $h profile]] html-directory]
                :if (([:len [/file/find where name="$dir/login.html"]] = 0) && ([:len [/file/find where name="flash/$dir/login.html"]] > 0)) do={ :set dir "flash/$dir" }
                :foreach page in={"login.html";"status.html"} do={
                  :local got [/tool/fetch url="$url/agent/$page" http-header-field=$auth dst-path="$dir/$page" as-value %%CERT%%]
                }
              }
            }
            # Fermetures programmees : lues chaque minute par wz-tick, gardees apres un redemarrage
            :if ($op = "H") do={ /system/scheduler/set [find where name="wz-tick"] comment=$x }
            :if ($op = "R") do={ :set reboot true }
            :if ($op = "V") do={ :set update true }
            :if ($op = "M") do={ :set imp $x }
          } do={
            :log warning "wifizone: ordre $id ($op) refuse : $e"
            :set wzFail ($wzFail . $id . ",")
          }
        } }
      }
    }
  } do={
    :if ($wzDown != true) do={ :log warning "wifizone: plateforme injoignable, les tickets continuent de fonctionner ($err)" }
    :set wzDown true
  }
  :set wzBusy
  :if ($update) do={
    :onerror e in={
      /system/package/update/set channel=stable
      /system/package/update/check-for-updates once
      :delay 15s
      :if ([/system/package/update/get installed-version] != [/system/package/update/get latest-version]) do={ /system/package/update/install }
    } do={ :log warning "wifizone: mise a jour impossible ($e)" }
  }
  :if ($reboot) do={ /system/reboot }
}
