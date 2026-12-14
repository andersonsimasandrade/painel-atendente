// Regras do financeiro da fisioterapia. Puro (sem banco): serve no servidor, no navegador e nos testes.

export type Forma = "pix" | "deposito" | "dinheiro" | "cartao" | "outro";
export type Via = "direto" | "arlete";
export type Categoria = "transporte" | "sala" | "material" | "anuncios" | "outro";

export const ROTULO_FORMA: Record<Forma, string> = { pix: "Pix", deposito: "Depósito / transferência", dinheiro: "Dinheiro", cartao: "Cartão", outro: "Outro" };
export const ROTULO_CATEGORIA: Record<Categoria, string> = { transporte: "Transporte (Uber etc.)", sala: "Sala / aluguel", material: "Material", anuncios: "Anúncios (lançado à mão)", outro: "Outra" };
const LOCAIS: Record<string, string> = { capoeiras: "Capoeiras (Arlete)", centro: "Centro", domiciliar: "Domiciliar" };
export const rotuloLocal = (l: string | null) => (l ? LOCAIS[l] ?? l : "Sem local");

export interface Pagamento {
  id: string;
  telefone: string;
  nome: string | null;
  valor: number;
  forma: Forma;
  via: Via;
  pago_em: string;
  recebido_em: string | null;
  observacao: string | null;
}

export interface Sessao {
  id: string;
  telefone: string;
  nome: string;
  data_hora: string;
  status: string;
  local: string | null;
  valor: number | null;
  pagamento_id: string | null;
}

export interface Despesa {
  id: string;
  data: string;
  categoria: Categoria;
  descricao: string | null;
  valor: number;
}

export type Situacao = "recebido" | "arlete" | "a_receber" | "sem_presenca" | "marcada" | "falta";

export const ROTULO_SITUACAO: Record<Situacao, string> = {
  recebido: "Pago",
  arlete: "Com a Arlete",
  a_receber: "A receber",
  sem_presenca: "Confirmar presença",
  marcada: "Marcada",
  falta: "Falta",
};

/** Dia (AAAA-MM-DD) no fuso de São Paulo. */
export const diaSP = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);

export function situacao(s: Sessao, p: Pagamento | undefined, agora = Date.now()): Situacao {
  if (s.pagamento_id && p) return p.recebido_em ? "recebido" : "arlete";
  if (s.status === "compareceu") return "a_receber";
  if (s.status === "faltou") return "falta";
  return new Date(s.data_hora).getTime() > agora ? "marcada" : "sem_presenca";
}

const cent = (v: number) => Math.round(v * 100);
export const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Reparte um pagamento entre as sessões marcadas. Quem já tem valor mantém; o que sobra é dividido entre as sem valor.
 * Sobrando dinheiro depois de cobrir todas, vira crédito. Faltando, recusa (para não dar como paga uma sessão que não foi).
 */
export function repartir(pago: number, valores: (number | null)[]): { ok: true; valores: number[] } | { ok: false; erro: string } {
  const conhecido = valores.reduce<number>((t, v) => t + cent(v ?? 0), 0);
  const semValor = valores.filter((v) => v === null).length;
  const sobra = cent(pago) - conhecido;
  if (sobra < 0 || (semValor > 0 && sobra < semValor)) {
    return { ok: false, erro: `O valor não cobre as sessões marcadas (elas somam ${brl(conhecido / 100)}${semValor ? `, fora ${semValor} sem valor` : ""}). Marque menos sessões ou ajuste o valor da sessão.` };
  }
  if (!semValor) return { ok: true, valores: valores as number[] };
  const parte = Math.floor(sobra / semValor);
  let resto = sobra - parte * semValor;
  return { ok: true, valores: valores.map((v) => (v !== null ? v : (parte + (resto-- > 0 ? 1 : 0)) / 100)) };
}

/** Quanto de um pagamento ainda não foi usado em sessão (adiantado / crédito). */
export function credito(p: Pagamento, sessoes: Sessao[]): number {
  const usado = sessoes.filter((s) => s.pagamento_id === p.id && s.status !== "cancelado").reduce((t, s) => t + cent(s.valor ?? 0), 0);
  return Math.max(0, cent(p.valor) - usado) / 100;
}

export interface Resumo {
  atendimentos: number;
  porLocal: { local: string; qtd: number; valor: number }[];
  valorAtendido: number;
  semValor: number;
  recebido: number;
  porForma: { forma: string; valor: number }[];
  aReceber: number;
  aReceberQtd: number;
  aReceberAntes: number;
  comArlete: number;
  creditos: number;
  semPresenca: number;
  anunciosMeta: number;
  anunciosGoogle: number;
  porCategoria: { categoria: string; valor: number }[];
  despesas: number;
  resultado: number;
}

