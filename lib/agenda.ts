import { getClient } from "./db";
import { Vendedor } from "./types";
import { variantesTelefone } from "./telefone";
import type { Compromisso, LocalId } from "./deslocamento";
import { ehLocal } from "./locais";
import { sinalizarAgenda } from "./bloqueio-sinal";

export async function getVendedorBySlug(slug: string): Promise<Vendedor | null> {
  try {
    const s = getClient();
    const res = await s
      .from("vendedores")
      .select("id, slug, nome, instancia_whatsapp, fuso, disponibilidade, ativo")
      .eq("slug", slug)
      .eq("ativo", true)
      .limit(1);
    if (res.error || !res.data?.length) return null;
    return res.data[0] as unknown as Vendedor;
  } catch (e) {
    console.error("[getVendedorBySlug]", e);
    return null;
  }
}

/** Duração assumida do horário que se quer oferecer, ao conferir se ele cruza com uma sessão já marcada. */
const DURACAO_OFERTA_MIN = 60;

// Inícios (ISO) que NÃO podem ser oferecidos: todo começo que cruzaria com uma sessão já marcada (não só o começo igual).
export async function getOcupados(vendedorId: string): Promise<Set<string>> {
  try {
    const s = getClient();
    const desde = new Date(Date.now() - 86400000).toISOString();
    const res = await s
      .from("agendamentos")
      .select("data_hora, duracao_min")
      .eq("vendedor_id", vendedorId)
      .neq("status", "cancelado")
      .gte("data_hora", desde);
    if (res.error || !res.data) return new Set();
    const cp = await s.from("compromissos").select("inicio, fim").eq("vendedor_id", vendedorId).eq("status", "ativo").gte("fim", desde);
    const faixas = [
      ...(res.data as { data_hora: string; duracao_min: number | null }[]).map((r) => {
        const ini = new Date(r.data_hora).getTime();
        return { ini, fim: ini + (r.duracao_min ?? 60) * 60000 };
      }),
      ...((cp.data ?? []) as { inicio: string; fim: string }[]).map((r) => ({ ini: new Date(r.inicio).getTime(), fim: new Date(r.fim).getTime() })),
    ];
    const ocupados = new Set<string>();
    for (const { ini, fim } of faixas) {
      for (let t = ini - (DURACAO_OFERTA_MIN - 1) * 60000; t < fim; t += 60000) ocupados.add(new Date(t).toISOString());
    }
    return ocupados;
  } catch {
    return new Set();
  }
}

// Sessões já marcadas (início, fim e consultório), de ontem em diante: base da regra de deslocamento entre consultórios.
export async function getCompromissos(vendedorId: string, ignorarId?: string): Promise<Compromisso[]> {
  try {
    const desde = new Date(Date.now() - 86400000).toISOString();
    let q = getClient()
      .from("agendamentos")
      .select("data_hora, duracao_min, local")
      .eq("vendedor_id", vendedorId)
      .neq("status", "cancelado")
      .gte("data_hora", desde)
      .limit(2000);
    if (ignorarId) q = q.neq("id", ignorarId);
    const res = await q;
    if (res.error || !res.data) return [];
    // compromissos sem paciente: contam no choque de horário, sem regra de deslocamento
    const cp = await getClient().from("compromissos").select("inicio, fim").eq("vendedor_id", vendedorId).eq("status", "ativo").gte("fim", desde);
    const proprios: Compromisso[] = ((cp.data ?? []) as { inicio: string; fim: string }[]).map((r) => ({ inicio: new Date(r.inicio).getTime(), fim: new Date(r.fim).getTime(), local: null }));
    const sessoes = (res.data as { data_hora: string; duracao_min: number | null; local: string | null }[]).map((r) => {
      const inicio = new Date(r.data_hora).getTime();
      return {
        inicio,
        fim: inicio + (r.duracao_min ?? 60) * 60000,
        local: ehLocal(r.local) ? (r.local as LocalId) : null,
      };
    });
    return [...sessoes, ...proprios];
  } catch {
    return [];
  }
}

/**
 * Resolve um telefone digitado para a forma EXATA gravada em ff_contatos,
 * tolerando o nono dígito (a pessoa digita com o 9; o WhatsApp muitas vezes
 * entrega sem). Devolve null se não for lead.
 *
 * É o gate da rota pública de agendamento — e a correção do falso
 * "não encontramos seu cadastro" que rejeitava lead de verdade.
 */
