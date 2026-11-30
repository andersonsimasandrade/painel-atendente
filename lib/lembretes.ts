// Lógica PURA do lembrete pré-consulta (sem I/O) — testável isoladamente.
// O lembrete dispara ~3h antes: a rota roda de hora em hora e pega tudo que
// está a ≤ 3h30 da consulta e ainda não foi lembrado (idempotência na coluna
// lembrete_enviado_em garante 1 envio). Nunca dispara depois da hora.

import { ORIENTACAO_ESTACIONAMENTO_CENTRO } from "@/lib/site";

const JANELA_MS = 3.5 * 3600 * 1000; // 3h30 — cobre o gap do cron horário sem atrasar

const p2 = (n: number) => String(n).padStart(2, "0");

// HH:MM no fuso de São Paulo (offset fixo -03:00; BR sem horário de verão desde 2019).
export function horaSP(iso: string): string {
  const d = new Date(new Date(iso).getTime() - 3 * 3600 * 1000);
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

// Dos agendamentos ativos (já filtrados: status agendado/confirmado e sem lembrete),
// devolve os que estão dentro da janela: agora < data_hora ≤ agora + 3h30.
export function selecionarLembretes<T extends { data_hora: string }>(
  rows: T[],
  agora: Date = new Date(),
): T[] {
  const now = agora.getTime();
  const limite = now + JANELA_MS;
  return rows.filter((r) => {
    const t = new Date(r.data_hora).getTime();
    return Number.isFinite(t) && t > now && t <= limite;
  });
}

const LUGAR: Record<string, string> = {
  capoeiras: " no consultório de Capoeiras (Rua Joaquim Carneiro, 207, dentro da Estética Arlete)",
  centro: " no consultório do Centro (R. Altamiro Guimarães, 190, Sala 06, Espaço Beira Mar)",
  domiciliar: " em atendimento domiciliar, no seu endereço",
};

// Lembrete da consulta (~3h antes). Tom da marca: acolhedor e claro.
// No Centro (Espaço Beira Mar) segue também a orientação de estacionamento.
export function mensagemLembrete(
  _vendedorNome: string,
  nomeLead: string | null,
  iso: string,
  local?: string | null,
): string {
  const primeiro = nomeLead ? nomeLead.trim().split(/\s+/)[0] : "";
  const hora = horaSP(iso);
  const lugar = (local && LUGAR[local]) || "";
  const estacionamento = local === "centro" ? `${ORIENTACAO_ESTACIONAMENTO_CENTRO}\n\n` : "";
  return (
    `Olá${primeiro ? ", " + primeiro : ""}! Passando para lembrar da sua consulta de hoje, às *${hora}*${lugar}. 😊\n\n` +
    estacionamento +
    `Se tiver exames, ${local === "domiciliar" ? "deixe separado" : "leve para o atendimento"}. Qualquer imprevisto, é só avisar por aqui. Até logo!`
  );
}
