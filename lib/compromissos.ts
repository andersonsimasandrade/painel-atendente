// COMPROMISSOS sem paciente (banco, reunião, curso, almoço): ocupam a agenda, vão para o Google Agenda e bloqueiam o
// Trinks. Ficam numa tabela própria para nunca disparar mensagem, recibo ou tarefa de paciente. Server-only.
import { getClient } from "./db";
import { listarVendedores, getVendedorBySlug } from "./agenda";
import { sinalizarAgenda } from "./bloqueio-sinal";

export interface Compromisso {
  id: string;
  inicio: string;
  fim: string;
  titulo: string;
  status: string;
  bloqueio_situacao: string | null;
  bloqueio_erro: string | null;
  bloqueio_conflito: number | null;
}
const CAMPOS = "id, inicio, fim, titulo, status, bloqueio_situacao, bloqueio_erro, bloqueio_conflito";

/** De ontem em diante, só os ativos (para a tela da agenda). */
export async function listarCompromissos(): Promise<Compromisso[]> {
  const r = await getClient().from("compromissos").select(CAMPOS).eq("status", "ativo").gte("fim", new Date(Date.now() - 86400000).toISOString()).order("inicio", { ascending: true }).limit(300);
  return (r.data ?? []) as unknown as Compromisso[];
}

/** Todos (inclusive cancelados) na janela do Google Agenda. */
export async function compromissosParaSync(): Promise<Compromisso[]> {
  const r = await getClient()
    .from("compromissos")
    .select(CAMPOS)
    .gte("inicio", new Date(Date.now() - 8 * 86400000).toISOString())
    .lte("inicio", new Date(Date.now() + 120 * 86400000).toISOString())
    .order("inicio", { ascending: true })
    .limit(500);
  return (r.data ?? []) as unknown as Compromisso[];
}

type Resultado = { ok: true; aviso?: string } | { ok: false; error: string };

/** Valida "AAAA-MM-DD" + "HH:MM" de início e fim (fuso de São Paulo). */
export function periodo(data: unknown, inicio: unknown, fim: unknown): { inicio: string; fim: string } | { erro: string } {
  const d = String(data ?? "");
  const i = String(inicio ?? "");
  const f = String(fim ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(i) || !/^\d{2}:\d{2}$/.test(f)) return { erro: "Informe o dia, o início e o fim." };
  const a = new Date(`${d}T${i}:00-03:00`).getTime();
  const b = new Date(`${d}T${f}:00-03:00`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { erro: "Data ou hora inválida." };
  if (b <= a) return { erro: "O fim precisa ser depois do início." };
  return { inicio: new Date(a).toISOString(), fim: new Date(b).toISOString() };
}

/** Aviso (não impede) quando o compromisso cruza com uma consulta ou outro compromisso. */
async function avisoDeChoque(inicio: string, fim: string, ignorar?: string): Promise<string | undefined> {
  const sb = getClient();
  const desde = new Date(Date.parse(inicio) - 86400000).toISOString();
  const [ag, cp] = await Promise.all([
    sb.from("agendamentos").select("nome_lead, data_hora, duracao_min").neq("status", "cancelado").gte("data_hora", desde).lt("data_hora", fim),
    sb.from("compromissos").select("id, titulo, inicio, fim").eq("status", "ativo").gte("inicio", desde).lt("inicio", fim),
  ]);
  const nomes: string[] = [];
  for (const a of (ag.data ?? []) as { nome_lead: string | null; data_hora: string; duracao_min: number | null }[]) {
    if (Date.parse(a.data_hora) + (a.duracao_min ?? 60) * 60000 > Date.parse(inicio)) nomes.push(a.nome_lead ?? "uma consulta");
  }
  for (const c of (cp.data ?? []) as { id: string; titulo: string; fim: string }[]) {
    if (c.id !== ignorar && Date.parse(c.fim) > Date.parse(inicio)) nomes.push(c.titulo);
  }
  return nomes.length ? `Atenção: choque de horário com ${nomes.slice(0, 3).join(", ")}.` : undefined;
}

export async function criarCompromisso(titulo: string, p: { inicio: string; fim: string }): Promise<Resultado> {
  const slug = (await listarVendedores())[0]?.slug;
  const vend = slug ? await getVendedorBySlug(slug) : null;
  if (!vend) return { ok: false, error: "Nenhum consultor ativo." };
  const aviso = await avisoDeChoque(p.inicio, p.fim).catch(() => undefined);
  const r = await getClient().from("compromissos").insert({ vendedor_id: vend.id, titulo: titulo || "Compromisso", ...p });
  if (r.error) return { ok: false, error: "Não consegui gravar o compromisso." };
  sinalizarAgenda();
  return { ok: true, aviso };
}

export async function alterarCompromisso(id: string, titulo: string, p: { inicio: string; fim: string }): Promise<Resultado> {
  const aviso = await avisoDeChoque(p.inicio, p.fim, id).catch(() => undefined);
  const r = await getClient().from("compromissos").update({ titulo: titulo || "Compromisso", ...p }).eq("id", id).eq("status", "ativo").select("id");
  if (r.error || !r.data?.length) return { ok: false, error: "Compromisso não encontrado." };
  sinalizarAgenda();
  return { ok: true, aviso };
}

export async function cancelarCompromisso(id: string): Promise<Resultado> {
  const r = await getClient().from("compromissos").update({ status: "cancelado" }).eq("id", id).select("id");
  if (r.error || !r.data?.length) return { ok: false, error: "Compromisso não encontrado." };
  sinalizarAgenda();
  return { ok: true };
}
