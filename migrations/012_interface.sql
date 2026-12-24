-- Réglages de chaque personne : apparence, et téléphone pour se connecter sans adresse e-mail.
alter table users
  add column theme text not null default 'auto' check (theme in ('auto','light','dark')),
  add column phone text not null default '';
create unique index users_phone on users (phone) where phone <> '';

alter table orgs
  -- Premiers pas masqués sur l'accueil.
  add column steps_hidden boolean not null default false,
  -- Alertes que le gérant ne veut pas recevoir sur Telegram. Elles restent dans la page Alertes.
  add column muted text[] not null default '{}',
  -- Fermetures du Wi-Fi, chaque jour, à l'heure du routeur : [{ "label": "Nuit", "from": "23:00", "to": "06:00" }]
  add column closures jsonb not null default '[]',
  -- Un ticket de ce forfait est offert tous les loyalty_every achats en ligne d'un même appareil.
  add column loyalty_every integer check (loyalty_every between 2 and 50),
  add column loyalty_plan_id bigint references plans(id) on delete set null,
  add column loyalty_since timestamptz;

-- Dernier horaire envoyé au routeur : il change avec les réglages, et avec l'heure d'été.
alter table routers add column hours text not null default '';

-- Ticket offert : l'achat qui l'a déclenché.
alter table tickets add column gift_of uuid unique references payments(id);
create index on payments (org_id, mac) where status = 'paid';

-- Une seule alerte par baisse de stock.
create table stock_alerts (
  plan_id bigint not null references plans(id) on delete cascade,
  router_id bigint not null references routers(id) on delete cascade,
  at timestamptz not null default now(),
  primary key (plan_id, router_id)
);

alter table support_requests
  add column kind text not null default 'support' check (kind in ('support','service')),
  drop constraint support_requests_status_check,
  add constraint support_requests_status_check check (status in ('open','in_progress','to_confirm','answered','closed'));

-- Prestations demandées à l'équipe.
create table service_orders (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  kind text not null,
  -- Vide : prix à convenir.
  price bigint,
  status text not null default 'pending' check (status in ('pending','in_progress','active','cancelled')),
  router_name text not null default '',
  notes text not null default '',
  request_id bigint references support_requests(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on service_orders (org_id, id desc);
create index on service_orders (request_id);
