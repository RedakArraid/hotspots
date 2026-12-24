# Rattache ce routeur a %%APP%%. Peut etre relance sans risque.
:if ([:len [/ip/hotspot/find]] = 0) do={ :error "Aucun hotspot sur ce routeur. Installez d'abord routeros/base (voir docs/ROUTEUR.md). Rien n'a ete change." }

# Heure exacte, indispensable aux tickets et au HTTPS
:if ([/system/ntp/client/get enabled] != true) do={ /system/ntp/client/set enabled=yes }
:if ([:len [/system/ntp/client/servers/find]] = 0) do={
  /system/ntp/client/servers/add address=time.cloudflare.com
  /system/ntp/client/servers/add address=pool.ntp.org
}

# Le droit 'policy' est necessaire pour que les scripts partagent leurs variables globales.
/system/scheduler/remove [find where name~"^wz-" name!="wz-net"]
/system/script/remove [find where name~"^wz-"]
/system/script/add name=wz-login policy=read,write,test source=%%LOGIN%%
/system/script/add name=wz-tick policy=read,write,test,policy source=%%TICK%%
/system/script/add name=wz-agent policy=read,write,test,policy,ftp,reboot source=%%AGENT%%
/system/script/add name=wz-net policy=read,write,test,policy source=%%NET%%
/system/script/add name=wz-net-off policy=read,write,test,policy source=%%NETOFF%%
/system/script/add name=wz-watch policy=read,write,test,policy source=%%WATCH%%
/system/scheduler/add name=wz-tick interval=1m start-time=startup policy=read,write,test,policy on-event="/system/script/run wz-tick"
/system/scheduler/add name=wz-agent interval=10s start-time=startup policy=read,write,test,policy,ftp,reboot comment="%%FAR%%" on-event="/system/script/run wz-agent"

# Comptes d'une ancienne version, sans date de fin : la plateforme les renvoie comme des tickets
/ip/hotspot/user/remove [find where comment~"^wz,C,"]

# Pages accessibles avant connexion : la plateforme et le paiement
/ip/hotspot/walled-garden/remove [find where comment="wifizone" dynamic=no]
/ip/hotspot/walled-garden/ip/remove [find where comment="wifizone"]
%%GARDEN%%

/system/script/environment/remove [find where name~"^wz(Busy|Batch|Fail|Clock|Count|Fast|Down)\$"]
/system/script/run wz-agent
:put "Termine. Le routeur doit apparaitre en ligne sur la plateforme."
