alter table routers
  -- Hotspot à créer pendant la liaison : { ports: ["ether2"], ssid: "Nom" }
  add column setup jsonb,
  add column import_state text check (import_state in ('reading','ready')),
  add column import_at timestamptz;

-- Lecture d'un routeur déjà géré par MikhMon, avant que le gérant confirme l'import.
create table import_profiles (
  router_id bigint not null references routers(id) on delete cascade,
  name text not null,
  rate text not null,
  devices integer not null,
  meta text not null,
  primary key (router_id, name)
);
create table import_users (
  router_id bigint not null references routers(id) on delete cascade,
  name text not null,
  password text not null,
  profile text not null,
  limit_s bigint not null,
  limit_bytes bigint not null,
  disabled boolean not null,
  uptime_s bigint not null,
  comment text not null,
  primary key (router_id, name)
);

alter table blocked_devices rename to devices;
-- Vrai : l'appareil passe toujours, sans ticket. Faux : il est bloqué.
alter table devices add column allowed boolean not null default false;
