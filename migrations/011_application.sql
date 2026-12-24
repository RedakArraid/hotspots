-- Demandes envoyées par l'application mobile. Une demande renvoyée après une coupure de réseau n'est exécutée qu'une fois.
create table app_requests (
  key text primary key,
  -- Vide tant que la première exécution n'est pas finie.
  reply jsonb,
  at timestamptz not null default now()
);
create index on app_requests (at);
