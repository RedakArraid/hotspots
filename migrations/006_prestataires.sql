-- Un gérant peut ouvrir plusieurs comptes marchands : le client choisit le sien.
create table pay_accounts (
  id bigint generated always as identity primary key,
  org_id bigint not null references orgs(id) on delete cascade,
  provider text not null,
  pay_live boolean not null,
  pay_token_enc text,
  -- Ce que le client lit sur le bouton.
  label text not null default '',
  enabled boolean not null default false,
  unique (org_id, provider)
);
insert into pay_accounts (org_id, provider, pay_live, pay_token_enc, enabled)
  select id, pay_provider, pay_live, pay_token_enc, online_enabled from orgs where pay_provider is not null;
alter table orgs drop column pay_provider, drop column pay_live, drop column pay_token_enc, drop column online_enabled;
