-- Sans compte de gérant, l'invitation donne accès à l'espace équipe.
alter table user_invites alter column org_id drop not null;
create index on bills (paid_at) where status = 'paid';
