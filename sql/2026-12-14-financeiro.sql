-- Financeiro da fisioterapia: o que foi pago, como, quando, o que a Estética Arlete ainda precisa repassar e as despesas.
-- Só acrescenta tabelas e uma coluna; não altera nada do que já existe. Rodar no SQL Editor do Supabase antes de publicar.

create table if not exists public.pagamentos (
  id uuid primary key default gen_random_uuid(),
  telefone text not null default '',
  nome text,
  valor numeric(10,2) not null check (valor > 0),
  forma text not null check (forma in ('pix', 'deposito', 'dinheiro', 'cartao', 'outro')),
  via text not null default 'direto' check (via in ('direto', 'arlete')),
  pago_em date not null,      -- quando o paciente pagou
  recebido_em date,           -- quando o dinheiro chegou ao Anderson (vazio = ainda com a Arlete)
  observacao text,
  criado_em timestamptz not null default now()
);
alter table public.pagamentos enable row level security;

alter table public.agendamentos add column if not exists pagamento_id uuid references public.pagamentos(id) on delete set null;
create index if not exists agendamentos_pagamento on public.agendamentos (pagamento_id) where pagamento_id is not null;

create table if not exists public.despesas (
  id uuid primary key default gen_random_uuid(),
  data date not null,
  categoria text not null check (categoria in ('transporte', 'sala', 'material', 'anuncios', 'outro')),
  descricao text,
  valor numeric(10,2) not null check (valor > 0),
  criado_em timestamptz not null default now()
);
alter table public.despesas enable row level security;
