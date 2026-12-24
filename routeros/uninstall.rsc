# Detache le routeur de la plateforme. Les tickets restent dans le routeur,
# mais ne sont plus coupes a leur date de fin (seule la duree cumulee les limite).
/system/scheduler/remove [find where name~"^wz-"]
/system/script/remove [find where name~"^wz-"]
/ip/hotspot/walled-garden/remove [find where comment="wifizone" dynamic=no]
/ip/hotspot/walled-garden/ip/remove [find where comment="wifizone"]
/ip/hotspot/ip-binding/remove [find where comment="wifizone"]
:foreach p in=[/ip/hotspot/user/profile/find where name~"^wz[0-9]"] do={ /ip/hotspot/user/profile/set $p on-login="" }
:put "Routeur detache."
