-- PONTE TRINKS, etapa 2: compromissos sem paciente e controle do bloqueio no Trinks.
-- Rodar ANTES de implantar o código que usa estas colunas. Só acrescenta.

alter table public.agendamentos
  add column if not exists bloqueio_alvo text,
  add column if not exists bloqueio_proximo_em timestamptz,
  add column if not exists bloqueio_conflito integer;

create table if not exists public.compromissos (
  id uuid primary key default gen_random_uuid(),
  vendedor_id uuid not null references public.vendedores(id),
  inicio timestamptz not null,
  fim timestamptz not null,
  titulo text not null default 'Compromisso',
  status text not null default 'ativo' check (status in ('ativo', 'cancelado')),
  criado_em timestamptz not null default now(),
  bloqueio_trinks_id bigint,
  bloqueio_situacao text,
  bloqueio_assinatura text,
  bloqueio_tentativas integer not null default 0,
  bloqueio_erro text,
  bloqueio_alvo text,
  bloqueio_proximo_em timestamptz,
  bloqueio_conflito integer,
  check (fim > inicio)
);
create index if not exists compromissos_vendedor_inicio on public.compromissos (vendedor_id, inicio);
alter table public.compromissos enable row level security;

create table if not exists public.trinks_config (
  chave text primary key,
  valor text,
  atualizado_em timestamptz not null default now()
);
alter table public.trinks_config enable row level security;
