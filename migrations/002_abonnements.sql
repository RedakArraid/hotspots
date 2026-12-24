-- Réglages de la plateforme elle-même : une seule ligne.
create table platform (
  id boolean primary key default true check (id),
  company jsonb not null default '{}',
  pay_provider text,
  pay_live boolean not null default false,
  pay_token_enc text,
  webhook_key text not null default replace(gen_random_uuid()::text, '-', ''),
  telegram_chat_id text,
  telegram_link_code text unique
);
insert into platform default values;

-- Prix de l'abonnement, par routeur et par mois.
create table prices (
  currency text primary key,
  per_router bigint not null check (per_router > 0),
  -- Mois offerts quand on paie douze mois d'un coup.
  free_months smallint not null default 0 check (free_months between 0 and 6)
);

create table bills (
  id uuid primary key default gen_random_uuid(),
  org_id bigint not null references orgs(id) on delete cascade,
  routers integer not null check (routers > 0),
  months integer not null check (months > 0),
  provider text not null,
  live boolean not null,
  amount bigint not null check (amount > 0),
  currency text not null,
  status text not null default 'pending' check (status in ('pending','paid','failed','abandoned','review')),
  detail text,
  provider_ref text,
  paid_until date,
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  paid_at timestamptz
);
create index on bills (org_id, created_at desc);
create index on bills (status, created_at);

alter table orgs
  -- Vrai après un premier abonnement payé : max_routers est alors le nombre acheté.
  add column billed boolean not null default false,
  add column reminded text,
  add column terms_at timestamptz;

-- La file d'envoi porte aussi des e-mails.
alter table outbox alter column chat_id drop not null, add column email text, add column subject text,
  add constraint outbox_target check ((chat_id is null) <> (email is null));
