// PONTE TRINKS (Estética Arlete) → painel da fisio. O Painel Estética 360 repassa só os horários do Anderson.
// O horário do Trinks é um FATO: entra sempre (mesmo em choque, com aviso), nunca gera mensagem automática ao paciente e
// só é remarcado/desmarcado no próprio Trinks. Server-only.
import { timingSafeEqual } from "node:crypto";
import { getClient } from "./db";
import { listarVendedores, getVendedorBySlug, registrarHistorico, resolverLead } from "./agenda";
import { variantesTelefone } from "./telefone";
import { numeroNoWhatsApp, enviarTextoInstancia } from "./evolution";
import { destinatariosAlerta } from "./config";
import { ehNumeroInterno } from "./numeros-internos";
import { enviarAviso } from "./push";
import { formatarBR } from "./slots";
import { sinalizarAgenda } from "./bloqueio-sinal";

export const LOCAL_ARLETE = "capoeiras"; // a Estética Arlete é o consultório de Capoeiras
const DIA = 86400000;

export function segredoTrinks(): string | null {
  const s = (process.env.TRINKS_PONTE_SEGREDO ?? "").trim();
  return s.length >= 24 ? s : null;
}

/** Confere o cabeçalho Authorization em tempo constante. Sem a variável configurada, recusa tudo. */
export function autorizadoTrinks(req: Request): boolean {
  const esperado = segredoTrinks();
  if (!esperado) return false;
  const h = req.headers.get("authorization") ?? "";
  const dado = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  const a = new TextEncoder().encode(dado);
  const b = new TextEncoder().encode(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface Resposta {
  status: number;
  corpo: Record<string, unknown>;
}

interface Linha {
  id: string;
  telefone_lead: string;
  nome_lead: string | null;
  data_hora: string;
  duracao_min: number;
  status: string;
  origem: string | null;
  valor: number | null;
  trinks_agendamento_id: number | null;
}
const CAMPOS = "id, telefone_lead, nome_lead, data_hora, duracao_min, status, origem, valor, trinks_agendamento_id";

const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function statusDoPainel(statusTrinks: string): "agendado" | "confirmado" | "compareceu" | "faltou" | "cancelado" {
  const s = statusTrinks.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (s.includes("cancel")) return "cancelado";
  if (s.includes("faltou") || s.includes("nao compareceu")) return "faltou";
  if (s.includes("finaliz")) return "compareceu";
  if (s.startsWith("confirm")) return "confirmado";
  return "agendado";
}

/** Celular do Trinks em formato internacional (55 + DDD + número); null se não der para usar. */
function celularInternacional(v: unknown): string | null {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 && d.length <= 15 ? d : null;
}

/** Acha o paciente pelo celular (com ou sem o 9) ou cria o cadastro, sem funil e sem mensagens automáticas. Nunca troca um nome já gravado. */
async function ligarPaciente(celular: unknown, nome: string | null, instancia: string): Promise<string> {
  const d = celularInternacional(celular);
  if (!d || ehNumeroInterno(d)) return "";
  const sb = getClient();
  let tel = await resolverLead(d);
  if (!tel) {
    const jid = await numeroNoWhatsApp(d, instancia).catch(() => null);
    if (jid) tel = await resolverLead(jid);
    if (!tel) {
      const novo = jid ?? d;
      const ins = await sb.from("ff_contatos").insert({
        telefone: novo,
        nome,
        perfil: "cliente_ativo",
        funnel_stage: "agendado",
        funnel_rank: 4,
        lead_ativo: false,
        sem_mensagens_automaticas: true,
        ultima_instancia: instancia || null,
        observacoes: "Paciente atendido na Estética Arlete (agenda do Trinks). O contato é feito pela recepção da Arlete: o sistema não envia mensagens automáticas.",
      });
      if (ins.error && !/duplicate key|unique/i.test(ins.error.message)) {
        console.error("[trinks] cadastro do paciente:", ins.error.message);
        return novo;
      }
      return novo;
    }
  }
  if (nome) await sb.from("ff_contatos").update({ nome }).in("telefone", variantesTelefone(tel)).is("nome", null);
  return tel;
}

/** Outros horários (não cancelados) que se sobrepõem a este. */
async function choques(vendedorId: string, id: string, inicio: number, durMin: number): Promise<{ nome: string; data_hora: string }[]> {
  const r = await getClient()
    .from("agendamentos")
    .select("id, nome_lead, data_hora, duracao_min")
    .eq("vendedor_id", vendedorId)
    .neq("status", "cancelado")
    .neq("id", id)
    .gte("data_hora", new Date(inicio - DIA).toISOString())
    .lt("data_hora", new Date(inicio + durMin * 60000).toISOString());
  const consultas = ((r.data ?? []) as { nome_lead: string | null; data_hora: string; duracao_min: number | null }[])
    .filter((o) => new Date(o.data_hora).getTime() + (o.duracao_min ?? 60) * 60000 > inicio)
    .map((o) => ({ nome: o.nome_lead ?? "Paciente", data_hora: o.data_hora }));
  const c = await getClient()
    .from("compromissos")
    .select("titulo, inicio, fim")
    .eq("vendedor_id", vendedorId)
    .eq("status", "ativo")
    .gte("inicio", new Date(inicio - DIA).toISOString())
    .lt("inicio", new Date(inicio + durMin * 60000).toISOString());
  const proprios = ((c.data ?? []) as { titulo: string; inicio: string; fim: string }[])
    .filter((o) => new Date(o.fim).getTime() > inicio)
    .map((o) => ({ nome: o.titulo, data_hora: o.inicio }));
  return [...consultas, ...proprios];
}

/** Push no celular + WhatsApp ao Anderson. Roda em segundo plano para a resposta ao Trinks ser rápida. */
export function avisarAnderson(titulo: string, corpo: string, tag: string): void {
  void (async () => {
    await enviarAviso({ titulo, corpo: corpo.replace(/\n/g, " · "), url: "/agenda", tag }).catch((e) => console.error("[trinks] push:", e));
    const instancia = (process.env.EVOLUTION_INSTANCE ?? "").trim();
    if (!instancia) return;
    for (const d of destinatariosAlerta()) {
      if (d.whatsapp) await enviarTextoInstancia(instancia, d.whatsapp, `${titulo}\n${corpo}`).catch(() => undefined);
    }
  })().catch((e) => console.error("[trinks] aviso:", e));
}

async function registrarEvento(id: number, acao: string, enviadoEm: string | null): Promise<void> {
  await getClient()
    .from("trinks_eventos")
    .upsert({ trinks_agendamento_id: id, acao, enviado_em: enviadoEm, atualizado_em: new Date().toISOString() }, { onConflict: "trinks_agendamento_id" });
}

async function vendedorPadrao() {
  const slug = (await listarVendedores())[0]?.slug;
  return slug ? getVendedorBySlug(slug) : null;
}

export async function processarAvisoTrinks(b: Record<string, unknown>): Promise<Resposta> {
  const erro = (m: string, status = 400): Resposta => ({ status, corpo: { ok: false, erro: m } });
  if (b.origem !== "trinks-arlete") return erro("Origem desconhecida.");
  const acao = String(b.acao ?? "");
  if (acao === "conferencia") {
    // A conferência diária entra na etapa 3: recebida e ainda não aplicada (a resposta diz isso com clareza).
    return { status: 200, corpo: { ok: true, conferencia_aplicada: false, recebidos: Array.isArray(b.itens) ? b.itens.length : 0 } };
  }
  if (!["criado", "alterado", "cancelado"].includes(acao)) return erro("Ação desconhecida.");
  const trinksId = Number(b.trinks_agendamento_id);
  if (!Number.isSafeInteger(trinksId) || trinksId <= 0) return erro("trinks_agendamento_id inválido.");
  const enviadoMs = Date.parse(String(b.enviado_em ?? ""));
  const enviadoEm = Number.isFinite(enviadoMs) ? new Date(enviadoMs).toISOString() : null;

  const sb = getClient();
  const ev = await sb.from("trinks_eventos").select("acao, enviado_em").eq("trinks_agendamento_id", trinksId).limit(1);
  if (ev.error) return erro("Banco indisponível. Tente de novo.", 503);
  const anterior = ev.data?.[0] as { acao: string; enviado_em: string | null } | undefined;
  if (anterior?.enviado_em && enviadoEm) {
    const antes = Date.parse(anterior.enviado_em);
    if (enviadoMs < antes) return { status: 200, corpo: { ok: true, ignorado: "aviso mais antigo que o já processado" } };
    if (enviadoMs === antes && anterior.acao === acao) return { status: 200, corpo: { ok: true, ignorado: "aviso repetido" } };
  }

  // Nunca tratar como consulta o bloqueio que nós mesmos pedimos (senão vira laço).
  const paciente = (b.paciente ?? {}) as { nome?: unknown; celular?: unknown };
  const nome = texto(paciente.nome, 120) || null;
  if (nome && /^bloqueio\b/i.test(nome)) return { status: 200, corpo: { ok: true, ignorado: "bloqueio da fisioterapia" } };
  const nosso = await sb.from("agendamentos").select("id").eq("bloqueio_trinks_id", trinksId).limit(1);
  const nossoCp = await sb.from("compromissos").select("id").eq("bloqueio_trinks_id", trinksId).limit(1);
  if (nosso.data?.length || nossoCp.data?.length) return { status: 200, corpo: { ok: true, ignorado: "bloqueio da fisioterapia" } };

  const q = await sb.from("agendamentos").select(CAMPOS).eq("trinks_agendamento_id", trinksId).limit(1);
  if (q.error) return erro("Banco indisponível. Tente de novo.", 503);
  const atual = q.data?.[0] as Linha | undefined;

  const statusTrinks = texto(b.status, 60);
  const statusNovo = acao === "cancelado" ? "cancelado" : statusDoPainel(statusTrinks);
  const nomeAviso = atual?.nome_lead ?? nome ?? "Paciente";

  // ── cancelamento (pode chegar só com o id) ──
  if (statusNovo === "cancelado") {
    if (atual && atual.status !== "cancelado" && atual.status !== "compareceu" && atual.status !== "faltou") {
      const u = await sb.from("agendamentos").update({ status: "cancelado", trinks_status: statusTrinks || "Cancelado", trinks_enviado_em: enviadoEm }).eq("id", atual.id);
      if (u.error) return erro("Não consegui gravar.", 503);
      await sb.from("conversoes").update({ status: "ignorado", resposta: "agendamento cancelado" }).eq("agendamento_id", atual.id).eq("status", "pendente");
      await registrarHistorico({ agendamentoId: atual.id, telefone: atual.telefone_lead, tipo: "cancelado", de: { data_hora: atual.data_hora, local: LOCAL_ARLETE }, origem: "trinks" });
      if (Date.parse(atual.data_hora) > Date.now() - DIA) avisarAnderson("❌ Trinks / Arlete: horário desmarcado", `${formatarBR(atual.data_hora)}\n${nomeAviso}`, `trinks-${trinksId}`);
    }
    await registrarEvento(trinksId, "cancelado", enviadoEm);
    return { status: 200, corpo: { ok: true, id: atual?.id ?? null, situacao: atual ? "cancelado" : "nada a cancelar" } };
  }

  // ── criação ou alteração ──
  const inicioMs = Date.parse(String(b.inicio ?? ""));
  if (!Number.isFinite(inicioMs)) return erro("Informe o início (data e hora com fuso).");
  const fimMs = Date.parse(String(b.fim ?? ""));
  const durBruta = Number(b.duracao_min) || (Number.isFinite(fimMs) ? Math.round((fimMs - inicioMs) / 60000) : 60);
  const dur = Math.min(600, Math.max(5, Math.round(durBruta) || 60));
  const iso = new Date(inicioMs).toISOString();
  const valorNum = b.valor === null || b.valor === undefined || b.valor === "" ? NaN : Number(b.valor);
  const valor = Number.isFinite(valorNum) && valorNum >= 0 && valorNum < 1000000 ? valorNum : null;

  const vend = await vendedorPadrao();
  if (!vend) return erro("Nenhum consultor ativo no painel.", 503);

  const dadosTrinks = {
    trinks_agendamento_id: trinksId,
    trinks_servico: texto(b.servico, 160) || null,
    trinks_status: statusTrinks || null,
    trinks_enviado_em: enviadoEm,
    ...(valor !== null ? { valor } : {}),
  };

  let alvo = atual;
  let vinculado = false;
  if (!alvo) {
    // O Anderson já tinha marcado o mesmo paciente no mesmo horário? Liga os dois em vez de duplicar.
    const cel = celularInternacional(paciente.celular);
    if (cel) {
      const m = await sb.from("agendamentos").select(CAMPOS).in("telefone_lead", variantesTelefone(cel)).eq("data_hora", iso).neq("status", "cancelado").is("trinks_agendamento_id", null).limit(1);
      alvo = m.data?.[0] as Linha | undefined;
      vinculado = !!alvo;
    }
  }

  let id: string;
  let novidade: "novo" | "remarcado" | null = null;
  let deQuando: string | null = null;

  if (alvo) {
    id = alvo.id;
    const mudouHora = Date.parse(alvo.data_hora) !== inicioMs;
    // Presença já marcada não é desfeita por um "agendado" atrasado; só se o horário mudou para o futuro.
    const presenca = alvo.status === "compareceu" || alvo.status === "faltou";
    const status = presenca && (statusNovo === "agendado" || statusNovo === "confirmado") && !(mudouHora && inicioMs > Date.now()) ? alvo.status : statusNovo;
    const u = await sb
      .from("agendamentos")
      .update({
        ...dadosTrinks,
        data_hora: iso,
        duracao_min: dur,
        status,
        ...(mudouHora ? { lembrete_enviado_em: null, local: LOCAL_ARLETE } : {}),
      })
      .eq("id", id);
    if (u.error) return erro(/duplicate key|unique/i.test(u.error.message) ? "Choque com um horário marcado no painel." : "Não consegui gravar.", 503);
    if (mudouHora) {
      novidade = "remarcado";
      deQuando = alvo.data_hora;
      await registrarHistorico({ agendamentoId: id, telefone: alvo.telefone_lead, tipo: "remarcado", de: { data_hora: alvo.data_hora, local: LOCAL_ARLETE }, para: { data_hora: iso, local: LOCAL_ARLETE }, origem: "trinks" });
    } else if (alvo.status === "cancelado" && status !== "cancelado") {
      novidade = "novo";
      await registrarHistorico({ agendamentoId: id, telefone: alvo.telefone_lead, tipo: "desfeito", para: { data_hora: iso, local: LOCAL_ARLETE }, origem: "trinks" });
    } else if (status !== alvo.status && (status === "compareceu" || status === "faltou")) {
      await registrarHistorico({ agendamentoId: id, telefone: alvo.telefone_lead, tipo: status, para: { data_hora: iso, local: LOCAL_ARLETE }, origem: "trinks" });
    }
  } else {
    const telefone = await ligarPaciente(paciente.celular, nome, vend.instancia_whatsapp);
    const ins = await sb
      .from("agendamentos")
      .insert({ ...dadosTrinks, vendedor_id: vend.id, telefone_lead: telefone, nome_lead: nome, data_hora: iso, duracao_min: dur, local: LOCAL_ARLETE, status: statusNovo, origem: "trinks", enviar_recibo: false })
      .select("id");
    if (ins.error) {
      // Dois avisos do mesmo horário ao mesmo tempo: o outro ganhou. Pedir a repetição resolve sem duplicar.
      console.error("[trinks] inserir:", ins.error.message);
      return erro("Não consegui gravar agora. Tente de novo.", 503);
    }
    id = String((ins.data?.[0] as { id: string }).id);
    novidade = "novo";
    await registrarHistorico({ agendamentoId: id, telefone, tipo: "criado", para: { data_hora: iso, local: LOCAL_ARLETE }, origem: "trinks" });
  }

  await registrarEvento(trinksId, acao, enviadoEm);
  if (vinculado) sinalizarAgenda(); // a recepção lançou o mesmo horário: o nosso bloqueio sobra

  const conflitos = await choques(vend.id, id, inicioMs, dur).catch(() => []);
  if (novidade && !vinculado && inicioMs > Date.now() - DIA) {
    const linhas = [formatarBR(iso) + ` (${dur} min)`, nomeAviso];
    if (novidade === "remarcado" && deQuando) linhas.unshift(`De: ${formatarBR(deQuando)}`);
    if (conflitos.length) linhas.push(`⚠ CHOQUE com: ${conflitos.map((c) => `${c.nome} (${formatarBR(c.data_hora)})`).join("; ")}`);
    const titulo = conflitos.length ? "⚠ CHOQUE DE HORÁRIO · Trinks / Arlete" : novidade === "novo" ? "📅 Trinks / Arlete: novo horário" : "🔁 Trinks / Arlete: horário remarcado";
    avisarAnderson(titulo, linhas.join("\n"), `trinks-${trinksId}`);
  }

  return { status: 200, corpo: { ok: true, id, situacao: vinculado ? "ligado a um horário que já existia" : atual ? "atualizado" : "criado", conflito: conflitos.length } };
}
