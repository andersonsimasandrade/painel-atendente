// Financeiro da fisioterapia: leitura e gravação. Nada aqui envia mensagem a paciente. Server-only.
import { getClient } from "./db";
import { ehNumeroInterno } from "./numeros-internos";
import { credito, repartir, resumir, type Categoria, type Despesa, type Forma, type Pagamento, type Resumo, type Sessao, type Via } from "./financeiro-regra";

export type Resultado = { ok: true } | { ok: false; error: string };
export interface Financeiro {
  sessoes: Sessao[];
  pagamentos: Pagamento[];
  despesas: Despesa[];
  resumo: Resumo;
}

const chave = (t: string) => t.replace(/\D/g, "").slice(-8);

export async function carregarFinanceiro(de: string, ate: string): Promise<Financeiro> {
  const sb = getClient();
  const [ag, pg, dp, ct, meta, google] = await Promise.all([
    sb.from("agendamentos").select("id, telefone_lead, nome_lead, data_hora, status, local, valor, pagamento_id").neq("status", "cancelado").order("data_hora", { ascending: false }).limit(5000),
    sb.from("pagamentos").select("id, telefone, nome, valor, forma, via, pago_em, recebido_em, observacao").order("pago_em", { ascending: false }).limit(5000),
    sb.from("despesas").select("id, data, categoria, descricao, valor").gte("data", de).lte("data", ate).order("data", { ascending: false }).limit(2000),
    sb.from("ff_contatos").select("telefone, nome").limit(5000),
    sb.from("trafego_diario").select("investimento").gte("data", de).lte("data", ate).limit(1000),
    sb.from("trafego_google_diario").select("custo").gte("dia", de).lte("dia", ate).limit(5000),
  ]);
  const falha = ag.error ?? pg.error ?? dp.error;
  if (falha) throw new Error(falha.message);
  const nomes = new Map<string, string>();
  for (const c of (ct.data ?? []) as { telefone: string; nome: string | null }[]) if (c.nome && chave(c.telefone).length === 8) nomes.set(chave(c.telefone), c.nome);
  const sessoes: Sessao[] = ((ag.data ?? []) as Record<string, unknown>[])
    .filter((r) => !r.telefone_lead || !ehNumeroInterno(String(r.telefone_lead)))
    .map((r) => ({
      id: String(r.id),
      telefone: String(r.telefone_lead ?? ""),
      nome: nomes.get(chave(String(r.telefone_lead ?? ""))) ?? String(r.nome_lead ?? "Paciente"),
      data_hora: String(r.data_hora),
      status: String(r.status),
      local: (r.local as string | null) ?? null,
      valor: r.valor === null || r.valor === undefined ? null : Number(r.valor),
      pagamento_id: (r.pagamento_id as string | null) ?? null,
    }));
  const pagamentos = ((pg.data ?? []) as unknown as Pagamento[]).map((p) => ({ ...p, valor: Number(p.valor) }));
  const despesas = ((dp.data ?? []) as unknown as Despesa[]).map((x) => ({ ...x, valor: Number(x.valor) }));
  const soma = (linhas: unknown, campo: string) => ((linhas ?? []) as Record<string, unknown>[]).reduce((t, l) => t + Math.round((Number(l[campo]) || 0) * 100), 0) / 100;
  const resumo = resumir({ sessoes, pagamentos, despesas, anunciosMeta: soma(meta.data, "investimento"), anunciosGoogle: soma(google.data, "custo"), de, ate });
  return { sessoes, pagamentos, despesas, resumo };
}

interface Linha {
  id: string;
  telefone_lead: string;
  nome_lead: string | null;
  status: string;
  valor: number | null;
  pagamento_id: string | null;
  data_hora: string;
}

/** Sessões escolhidas na tela, conferidas: existem, não canceladas, ainda sem pagamento e de um paciente só. */
async function sessoesLivres(ids: string[]): Promise<{ linhas: Linha[] } | { error: string }> {
  const r = await getClient().from("agendamentos").select("id, telefone_lead, nome_lead, status, valor, pagamento_id, data_hora").in("id", ids);
  if (r.error) return { error: "Não consegui ler as sessões." };
  const linhas = ((r.data ?? []) as unknown as Linha[]).sort((a, b) => a.data_hora.localeCompare(b.data_hora));
  if (linhas.length !== ids.length || linhas.some((l) => l.status === "cancelado")) return { error: "Alguma sessão não existe mais. Atualize a página." };
  if (linhas.some((l) => l.pagamento_id)) return { error: "Alguma sessão já tem pagamento registrado. Atualize a página." };
  const pessoas = new Set(linhas.map((l) => (l.telefone_lead ? chave(l.telefone_lead) : String(l.nome_lead).toLowerCase())));
  if (pessoas.size > 1) return { error: "Registre um paciente por vez." };
  return { linhas };
}

async function ligar(pagamentoId: string, linhas: Linha[], valores: number[]): Promise<boolean> {
  const sb = getClient();
  for (let i = 0; i < linhas.length; i++) {
    const u = await sb.from("agendamentos").update({ pagamento_id: pagamentoId, valor: valores[i] }).eq("id", linhas[i].id).is("pagamento_id", null).select("id");
    if (u.error || !u.data?.length) return false;
  }
  return true;
}

