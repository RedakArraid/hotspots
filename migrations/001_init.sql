-- Tous les montants sont des entiers, dans la plus petite unité usuelle de la devise
-- (XOF et XAF : 1 = 1 F ; EUR, GHS : 1 = 0,01).

create table orgs (
  id bigint generated always as identity primary key,
  name text not null,
  country text not null,
  currency text not null,
  decimals smallint not null default 0,
  timezone text not null,
  phone text not null default '',
  portal_message text not null default '',
  suspended boolean not null default false,
  paid_until date,
  max_routers integer not null default 20,
  telegram_chat_id text,
  telegram_link_code text unique,
  online_enabled boolean not null default false,
  pay_provider text,
  pay_live boolean not null default false,
  pay_token_enc text,
  webhook_key text not null unique,
  created_at timestamptz not null default now()
);

create table users (
  id bigint generated always as identity primary key,
  org_id bigint references orgs(id) on delete cascade,
  email text not null unique check (email = lower(email)),
  name text not null,
  pass_hash text not null,
  totp_secret_enc text,
  totp_enabled boolean not null default false,
  totp_last_step bigint not null default 0,
  is_super boolean not null default false,
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id bigint not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table password_resets (
  token_hash text primary key,
  user_id bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null
);

create table routers (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  name text not null,
  place text not null default '',
  timezone text not null,
  slug text not null unique,
  token_hash text unique,
  enroll_hash text unique,
  enroll_expires timestamptz,
  state text not null default 'pending' check (state in ('pending','online','offline')),
  state_since timestamptz not null default now(),
  last_seen timestamptz,
  version text,
  board text,
  uptime_s bigint,
  clock_ok boolean,
  login_host text,
  active_count integer not null default 0,
  active_list jsonb not null default '[]',
  fast_until timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index on routers (org_id);

create table router_events (
  id bigint generated always as identity primary key,
  router_id bigint not null references routers(id) on delete cascade,
  kind text not null check (kind in ('online','offline','restart')),
  at timestamptz not null default now(),
  gap_s bigint
);
create index on router_events (router_id, at desc);

create table plans (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  name text not null,
  price bigint not null check (price >= 0),
  duration_s bigint not null check (duration_s >= 300),
  up_kbps integer not null check (up_kbps > 0),
  down_kbps integer not null check (down_kbps > 0),
  devices smallint not null default 1 check (devices between 1 and 20),
  quota_mb integer check (quota_mb > 0),
  online boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index on plans (org_id);

create table vendors (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  name text not null,
  phone text not null default '',
  commission_pct numeric(5,2) not null default 0 check (commission_pct between 0 and 100),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index on vendors (org_id);

create table batches (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  router_id bigint not null references routers(id),
  plan_id bigint not null references plans(id),
  vendor_id bigint references vendors(id),
  qty integer not null,
  created_at timestamptz not null default now()
);
create index on batches (org_id, created_at desc);

create table payments (
  id uuid primary key default gen_random_uuid(),
  org_id bigint not null references orgs(id) on delete cascade,
  router_id bigint not null references routers(id),
  plan_id bigint not null references plans(id),
  provider text not null,
  live boolean not null,
  amount bigint not null,
  currency text not null,
  status text not null default 'pending' check (status in ('pending','paid','failed','abandoned','review')),
  detail text,
  mac text,
  payer_last4 text,
  provider_ref text,
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  paid_at timestamptz
);
create index on payments (org_id, created_at desc);
create index on payments (status, created_at);

create table tickets (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  router_id bigint not null references routers(id),
  plan_id bigint not null references plans(id),
  batch_id bigint references batches(id),
  vendor_id bigint references vendors(id),
  payment_id uuid unique references payments(id),
  code text not null,
  price bigint not null,
  duration_s bigint not null,
  quota_mb integer,
  status text not null default 'new' check (status in ('new','active','expired','deleted')),
  synced_at timestamptz,
  activated_at timestamptz,
  expires_at timestamptz,
  mac text,
  created_at timestamptz not null default now(),
  unique (org_id, code)
);
create index on tickets (batch_id);
create index on tickets (router_id, status);
create index on tickets (vendor_id, status);
create index on tickets (org_id, status);

-- Une vente est enregistrée à la première connexion du ticket, ou au paiement en ligne.
create table sales (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  router_id bigint not null references routers(id),
  plan_id bigint not null references plans(id),
  vendor_id bigint references vendors(id),
  ticket_id bigint not null unique references tickets(id),
  channel text not null check (channel in ('direct','vendor','online')),
  amount bigint not null,
  commission bigint not null default 0,
  sold_at timestamptz not null
);
create index on sales (org_id, sold_at desc);
create index on sales (vendor_id);

create table vendor_payments (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  vendor_id bigint not null references vendors(id),
  amount bigint not null check (amount > 0),
  note text not null default '',
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);
create index on vendor_payments (vendor_id);

-- File d'ordres envoyés aux routeurs. Chaque ordre peut être rejoué sans effet double.
create table router_ops (
  id bigint generated always as identity primary key,
  router_id bigint not null references routers(id) on delete cascade,
  line text not null,
  ticket_id bigint references tickets(id),
  created_at timestamptz not null default now(),
  -- Lot d'envoi. Le routeur confirme un lot, jamais un ordre qu'il n'a pas reçu.
  sent_batch text,
  acked_at timestamptz,
  failed boolean not null default false
);
create index router_ops_pending on router_ops (router_id, id) where acked_at is null;
create index on router_ops (ticket_id);

create table blocked_devices (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  mac text not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  unique (org_id, mac)
);

create table outbox (
  id bigint generated always as identity primary key,
  chat_id text not null,
  text text not null,
  created_at timestamptz not null default now(),
  next_try timestamptz not null default now(),
  attempts integer not null default 0,
  sent_at timestamptz
);
create index outbox_pending on outbox (next_try) where sent_at is null;

create table support_requests (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  subject text not null,
  status text not null default 'open' check (status in ('open','answered','closed')),
  assigned_to bigint references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on support_requests (org_id);

create table support_messages (
  id bigint generated always as identity primary key,
  request_id bigint not null references support_requests(id) on delete cascade,
  from_team boolean not null,
  author text not null,
  body text not null,
  at timestamptz not null default now()
);
create index on support_messages (request_id);

create table audit (
  id bigint generated always as identity primary key,
  org_id bigint,
  author text not null,
  what text not null,
  at timestamptz not null default now()
);
create index on audit (org_id, at desc);

create function audit_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'Le journal ne peut être ni modifié ni effacé';
end $$;
create trigger audit_append_only before update or delete or truncate on audit
  for each statement execute function audit_is_append_only();
