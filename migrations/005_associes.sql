alter table users
  add column role text not null default 'owner' check (role in ('owner','manager','tech','reader')),
  -- Vide : tous les routeurs du compte.
  add column router_ids bigint[];

create table user_invites (
  token_hash text primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  email text not null,
  role text not null,
  router_ids bigint[],
  expires_at timestamptz not null
);

alter table orgs
  -- Compte fictif montré au public, en lecture seule.
  add column demo boolean not null default false,
  -- Durée d'une coupure, en minutes, à partir de laquelle le temps est rendu aux clients. Vide : jamais.
  add column credit_min integer default 15 check (credit_min between 5 and 1440);
create unique index one_demo on orgs (demo) where demo;
alter table platform add column demo boolean not null default true;

-- Coupé par le gérant : une coupure du routeur ne le rétablit pas.
alter table tickets add column cut boolean not null default false;
-- Nombre de tickets prolongés après cette coupure. Vide : pas encore fait.
alter table router_events add column credited integer;
alter table routers add column flap_at timestamptz;
