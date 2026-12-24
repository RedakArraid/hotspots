-- Alertes gardées dans la plateforme, en plus de Telegram et des e-mails.
create table notices (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  text text not null,
  at timestamptz not null default now()
);
create index on notices (org_id, id desc);
alter table users add column seen_notice bigint not null default 0;

create table known_devices (
  user_id bigint not null references users(id) on delete cascade,
  device_hash text not null,
  at timestamptz not null default now(),
  primary key (user_id, device_hash)
);

alter table orgs
  add column ref_code text unique,
  add column referred_by bigint references orgs(id) on delete set null,
  add column referral_paid boolean not null default false,
  -- Le gérant autorise l'équipe à ouvrir son compte jusqu'à cette heure.
  add column support_until timestamptz,
  -- Apparence de la page de connexion.
  add column page jsonb not null default '{}';
alter table platform add column referral_days integer not null default 0 check (referral_days between 0 and 365);
-- Compte de gérant ouvert par une personne de l'équipe.
alter table sessions add column org_id bigint references orgs(id) on delete cascade;

create table page_versions (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  page jsonb not null,
  author text not null,
  at timestamptz not null default now()
);
create index on page_versions (org_id, id desc);
