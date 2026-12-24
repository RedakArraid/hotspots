-- Dépense mensuelle d'un site : internet, électricité, loyer. Sert au calcul du bénéfice.
alter table routers add column monthly_cost bigint not null default 0 check (monthly_cost >= 0);
-- Plus grand nombre de clients connectés, heure par heure.
create table router_hours (
  router_id bigint not null references routers(id) on delete cascade,
  hour timestamptz not null,
  peak integer not null,
  primary key (router_id, hour)
);
