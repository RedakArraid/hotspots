-- Volume échangé : sessions terminées, puis session en cours.
alter table tickets add column bytes_done bigint not null default 0, add column bytes_last bigint not null default 0;
create index on tickets (org_id, activated_at);

-- Client régulier : un identifiant permanent, prolongé à chaque recharge.
create table customers (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  ticket_id bigint not null unique references tickets(id),
  name text not null,
  phone text not null default '',
  note text not null default '',
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index on customers (org_id);
create table recharges (
  id bigint generated always as identity primary key,
  customer_id bigint not null references customers(id) on delete cascade,
  plan_id bigint not null references plans(id),
  amount bigint not null,
  author text not null,
  at timestamptz not null default now()
);
create index on recharges (customer_id);

-- Une vente par ticket, plus une par recharge.
alter table sales add column recharge_id bigint unique references recharges(id);
alter table sales drop constraint sales_ticket_id_key;
create unique index sales_first_use on sales (ticket_id) where recharge_id is null;
create index on sales (ticket_id);
