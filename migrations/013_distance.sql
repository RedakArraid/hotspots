alter table routers
  -- Réglages à distance : le choix du gérant, puis ce que le routeur confirme lui-même.
  add column far_wanted boolean not null default false,
  add column far boolean not null default false,
  -- Wi-Fi, ports et comptes MikroTik lus sur le routeur, à la demande.
  add column inventory jsonb,
  add column inventory_at timestamptz,
  -- Deuxième connexion internet : { "mode": "s" | "p", "port": "ether3" }, et son état « principale,deuxième,deuxième utilisée ».
  add column net2 jsonb,
  add column net_state text not null default '';

-- Alertes WhatsApp : le numéro ne sert qu'une fois confirmé par un code.
alter table orgs
  add column whatsapp text not null default '',
  add column whatsapp_pending text not null default '',
  add column whatsapp_code text not null default '',
  add column whatsapp_code_until timestamptz;
alter table outbox add column whatsapp text;

-- Premiers réglages de la plateforme que l'équipe a choisi de laisser de côté.
alter table platform add column steps_skipped text[] not null default '{}';
alter table outbox drop constraint outbox_target, add constraint outbox_target check (num_nonnulls(chat_id, email, whatsapp) = 1);
