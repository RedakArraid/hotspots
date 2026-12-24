-- Migration 002 : parité complète HotspotVault (Lots 1 à 4)

alter table orgs
  add column if not exists tier text not null default 'starter' check (tier in ('starter','business')),
  add column if not exists referral_code text unique,
  add column if not exists referred_by bigint references orgs(id) on delete set null,
  add column if not exists online_mode text not null default 'merchant' check (online_mode in ('merchant','platform')),
  add column if not exists payout_phone text not null default '',
  add column if not exists payout_method text not null default 'wave',
  add column if not exists theme text not null default 'auto' check (theme in ('auto','light','dark')),
  add column if not exists notif_prefs jsonb not null default '{"offline":true,"online":true,"restart":true,"sale":true,"low_stock":true}'::jsonb,
  add column if not exists loyalty_enabled boolean not null default false,
  add column if not exists loyalty_every integer not null default 5 check (loyalty_every between 2 and 50),
  add column if not exists loyalty_plan_id bigint references plans(id) on delete set null,
  add column if not exists outage_schedule jsonb not null default '[]'::jsonb,
  add column if not exists onboarding_dismissed boolean not null default false;

update orgs
  set referral_code = 'WZ-' || upper(substr(md5(id::text || webhook_key), 1, 6))
  where referral_code is null;

alter table users
  add column if not exists role text not null default 'owner' check (role in ('owner','associate','viewer','vendor')),
  add column if not exists vendor_id bigint references vendors(id) on delete set null,
  add column if not exists phone text not null default '';

create unique index if not exists users_phone_unique_idx on users (phone) where phone <> '';

alter table plans
  add column if not exists lock_mac boolean not null default false,
  add column if not exists speed_preset text not null default 'custom';

alter table vendors
  add column if not exists suspended boolean not null default false;

alter table support_requests
  add column if not exists kind text not null default 'support' check (kind in ('support','service'));

do $$
declare
  c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'support_requests'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table support_requests drop constraint %I', c);
  end loop;
end $$;

alter table support_requests
  add constraint support_requests_status_check
  check (status in ('open','in_progress','to_confirm','answered','closed'));

alter table audit
  add column if not exists is_team boolean not null default false,
  add column if not exists subject text not null default '';

create table if not exists notifications (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  kind text not null default 'info',
  title text not null,
  body text not null default '',
  link text not null default '',
  read_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_org_created_idx on notifications (org_id, created_at desc);

create table if not exists client_accounts (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  router_id bigint references routers(id) on delete set null,
  plan_id bigint not null references plans(id),
  username text not null,
  password text not null,
  status text not null default 'active' check (status in ('active','expired','suspended')),
  expires_at timestamptz,
  quota_mb integer,
  mac text,
  created_at timestamptz not null default now(),
  unique (org_id, username)
);
create index if not exists client_accounts_org_status_idx on client_accounts (org_id, status);

create table if not exists client_recharges (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  account_id bigint not null references client_accounts(id) on delete cascade,
  plan_id bigint not null references plans(id),
  amount bigint not null,
  duration_s bigint,
  created_at timestamptz not null default now()
);
create index if not exists client_recharges_account_idx on client_recharges (account_id, created_at desc);

create table if not exists credit_recharges (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  tier text not null default 'starter',
  days integer not null,
  bonus_days integer not null default 0,
  amount bigint not null,
  provider text not null default 'mobile_money',
  status text not null default 'paid' check (status in ('pending','paid','failed')),
  paid_at timestamptz default now(),
  created_at timestamptz not null default now()
);
create index if not exists credit_recharges_org_idx on credit_recharges (org_id, created_at desc);

create table if not exists payout_requests (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  amount bigint not null check (amount > 0),
  method text not null,
  phone text not null default '',
  status text not null default 'pending' check (status in ('pending','paid','rejected','applied_to_credit')),
  note text not null default '',
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists payout_requests_org_idx on payout_requests (org_id, created_at desc);

create table if not exists referrals (
  id bigint generated always as identity primary key,
  referrer_org_id bigint not null references orgs(id) on delete cascade,
  referred_org_id bigint not null unique references orgs(id) on delete cascade,
  status text not null default 'registered' check (status in ('registered','rewarded')),
  referrer_days integer not null default 0,
  referred_days integer not null default 0,
  rewarded_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists referrals_referrer_idx on referrals (referrer_org_id);

create table if not exists service_orders (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  kind text not null check (kind in ('hotspot_setup','multi_wan_2','multi_wan_3','multi_wan_4')),
  price bigint not null,
  status text not null default 'pending' check (status in ('pending','in_progress','active','cancelled')),
  router_name text not null default '',
  notes text not null default '',
  wan_status jsonb not null default '[]'::jsonb,
  support_request_id bigint references support_requests(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists service_orders_org_idx on service_orders (org_id, created_at desc);

create table if not exists org_invitations (
  token_hash text primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  email text not null,
  name text not null,
  role text not null check (role in ('associate','viewer','vendor')),
  vendor_id bigint references vendors(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