export async function registrarPagamento(p: {
  sessoes: string[];
  telefone: string;
  nome: string;
  valor: number;
  forma: Forma;
  via: Via;
  pago_em: string;
  recebido_em: string | null;
  observacao: string;
}): Promise<Resultado> {
  let linhas: Linha[] = [];
  let valores: number[] = [];
  if (p.sessoes.length) {
    const s = await sessoesLivres(p.sessoes);
    if ("error" in s) return { ok: false, error: s.error };
    const r = repartir(p.valor, s.linhas.map((l) => (l.valor === null ? null : Number(l.valor))));
    if (!r.ok) return { ok: false, error: r.erro };
    linhas = s.linhas;
    valores = r.valores;
  }
  const telefone = linhas[0]?.telefone_lead ?? p.telefone;
  const nome = linhas[0]?.nome_lead ?? p.nome;
  if (!telefone && !nome) return { ok: false, error: "Marque as sessões ou escreva o nome do paciente." };
  const sb = getClient();
  const ins = await sb
    .from("pagamentos")
    .insert({ telefone, nome: nome || null, valor: p.valor, forma: p.forma, via: p.via, pago_em: p.pago_em, recebido_em: p.recebido_em, observacao: p.observacao || null })
    .select("id");
  const id = (ins.data?.[0] as { id: string } | undefined)?.id;
  if (ins.error || !id) return { ok: false, error: "Não consegui gravar o pagamento." };
  if (!(await ligar(id, linhas, valores))) {
    await sb.from("pagamentos").delete().eq("id", id);
    return { ok: false, error: "Uma sessão mudou enquanto eu gravava. Atualize a página e tente de novo." };
  }
  return { ok: true };
}

/** Usa o que sobrou de um pagamento adiantado em outras sessões do mesmo paciente. */
export async function usarCredito(pagamentoId: string, ids: string[]): Promise<Resultado> {
  const sb = getClient();
  const pg = await sb.from("pagamentos").select("id, telefone, nome, valor, forma, via, pago_em, recebido_em, observacao").eq("id", pagamentoId).limit(1);
  const p = pg.data?.[0] as unknown as Pagamento | undefined;
  if (!p) return { ok: false, error: "Pagamento não encontrado." };
  const s = await sessoesLivres(ids);
  if ("error" in s) return { ok: false, error: s.error };
  if (p.telefone && s.linhas[0].telefone_lead && chave(p.telefone) !== chave(s.linhas[0].telefone_lead)) return { ok: false, error: "Esse adiantamento é de outro paciente." };
  const ja = await sb.from("agendamentos").select("id, status, valor, pagamento_id").eq("pagamento_id", pagamentoId);
  const sobra = credito({ ...p, valor: Number(p.valor) }, ((ja.data ?? []) as unknown as Sessao[]).map((x) => ({ ...x, valor: x.valor === null ? null : Number(x.valor) })));
  const r = repartir(sobra, s.linhas.map((l) => (l.valor === null ? null : Number(l.valor))));
  if (!r.ok) return { ok: false, error: r.erro };
  return (await ligar(pagamentoId, s.linhas, r.valores)) ? { ok: true } : { ok: false, error: "Não consegui gravar. Atualize a página." };
}

export async function marcarRepasse(ids: string[], data: string): Promise<Resultado> {
  const r = await getClient().from("pagamentos").update({ recebido_em: data }).in("id", ids).eq("via", "arlete").is("recebido_em", null).select("id");
  return r.error || !r.data?.length ? { ok: false, error: "Nenhum repasse pendente encontrado." } : { ok: true };
}

/** Apaga o registro do pagamento; as sessões voltam para "a receber". */
export async function desfazerPagamento(id: string): Promise<Resultado> {
  const sb = getClient();
  await sb.from("agendamentos").update({ pagamento_id: null }).eq("pagamento_id", id);
  const r = await sb.from("pagamentos").delete().eq("id", id).select("id");
  return r.error || !r.data?.length ? { ok: false, error: "Pagamento não encontrado." } : { ok: true };
}

export async function definirValor(sessao: string, valor: number | null): Promise<Resultado> {
  const r = await getClient().from("agendamentos").update({ valor }).eq("id", sessao).is("pagamento_id", null).select("id");
  return r.error || !r.data?.length ? { ok: false, error: "Não consegui mudar o valor (sessão já paga?)." } : { ok: true };
}

export async function lancarDespesa(d: { data: string; categoria: Categoria; descricao: string; valor: number }): Promise<Resultado> {
  const r = await getClient().from("despesas").insert({ ...d, descricao: d.descricao || null });
  return r.error ? { ok: false, error: "Não consegui gravar a despesa." } : { ok: true };
}

export async function apagarDespesa(id: string): Promise<Resultado> {
  const r = await getClient().from("despesas").delete().eq("id", id).select("id");
  return r.error || !r.data?.length ? { ok: false, error: "Despesa não encontrada." } : { ok: true };
}