export async function resolverLead(telefone: string): Promise<string | null> {
  const variantes = variantesTelefone(telefone);
  if (!variantes.length) return null;
  try {
    const s = getClient();
    const res = await s.from("ff_contatos").select("telefone").in("telefone", variantes).limit(2);
    if (res.error || !res.data?.length) return null;
    // Se houver mais de uma forma gravada, prefere a que a pessoa digitou.
    const achados = (res.data as { telefone: string }[]).map((r) => r.telefone);
    return achados.find((t) => t === variantes[0]) ?? achados[0];
  } catch {
    return null;
  }
}

// Compat: mantido para quem só precisa do booleano.
export async function existeLead(telefone: string): Promise<boolean> {
  return (await resolverLead(telefone)) !== null;
}

export async function getNomeLead(telefone: string): Promise<string | null> {
  const variantes = variantesTelefone(telefone);
  if (!variantes.length) return null;
  try {
    const s = getClient();
    const res = await s.from("ff_contatos").select("nome").in("telefone", variantes).limit(1);
    if (res.error || !res.data?.length) return null;
    const n = (res.data[0] as { nome: string | null }).nome;
    return n && n.trim() ? n.trim() : null;
  } catch {
    return null;
  }
}

// Nome do paciente: o do CADASTRO (ff_contatos) vale em toda parte. O nome gravado na consulta é só o do momento da marcação.
const chave8 = (t: string | null | undefined) => String(t ?? "").replace(/\D/g, "").slice(-8);

async function nomesDosContatos(): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  try {
    const r = await getClient().from("ff_contatos").select("telefone, nome").not("nome", "is", null).limit(10000);
    for (const c of (r.data ?? []) as { telefone: string; nome: string | null }[]) {
      const n = (c.nome ?? "").trim();
      if (n && chave8(c.telefone).length === 8) m.set(chave8(c.telefone), n);
    }
  } catch {
    /* sem nomes do cadastro: ficam os da consulta */
  }
  return m;
}

/** O paciente está marcado para não receber nenhuma mensagem automática? */
export async function pacienteSemMensagens(telefone: string): Promise<boolean> {
  const v = variantesTelefone(telefone);
  if (!v.length) return false;
  const r = await getClient().from("ff_contatos").select("telefone").in("telefone", v).eq("sem_mensagens_automaticas", true).limit(1);
  return !!r.data?.length;
}

export async function nomeAtualDe(telefone: string, fallback: string | null): Promise<string | null> {
  const r = await getClient().from("ff_contatos").select("nome").in("telefone", variantesTelefone(telefone)).limit(1);
  const n = ((r.data?.[0] as { nome?: string | null } | undefined)?.nome ?? "").trim();
  return n || fallback;
}

// ── Fase 2: listagem interna, presença e lembretes ─────────────────────────

export type AgendamentoView = {
  id: string;
  telefone_lead: string;
  nome_lead: string | null;
  data_hora: string;
  status: string;
  origem: string | null;
  lembrete_enviado_em: string | null;
  vendedor_nome: string;
  vendedor_slug: string;
  local: string | null;
  origem_canal: string | null;
  bloqueio_situacao: string | null;
  bloqueio_erro: string | null;
  bloqueio_conflito: number | null;
};

export type AgendamentoLembrete = {
  id: string;
  telefone_lead: string;
  nome_lead: string | null;
  data_hora: string;
  instancia: string;
  vendedor_nome: string;
  local: string | null;
};

type VendRow = { id: string; nome: string; slug: string; instancia_whatsapp: string };
type AgRow = {
  id: string;
  telefone_lead: string;
  nome_lead: string | null;
  data_hora: string;
  status: string;
  origem: string | null;
  lembrete_enviado_em: string | null;
  vendedor_id: string;
  local?: string | null;
  origem_canal?: string | null;
  bloqueio_situacao?: string | null;
  bloqueio_erro?: string | null;
  bloqueio_conflito?: number | null;
};

/** Consultores ativos (p/ o filtro do admin). Vazio em erro — fail-safe. */
export async function listarVendedores(): Promise<{ slug: string; nome: string }[]> {
  try {
    const res = await getClient()
      .from("vendedores")
      .select("slug, nome")
      .eq("ativo", true)
      .order("nome", { ascending: true });
    if (res.error || !res.data) return [];
    return res.data as unknown as { slug: string; nome: string }[];
  } catch (e) {
    console.error("[listarVendedores]", e);
    return [];
  }
}

// Poucos vendedores → carrega num Map (evita ambiguidade de shape do join).
async function getVendedoresMap(): Promise<Map<string, VendRow>> {
  const m = new Map<string, VendRow>();
  try {
    const res = await getClient().from("vendedores").select("id, nome, slug, instancia_whatsapp");
    if (!res.error && res.data) {
      for (const v of res.data as unknown as VendRow[]) m.set(v.id, v);
    }
  } catch (e) {
    console.error("[getVendedoresMap]", e);
  }
  return m;
}

