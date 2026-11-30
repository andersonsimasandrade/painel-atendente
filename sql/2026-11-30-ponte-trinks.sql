-- PONTE TRINKS (Estética Arlete) — etapa 1.
-- Rodar ANTES de implantar o código que usa estas colunas. Só acrescenta; não apaga dados.

alter table public.agendamentos
  add column if not exists trinks_agendamento_id bigint,
  add column if not exists trinks_servico text,
  add column if not exists trinks_status text,
  add column if not exists trinks_enviado_em timestamptz,
  add column if not exists valor numeric(10,2),
  add column if not exists bloqueio_trinks_id bigint,
  add column if not exists bloqueio_situacao text,
  add column if not exists bloqueio_assinatura text,
  add column if not exists bloqueio_tentativas integer not null default 0,
  add column if not exists bloqueio_erro text;

create unique index if not exists agendamentos_trinks_id
  on public.agendamentos (trinks_agendamento_id) where trinks_agendamento_id is not null;

-- Horário repetido continua proibido para o que o painel marca; o que vem do Trinks é um fato e entra sempre (o painel avisa o choque).
drop index if exists public.agendamentos_horario_unico;
drop index if exists public.agendamentos_slot_ativo;
create unique index if not exists agendamentos_horario_unico
  on public.agendamentos (vendedor_id, data_hora)
  where status <> 'cancelado' and origem is distinct from 'trinks';

-- Último aviso recebido de cada horário do Trinks (aviso repetido ou fora de ordem não duplica nem ressuscita).
create table if not exists public.trinks_eventos (
  trinks_agendamento_id bigint primary key,
  acao text not null,
  enviado_em timestamptz,
  atualizado_em timestamptz not null default now()
);
alter table public.trinks_eventos enable row level security;

-- Paciente que chegou pela Arlete: o sistema nunca manda mensagem automática para ele.
alter table public.ff_contatos
  add column if not exists sem_mensagens_automaticas boolean not null default false;

-- Sem celular, o horário fica sem vínculo com cadastro (antes o telefone vazio poderia casar com um cadastro qualquer).
create or replace function public.trg_agendamento_antes()
 returns trigger language plpgsql as $function$
declare v_tel text; v_chave text;
begin
  v_chave := right(regexp_replace(new.telefone_lead, '\D', '', 'g'), 8);
  if length(v_chave) < 8 then return new; end if;
  -- o mesmo número pode vir com ou sem o 9: grava na forma que o cadastro (e o robô) conhece
  select telefone, origem_canal into v_tel, new.origem_canal
    from public.ff_contatos
   where right(regexp_replace(telefone, '\D', '', 'g'), 8) = v_chave
   order by (telefone = new.telefone_lead) desc limit 1;
  if v_tel is not null then new.telefone_lead := v_tel; end if;
  return new;
end $function$;

-- Horário do Trinks não gera conversão de anúncio.
create or replace function public.trg_agendamento_depois()
 returns trigger language plpgsql as $function$
declare t text;
begin
  if new.origem is distinct from 'trinks'
     and length(right(regexp_replace(new.telefone_lead, '\D', '', 'g'), 8)) = 8
     and new.status in ('agendado','confirmado') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    for t in select telefone from public.ff_contatos where right(regexp_replace(telefone, '\D', '', 'g'), 8) = right(regexp_replace(new.telefone_lead, '\D', '', 'g'), 8) loop
      perform public.gerar_conversoes_do_contato(t);
    end loop;
  end if;
  return null;
end $function$;

-- Paciente da Arlete não entra no funil de vendas.
create or replace function public.negocio_ao_criar_contato()
 returns trigger language plpgsql as $function$
begin
  if new.sem_mensagens_automaticas then return new; end if;
  -- Estabelecimentos da campanha de parcerias não são negócios (não entram no funil de pacientes).
  if exists (select 1 from public.prospeccao p where p.telefone is not null and right(p.telefone, 8) = right(new.telefone, 8)) then
    return new;
  end if;
  insert into public.negocios (telefone, tipo, status, criado_em)
  values (new.telefone, 'inicial', 'aberto', coalesce(new.primeira_interacao, now()))
  on conflict do nothing;
  return new;
end $function$;
