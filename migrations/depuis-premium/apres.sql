-- Suite de avant.sql, une fois le schéma principal à jour.

update orgs o set
  ref_code = p.referral_code,
  referred_by = p.referred_by,
  referral_paid = exists (select 1 from premium.referrals r where r.referred_org_id = o.id and r.status = 'rewarded'),
  steps_hidden = p.onboarding_dismissed,
  muted = array(select k from unnest(array['offline','online','restart','sale','low_stock']) k where p.notif_prefs ->> k = 'false'),
  closures = p.outage_schedule,
  loyalty_every = case when p.loyalty_enabled and p.loyalty_plan_id is not null then p.loyalty_every end,
  loyalty_plan_id = case when p.loyalty_enabled then p.loyalty_plan_id end,
  loyalty_since = case when p.loyalty_enabled and p.loyalty_plan_id is not null then now() end
from premium.orgs p where p.id = o.id;

-- L'encaissement par la plateforme n'existe plus : le gérant ouvre son propre compte marchand.
update pay_accounts a set enabled = false from premium.orgs p where p.id = a.org_id and p.online_mode = 'platform';

update users u set
  role = case p.role when 'associate' then 'manager' when 'viewer' then 'reader' else 'owner' end,
  phone = p.phone,
  theme = coalesce((select o.theme from premium.orgs o where o.id = u.org_id), 'auto')
from premium.users p where p.id = u.id;

update plans x set lock_device = p.lock_mac, devices = case when p.lock_mac then 1 else x.devices end from premium.plans p where p.id = x.id;

-- Un vendeur se connecte désormais avec son téléphone, sur sa propre page.
update vendors v set
  suspended = p.suspended,
  phone = coalesce(nullif(v.phone, ''), u.phone, ''),
  pass_hash = case when coalesce(nullif(v.phone, ''), u.phone, '') <> '' then u.pass_hash end
from premium.vendors p left join lateral (select phone, pass_hash from premium.users where role = 'vendor' and vendor_id = p.id order by id limit 1) u on true
where p.id = v.id;
delete from users where id in (select id from premium.users where role = 'vendor');

update support_requests s set kind = p.kind from premium.support_requests p where p.id = s.id;
insert into service_orders (org_id, kind, price, status, router_name, notes, request_id, created_at)
  select org_id, kind, price, status, router_name, notes, support_request_id, created_at from premium.service_orders order by id;
insert into notices (org_id, text, at)
  select org_id, case when body in ('', title) then title else title || ' : ' || body end, created_at from premium.notifications order by id;
update users u set seen_notice = coalesce((select max(n.id) from notices n where n.org_id = u.org_id), 0);

-- Comptes clients rechargeables : un ticket permanent et une fiche client.
create table premium.client_tickets (account_id bigint primary key, ticket_id bigint not null);
do $$
declare
  a record;
  t bigint;
  c bigint;
  r bigint;
  x record;
begin
  for a in
    select k.*, p.price, p.duration_s, coalesce(k.router_id, (select min(id) from routers where org_id = k.org_id and deleted_at is null), (select min(id) from routers where org_id = k.org_id)) site
    from premium.client_accounts k join plans p on p.id = k.plan_id order by k.id
  loop
    if a.site is null then
      raise notice 'Compte client % laissé dans l''archive : aucun routeur.', a.username;
      continue;
    end if;
    insert into tickets (org_id, router_id, plan_id, code, password, price, duration_s, quota_mb, everywhere, suspended, status, activated_at, expires_at, mac, created_at)
    values (a.org_id, a.site, a.plan_id,
      case when exists (select 1 from tickets where org_id = a.org_id and code = a.username) then a.username || '-' || a.id else a.username end,
      nullif(a.password, a.username), a.price, case when a.expires_at is null then 315360000 else a.duration_s end, a.quota_mb, a.router_id is null,
      a.status = 'suspended', case when a.expires_at <= now() or a.status = 'expired' then 'expired' else 'active' end,
      a.created_at, coalesce(a.expires_at, a.created_at + interval '315360000 seconds'), a.mac, a.created_at)
    returning id into t;
    insert into customers (org_id, ticket_id, name, created_at) values (a.org_id, t, a.username, a.created_at) returning id into c;
    insert into premium.client_tickets values (a.id, t);
    -- Ces recharges manquaient dans les ventes.
    for x in select * from premium.client_recharges where account_id = a.id order by id loop
      insert into recharges (customer_id, plan_id, amount, author, at) values (c, x.plan_id, x.amount, 'Version précédente', x.created_at) returning id into r;
      insert into sales (org_id, router_id, plan_id, ticket_id, channel, amount, sold_at, recharge_id)
        values (a.org_id, a.site, x.plan_id, t, 'direct', x.amount, x.created_at, r);
    end loop;
  end loop;
end $$;

-- Ordres au format précédent : tout est renvoyé quand le routeur est relié à nouveau.
delete from router_ops where acked_at is null;
insert into audit (org_id, author, what)
  select id, 'Plateforme', 'Base reprise de la version précédente. Reliez vos routeurs à nouveau pour mettre leurs scripts à jour.' from orgs;
insert into notices (org_id, text)
  select id, '🔁 La plateforme a changé de version. Ouvrez chaque routeur et reliez-le à nouveau : ses scripts sont anciens. Vos tickets sont gardés.' from orgs o where exists (select 1 from routers r where r.org_id = o.id and r.token_hash is not null and r.deleted_at is null);