/** Fecha as contas de um período. Atendimentos pela data da sessão; dinheiro pela data em que chegou. */
export function resumir(d: {
  sessoes: Sessao[];
  pagamentos: Pagamento[];
  despesas: Despesa[];
  anunciosMeta: number;
  anunciosGoogle: number;
  de: string;
  ate: string;
  agora?: number;
}): Resumo {
  const porId = new Map(d.pagamentos.map((p) => [p.id, p]));
  const no = (dia: string) => dia >= d.de && dia <= d.ate;
  const locais = new Map<string, { qtd: number; valor: number }>();
  let atendimentos = 0, valorAtendido = 0, semValor = 0, aReceber = 0, aReceberQtd = 0, aReceberAntes = 0, semPresenca = 0;
  for (const s of d.sessoes) {
    if (s.status === "cancelado") continue;
    const dia = diaSP(s.data_hora);
    const sit = situacao(s, s.pagamento_id ? porId.get(s.pagamento_id) : undefined, d.agora);
    if (sit === "a_receber") {
      if (no(dia)) {
        aReceber += cent(s.valor ?? 0);
        aReceberQtd++;
      } else if (dia < d.de) aReceberAntes += cent(s.valor ?? 0);
    }
    if (!no(dia)) continue;
    if (sit === "sem_presenca") semPresenca++;
    if (s.status !== "compareceu") continue;
    atendimentos++;
    valorAtendido += cent(s.valor ?? 0);
    if (s.valor === null) semValor++;
    const l = rotuloLocal(s.local);
    const x = locais.get(l) ?? { qtd: 0, valor: 0 };
    locais.set(l, { qtd: x.qtd + 1, valor: x.valor + cent(s.valor ?? 0) });
  }
  const formas = new Map<string, number>();
  let recebido = 0, comArlete = 0, creditos = 0;
  for (const p of d.pagamentos) {
    creditos += cent(credito(p, d.sessoes));
    if (!p.recebido_em) comArlete += cent(p.valor);
    else if (no(p.recebido_em)) {
      recebido += cent(p.valor);
      const f = p.via === "arlete" ? "Repasse da Arlete" : ROTULO_FORMA[p.forma];
      formas.set(f, (formas.get(f) ?? 0) + cent(p.valor));
    }
  }
  const cats = new Map<string, number>();
  for (const x of d.despesas) if (no(x.data)) cats.set(ROTULO_CATEGORIA[x.categoria], (cats.get(ROTULO_CATEGORIA[x.categoria]) ?? 0) + cent(x.valor));
  if (d.anunciosMeta) cats.set("Anúncios Meta (automático)", cent(d.anunciosMeta));
  if (d.anunciosGoogle) cats.set("Anúncios Google (automático)", cent(d.anunciosGoogle));
  const despesas = [...cats.values()].reduce((t, v) => t + v, 0);
  return {
    atendimentos,
    porLocal: [...locais].map(([local, x]) => ({ local, qtd: x.qtd, valor: x.valor / 100 })).sort((a, b) => b.qtd - a.qtd),
    valorAtendido: valorAtendido / 100,
    semValor,
    recebido: recebido / 100,
    porForma: [...formas].map(([forma, v]) => ({ forma, valor: v / 100 })).sort((a, b) => b.valor - a.valor),
    aReceber: aReceber / 100,
    aReceberQtd,
    aReceberAntes: aReceberAntes / 100,
    comArlete: comArlete / 100,
    creditos: creditos / 100,
    semPresenca,
    anunciosMeta: d.anunciosMeta,
    anunciosGoogle: d.anunciosGoogle,
    porCategoria: [...cats].map(([categoria, v]) => ({ categoria, valor: v / 100 })).sort((a, b) => b.valor - a.valor),
    despesas: despesas / 100,
    resultado: (recebido - despesas) / 100,
  };
}

/** Texto que o Anderson copia e manda ele mesmo para cobrar (o sistema não envia nada). */
export function textoCobranca(sessoes: Sessao[]): string {
  const linhas = [...sessoes].sort((a, b) => a.data_hora.localeCompare(b.data_hora)).map((s) => {
    const d = diaSP(s.data_hora);
    return `• ${d.slice(8, 10)}/${d.slice(5, 7)}: ${s.valor === null ? "valor a combinar" : brl(s.valor)}`;
  });
  const total = sessoes.reduce((t, s) => t + cent(s.valor ?? 0), 0) / 100;
  return `Olá! Segue o resumo das sessões de fisioterapia:\n${linhas.join("\n")}\nTotal: ${brl(total)}\nPode fazer por Pix. Obrigado!\nAnderson`;
}