// Agendamentos de ~7 dias atrás pra frente (próximas + a marcar + recentes marcadas).
// `slug` (opcional) restringe a um vendedor — usado pelo papel 'vendedor'.
export async function listarAgendamentos(slug?: string): Promise<AgendamentoView[]> {
  try {
    const s = getClient();
    const desde = new Date(Date.now() - 7 * 86400000).toISOString();
    const [res, vmap] = await Promise.all([
      s
        .from("agendamentos")
        .select(
          "id, telefone_lead, nome_lead, data_hora, status, origem, lembrete_enviado_em, vendedor_id, local, origem_canal, bloqueio_situacao, bloqueio_erro, bloqueio_conflito",
        )
        .neq("status", "cancelado")
        .gte("data_hora", desde)
        .order("data_hora", { ascending: true }),
      getVendedoresMap(),
    ]);
    if (res.error || !res.data) return [];
    const nomes = await nomesDosContatos();
    const out = (res.data as unknown as AgRow[]).map((r) => {
      const v = vmap.get(r.vendedor_id);
      return {
        id: r.id,
        telefone_lead: r.telefone_lead,
        nome_lead: nomes.get(chave8(r.telefone_lead)) ?? r.nome_lead,
        data_hora: r.data_hora,
        status: r.status,
        origem: r.origem,
        lembrete_enviado_em: r.lembrete_enviado_em,
        vendedor_nome: v?.nome ?? "—",
        vendedor_slug: v?.slug ?? "",
        local: r.local ?? null,
        origem_canal: r.origem_canal ?? null,
        bloqueio_situacao: r.bloqueio_situacao ?? null,
        bloqueio_erro: r.bloqueio_erro ?? null,
        bloqueio_conflito: r.bloqueio_conflito ?? null,
      };
    });
    return slug ? out.filter((a) => a.vendedor_slug === slug) : out;
  } catch (e) {
    console.error("[listarAgendamentos]", e);
    return [];
  }
}

// ── Histórico de cada consulta (marcada, remarcada, cancelada, realizada, faltou) ──────────────
export type TipoHistorico = "criado" | "remarcado" | "cancelado" | "compareceu" | "faltou" | "desfeito";
export interface EntradaHistorico {
  id: string;
  tipo: TipoHistorico;
  de_data_hora: string | null;
  de_local: string | null;
  para_data_hora: string | null;
  para_local: string | null;
  paciente_avisado: boolean | null;
  origem: string | null;
  criado_em: string;
}

/** Registra um fato na vida da consulta. Nunca derruba a operação principal. */
export async function registrarHistorico(e: {
  agendamentoId: string;
  telefone?: string | null;
  tipo: TipoHistorico;
  de?: { data_hora: string; local: string | null } | null;
  para?: { data_hora: string; local: string | null } | null;
  origem?: string | null;
}): Promise<void> {
  try {
    await getClient().from("agendamento_historico").insert({
      agendamento_id: e.agendamentoId,
      telefone: e.telefone ?? null,
      tipo: e.tipo,
      de_data_hora: e.de?.data_hora ?? null,
      de_local: e.de?.local ?? null,
      para_data_hora: e.para?.data_hora ?? null,
      para_local: e.para?.local ?? null,
      origem: e.origem ?? "painel",
    });
  } catch (err) {
    console.error("[agenda] historico:", err instanceof Error ? err.message : err);
  }
}

/** Marca se o paciente foi avisado da última remarcação (depois de tentar enviar os WhatsApp). */
export async function marcarAvisoNoHistorico(agendamentoId: string, avisado: boolean, tipo: TipoHistorico = "remarcado"): Promise<void> {
  try {
    const sb = getClient();
    const r = await sb.from("agendamento_historico").select("id").eq("agendamento_id", agendamentoId).eq("tipo", tipo).order("criado_em", { ascending: false }).limit(1);
    const id = (r.data?.[0] as { id?: string } | undefined)?.id;
    if (id) await sb.from("agendamento_historico").update({ paciente_avisado: avisado }).eq("id", id);
  } catch {
    /* extra */
  }
}

export async function listarHistorico(agendamentoId: string): Promise<EntradaHistorico[]> {
  const r = await getClient().from("agendamento_historico").select("id, tipo, de_data_hora, de_local, para_data_hora, para_local, paciente_avisado, origem, criado_em").eq("agendamento_id", agendamentoId).order("criado_em", { ascending: true }).limit(100);
  return (r.data ?? []) as EntradaHistorico[];
}

