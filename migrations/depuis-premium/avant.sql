-- Base créée par la version « premium » (002_premium.sql) : ses ajouts sont rangés dans un schéma à part,
-- et le schéma principal revient à celui de 001_init.sql. Les migrations normales passent ensuite,
-- puis apres.sql reprend les données. Le schéma « premium » reste comme archive.
create schema premium;

create table premium.orgs as select id, tier, referral_code, referred_by, online_mode, payout_phone, payout_method, theme, notif_prefs,
  loyalty_enabled, loyalty_every, loyalty_plan_id, outage_schedule, onboarding_dismissed from orgs;
alter table orgs drop column tier, drop column referral_code, drop column referred_by, drop column online_mode, drop column payout_phone,
  drop column payout_method, drop column theme, drop column notif_prefs, drop column loyalty_enabled, drop column loyalty_every,
  drop column loyalty_plan_id, drop column outage_schedule, drop column onboarding_dismissed;

create table premium.users as select id, org_id, email, name, pass_hash, role, vendor_id, phone from users;
alter table users drop column role, drop column vendor_id, drop column phone;

create table premium.plans as select id, lock_mac, speed_preset from plans;
alter table plans drop column lock_mac, drop column speed_preset;

create table premium.vendors as select id, suspended from vendors;
alter table vendors drop column suspended;

create table premium.support_requests as select id, kind from support_requests;
alter table support_requests drop column kind;

create table premium.audit as select id, is_team, subject from audit where is_team or subject <> '';
alter table audit drop column is_team, drop column subject;

alter table notifications set schema premium;
alter table client_accounts set schema premium;
alter table client_recharges set schema premium;
alter table credit_recharges set schema premium;
alter table payout_requests set schema premium;
alter table referrals set schema premium;
alter table service_orders set schema premium;
alter table org_invitations set schema premium;
