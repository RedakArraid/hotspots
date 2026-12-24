alter table plans add column lock_device boolean not null default false;

alter table batches
  add column name text not null default '',
  add column everywhere boolean not null default false,
  add column printed_at timestamptz;

alter table tickets
  -- Valable sur tous les routeurs du compte. router_id devient celui de la première connexion.
  add column everywhere boolean not null default false,
  -- Seulement si le mot de passe diffère du code (tickets importés).
  add column password text,
  add column suspended boolean not null default false,
  -- Remis à un client par le vendeur, depuis son téléphone.
  add column handed_at timestamptz;
create index on tickets (org_id) where everywhere;

alter table routers add column agent integer not null default 0;

alter table vendors
  add column pass_hash text,
  add column suspended boolean not null default false,
  -- Droit de créer un ticket au moment de la vente, dans ces limites.
  add column can_create boolean not null default false,
  add column daily_limit integer check (daily_limit > 0),
  add column credit_limit bigint check (credit_limit > 0);
create index on vendors (phone) where pass_hash is not null;

create table vendor_sessions (
  token_hash text primary key,
  vendor_id bigint not null references vendors(id) on delete cascade,
  expires_at timestamptz not null
);
create table vendor_invites (
  token_hash text primary key,
  vendor_id bigint not null references vendors(id) on delete cascade,
  expires_at timestamptz not null
);