async function lerConsulta(id: string): Promise<{ telefone_lead: string; data_hora: string; local: string | null; status: string } | null> {
  const r = await getClient().from("agendamentos").select("telefone_lead, data_hora, local, status").eq("id", id).limit(1);
  return (r.data?.[0] as { telefone_lead: string; data_hora: string; local: string | null; status: string } | undefined) ?? null;
}

const PRESENCAS = new Set(["compareceu", "faltou", "agendado"]); // 'agendado' = desfazer
// vendedorId (opcional) restringe o UPDATE ao dono — evita IDOR (vendedor marcar
// presença de consulta de outro). Admin não passa e mexe em qualquer uma.
export async function marcarPresenca(
  id: string,
  status: string,
  vendedorId?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!id || !PRESENCAS.has(status)) return { ok: false, error: "Dados inválidos." };
  try {
    const antes = await lerConsulta(id);
    let q = getClient().from("agendamentos").update({ status }).eq("id", id);
    if (vendedorId) q = q.eq("vendedor_id", vendedorId);
    const res = await q.select("id");
    if (res.error) return { ok: false, error: res.error.message };
    if (!res.data?.length) return { ok: false, error: "Agendamento não encontrado." };
    if (antes) {
      await registrarHistorico({
        agendamentoId: id,
        telefone: antes.telefone_lead,
        tipo: status === "compareceu" ? "compareceu" : status === "faltou" ? "faltou" : "desfeito",
        para: { data_hora: antes.data_hora, local: antes.local },
      });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao marcar." };
  }
}

// Ativos, sem lembrete, do agora pra frente. A janela (≤ 3h30) é aplicada pela
// função pura selecionarLembretes na rota (testável).
export async function getAgendamentosParaLembrete(): Promise<AgendamentoLembrete[]> {
  try {
    const s = getClient();
    const agoraISO = new Date().toISOString();
    const [res, vmap] = await Promise.all([
      s
        .from("agendamentos")
        .select("id, telefone_lead, nome_lead, data_hora, vendedor_id, local")
        .in("status", ["agendado", "confirmado"])
        .is("lembrete_enviado_em", null)
        .or("origem.is.null,origem.neq.trinks")
        .gte("data_hora", agoraISO)
        .order("data_hora", { ascending: true }),
      getVendedoresMap(),
    ]);
    if (res.error || !res.data) return [];
    const nomes = await nomesDosContatos();
    // Paciente "sem mensagens automáticas" (ex.: veio pela Arlete ou o Anderson pediu): nenhum lembrete.
    const calados = await s.from("ff_contatos").select("telefone").eq("sem_mensagens_automaticas", true).limit(5000);
    if (calados.error) return []; // na dúvida não envia; a próxima rodada tenta de novo
    const semAuto = new Set(((calados.data ?? []) as { telefone: string }[]).map((c) => chave8(c.telefone)));
    return (res.data as unknown as AgRow[])
      .filter((r) => !semAuto.has(chave8(r.telefone_lead)))
      .map((r) => {
        const v = vmap.get(r.vendedor_id);
        return {
          id: r.id,
          telefone_lead: r.telefone_lead,
          nome_lead: nomes.get(chave8(r.telefone_lead)) ?? r.nome_lead,
          data_hora: r.data_hora,
          instancia: v?.instancia_whatsapp ?? "",
          vendedor_nome: v?.nome ?? "",
          local: r.local ?? null,
        };
      })
      .filter((r) => r.instancia); // sem instância não dá p/ enviar
  } catch (e) {
    console.error("[getAgendamentosParaLembrete]", e);
    return [];
  }
}

export async function marcarLembreteEnviado(id: string): Promise<void> {
  try {
    await getClient()
      .from("agendamentos")
      .update({ lembrete_enviado_em: new Date().toISOString() })
      .eq("id", id);
  } catch (e) {
    console.error("[marcarLembreteEnviado]", e);
  }
}

