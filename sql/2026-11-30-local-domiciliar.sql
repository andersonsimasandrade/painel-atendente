-- Atendimento domiciliar como terceiro local da agenda (já aplicado em 30/11/2026).
alter table public.agendamentos drop constraint if exists agendamentos_local_ck;
alter table public.agendamentos add constraint agendamentos_local_ck
  check (local is null or local = any (array['capoeiras'::text, 'centro'::text, 'domiciliar'::text]));
