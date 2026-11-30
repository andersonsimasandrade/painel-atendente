// REGRA do bloqueio no Trinks (função pura, sem banco): dado o estado de uma consulta ou compromisso, o que pedir ao
// Painel Estética 360? O bloqueio vale para o horário exato, sem margem de deslocamento.

export interface ItemBloqueio {
  inicio: string; // ISO
  fim: string; // ISO
  ativo: boolean; // não cancelado
  veioDoTrinks: boolean; // origem = trinks: nunca pedir bloqueio
  ligadoAoTrinks: boolean; // consulta do painel que a recepção também lançou no Trinks: o bloqueio sobra
  assinatura: string | null; // último estado aceito: "ini|fim", "cancelado" ou "pre|ini|fim" (já existia ao ligar, na Arlete)
  alvo: string | null; // estado da última tentativa
  tentativas: number;
  proximoEm: string | null; // não tentar o MESMO alvo antes disso
}

export interface Pedido {
  acao: "criar" | "alterar" | "cancelar";
  alvo: string; // assinatura que passa a valer se der certo
}

export const assinaturaAtiva = (inicio: string, fim: string) => `${new Date(inicio).toISOString()}|${new Date(fim).toISOString()}`;

export function decidirBloqueio(i: ItemBloqueio, agora = Date.now()): Pedido | null {
  if (i.veioDoTrinks) return null;
  const a = i.assinatura;
  const enviado = !!a && a !== "cancelado" && !a.startsWith("pre|"); // há um bloqueio nosso lá
  // Um "criar" sem resposta pode ter entrado do outro lado: na dúvida, cancela também.
  const talvezEnviado = !a && i.tentativas > 0;

  let pedido: Pedido | null = null;
  if (i.ligadoAoTrinks || !i.ativo) {
    if (enviado || talvezEnviado) pedido = { acao: "cancelar", alvo: "cancelado" };
  } else {
    if (Date.parse(i.fim) <= agora) return null; // passado não se bloqueia
    const sig = assinaturaAtiva(i.inicio, i.fim);
    if (a !== sig && a !== `pre|${sig}`) pedido = { acao: enviado ? "alterar" : "criar", alvo: sig };
  }
  if (!pedido) return null;
  if (i.alvo === pedido.alvo && i.proximoEm && Date.parse(i.proximoEm) > agora) return null; // aguardando para tentar de novo
  return pedido;
}

/** Intervalo até a próxima tentativa, conforme quantas já falharam: 1, 2, 5, 15, 30 e depois 60 minutos. */
export function esperaMinutos(tentativas: number): number {
  return [1, 2, 5, 15, 30][Math.max(0, tentativas - 1)] ?? 60;
}