// Grava a reserva. Retorna conflito=true se o slot já estava ocupado (UNIQUE).
export async function criarAgendamento(a: {
  vendedorId: string;
  telefone: string;
  nome: string | null;
  dataHora: string;
  origem: string;
  local?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; conflito?: boolean; error: string }> {
  try {
    const s = getClient();
    const res = await s
      .from("agendamentos")
      .insert({
        vendedor_id: a.vendedorId,
        telefone_lead: a.telefone,
        nome_lead: a.nome,
        data_hora: a.dataHora,
        status: "agendado",
        origem: a.origem,
        local: a.local ?? null,
      })
      .select("id");
    if (res.error) {
      const conflito = /duplicate key|unique/i.test(res.error.message);
      return { ok: false, conflito, error: res.error.message };
    }
    const novoId = (res.data?.[0] as { id: string })?.id ?? "";
    if (novoId) await registrarHistorico({ agendamentoId: novoId, telefone: a.telefone, tipo: "criado", para: { data_hora: a.dataHora, local: a.local ?? null }, origem: a.origem });
    sinalizarAgenda();
    return { ok: true, id: novoId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao gravar." };
  }
}

export type AgendamentoSync = {
  id: string;
  telefone: string;
  nome: string | null;
  data_hora: string;
  duracao_min: number;
  local: string | null;
  status: string;
  origem: string | null;
};

/** Agendamentos para o Google Agenda: de 8 dias atrás a 120 dias à frente, INCLUSIVE
 *  os cancelados (o script do Google usa isso para apagar o evento). */
export async function listarParaSync(): Promise<AgendamentoSync[]> {
  try {
    const desde = new Date(Date.now() - 8 * 86400000).toISOString();
    const ate = new Date(Date.now() + 120 * 86400000).toISOString();
    const res = await getClient()
      .from("agendamentos")
      .select("id, telefone_lead, nome_lead, data_hora, duracao_min, local, status, origem")
      .gte("data_hora", desde)
      .lte("data_hora", ate)
      .order("data_hora", { ascending: true })
      .limit(1000);
    if (res.error || !res.data) return [];
    const nomes = await nomesDosContatos();
    return (res.data as unknown as {
      id: string;
      telefone_lead: string;
      nome_lead: string | null;
      data_hora: string;
      duracao_min: number | null;
      local: string | null;
      status: string;
      origem: string | null;
    }[]).map((r) => ({
      id: r.id,
      telefone: r.telefone_lead,
      nome: nomes.get(chave8(r.telefone_lead)) ?? r.nome_lead,
      data_hora: r.data_hora,
      duracao_min: r.duracao_min ?? 60,
      local: r.local,
      status: r.status,
      origem: r.origem,
    }));
  } catch (e) {
    console.error("[listarParaSync]", e);
    return [];
  }
}

/** REMARCAR: muda dia/horário/consultório. O Google Agenda acompanha na próxima sincronização (o id do evento é o mesmo). */
export async function remarcarAgendamento(
  id: string,
  dataHoraIso: string,
  local: LocalId,
  vendedorId?: string,
): Promise<{ ok: true } | { ok: false; conflito?: boolean; error: string }> {
  try {
    const antes = await lerConsulta(id);
    let q = getClient()
      .from("agendamentos")
      .update({ data_hora: dataHoraIso, local, lembrete_enviado_em: null, status: "agendado" })
      .eq("id", id);
    if (vendedorId) q = q.eq("vendedor_id", vendedorId);
    const res = await q.select("id");
    if (res.error) {
      const conflito = /duplicate key|unique/i.test(res.error.message);
      return { ok: false, conflito, error: res.error.message };
    }
    if (!res.data?.length) return { ok: false, error: "Agendamento não encontrado." };
    if (antes) {
      await registrarHistorico({
        agendamentoId: id,
        telefone: antes.telefone_lead,
        tipo: "remarcado",
        de: { data_hora: antes.data_hora, local: antes.local },
        para: { data_hora: dataHoraIso, local },
      });
    }
    sinalizarAgenda();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao remarcar." };
  }
}

/** CANCELAR: o evento some do Google Agenda na próxima sincronização e a conversão ainda pendente é descartada. */
export async function cancelarAgendamento(id: string, vendedorId?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const sb = getClient();
    const antes = await lerConsulta(id);
    let q = sb.from("agendamentos").update({ status: "cancelado" }).eq("id", id);
    if (vendedorId) q = q.eq("vendedor_id", vendedorId);
    const res = await q.select("id");
    if (res.error) return { ok: false, error: res.error.message };
    if (!res.data?.length) return { ok: false, error: "Agendamento não encontrado." };
    await sb.from("conversoes").update({ status: "ignorado", resposta: "agendamento cancelado" }).eq("agendamento_id", id).eq("status", "pendente");
    if (antes) await registrarHistorico({ agendamentoId: id, telefone: antes.telefone_lead, tipo: "cancelado", de: { data_hora: antes.data_hora, local: antes.local } });
    sinalizarAgenda();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao cancelar." };
  }
}
