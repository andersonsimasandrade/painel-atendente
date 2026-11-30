// PAINEL DA FISIO → TRINKS: pede ao Painel Estética 360 que bloqueie, na agenda do Trinks, os horários ocupados aqui.
// Quem muda a agenda (painel, robô, site) aciona o pedido na hora (lib/bloqueio-sinal.ts). Uma varredura a cada 5 minutos
// é a rede de segurança (correções direto no banco e novas tentativas). Compara com o último estado aceito, sem travar tela. Vai só horário: sem nome de paciente nem motivo. Liga com TRINKS_BLOQUEIO=ligado.
// Server-only.
import { getClient } from "./db";
import { formatarBR } from "./slots";
import { assinaturaAtiva, decidirBloqueio, esperaMinutos, type Pedido } from "./bloqueio-regra";
import { avisarAnderson, segredoTrinks } from "./trinks-ponte";
import { avisouRecentemente, marcarAviso } from "./ratelimit";

const POR_VOLTA = 5; // poucos por vez: o Trinks tem limite de chamadas
const VARREDURA_MS = 5 * 60 * 1000;
const APOS_MUDANCA_MS = 2000; // junta as gravações de uma mesma ação num pedido só
const PROXIMO_LOTE_MS = 20 * 1000;

const g = globalThis as unknown as {
  __bloqueioRelogio?: boolean;
  __bloqueioAcordar?: () => void;
  __bloqueioTimer?: ReturnType<typeof setTimeout>;
  __bloqueioQuando?: number;
  __bloqueioRodando?: boolean;
};

/** Marca a próxima conferência; se já houver uma mais cedo marcada, mantém a mais cedo. */
function agendar(ms: number): void {
  if (!g.__bloqueioRelogio) return;
  const quando = Date.now() + ms;
  if (g.__bloqueioTimer && (g.__bloqueioQuando ?? 0) <= quando) return;
  if (g.__bloqueioTimer) clearTimeout(g.__bloqueioTimer);
  g.__bloqueioQuando = quando;
  g.__bloqueioTimer = setTimeout(() => {
    g.__bloqueioTimer = undefined;
    void volta();
  }, ms);
}

async function volta(): Promise<void> {
  if (g.__bloqueioRodando) return agendar(5000); // há um pedido em andamento: confere de novo logo depois
  g.__bloqueioRodando = true;
  try {
    const n = await rodarBloqueios();
    if (n) console.log("[trinks-bloqueio]", n, "pedido(s)");
    if (n >= POR_VOLTA) agendar(PROXIMO_LOTE_MS); // ainda pode haver fila
  } catch (e) {
    console.error("[trinks-bloqueio]", e instanceof Error ? e.message : e);
  } finally {
    g.__bloqueioRodando = false;
  }
}
const DIA = 86400000;

export function bloqueioLigado(): boolean {
  return (process.env.TRINKS_BLOQUEIO ?? "").trim().toLowerCase() === "ligado" && !!segredoTrinks();
}

function urlBloqueio(): string {
  const base = (process.env.PAINEL360_URL ?? "").trim() || "https://painel-estetica-360.vercel.app";
  return `${base.replace(/\/+$/, "")}/api/integracao/fisio/bloqueio`;
}

/** Horário no fuso de São Paulo, com o deslocamento explícito, como o outro lado espera. */
function comFuso(iso: string): string {
  return `${new Date(new Date(iso).getTime() - 3 * 3600000).toISOString().slice(0, 19)}-03:00`;
}

type Tabela = "agendamentos" | "compromissos";
interface Item {
  tabela: Tabela;
  id: string;
  ref: string;
  inicio: string;
  fim: string;
  tentativas: number;
  alvoAnterior: string | null;
  pedido: Pedido;
}

interface LinhaBloqueio {
  id: string;
  status: string;
  bloqueio_assinatura: string | null;
  bloqueio_alvo: string | null;
  bloqueio_tentativas: number | null;
  bloqueio_proximo_em: string | null;
}
interface LinhaAg extends LinhaBloqueio {
  data_hora: string;
  duracao_min: number | null;
  origem: string | null;
  trinks_agendamento_id: number | null;
  local: string | null;
}
interface LinhaCp extends LinhaBloqueio {
  inicio: string;
  fim: string;
}

const CAMPOS_BLOQUEIO = "id, status, bloqueio_assinatura, bloqueio_alvo, bloqueio_tentativas, bloqueio_proximo_em";
const fimDe = (a: { data_hora: string; duracao_min: number | null }) => new Date(new Date(a.data_hora).getTime() + (a.duracao_min ?? 60) * 60000).toISOString();

async function consultasRecentes(): Promise<LinhaAg[]> {
  const r = await getClient()
    .from("agendamentos")
    .select(`${CAMPOS_BLOQUEIO}, data_hora, duracao_min, origem, trinks_agendamento_id, local`)
    .gte("data_hora", new Date(Date.now() - 2 * DIA).toISOString())
    .order("data_hora", { ascending: true })
    .limit(1000);
  if (r.error) throw new Error(r.error.message);
  return (r.data ?? []) as unknown as LinhaAg[];
}

/**
 * Na primeira vez que o bloqueio é ligado: as consultas futuras da Arlete (Capoeiras) que já existiam NÃO são enviadas
 * (a recepção já as tem no Trinks). Se uma delas mudar de horário depois, passa a ser enviada.
 */
async function prepararPrimeiraVez(): Promise<void> {
  const sb = getClient();
  const c = await sb.from("trinks_config").select("valor").eq("chave", "bloqueio_ativado_em").limit(1);
  if (c.error) throw new Error(c.error.message);
  if (c.data?.length) return;
  for (const a of await consultasRecentes()) {
    if (a.local !== "capoeiras" || a.origem === "trinks" || a.status === "cancelado" || a.bloqueio_assinatura) continue;
    const u = await sb.from("agendamentos").update({ bloqueio_assinatura: `pre|${assinaturaAtiva(a.data_hora, fimDe(a))}` }).eq("id", a.id);
    if (u.error) throw new Error(u.error.message); // sem marcar todas, não liga
  }
  await sb.from("trinks_config").upsert({ chave: "bloqueio_ativado_em", valor: new Date().toISOString() }, { onConflict: "chave" });
}

async function pendentes(): Promise<Item[]> {
  const sb = getClient();
  const itens: Item[] = [];
  const comum = (l: LinhaBloqueio) => ({ assinatura: l.bloqueio_assinatura, alvo: l.bloqueio_alvo, tentativas: l.bloqueio_tentativas ?? 0, proximoEm: l.bloqueio_proximo_em });

  const cp = await sb.from("compromissos").select(`${CAMPOS_BLOQUEIO}, inicio, fim`).gte("fim", new Date(Date.now() - 2 * DIA).toISOString()).order("inicio", { ascending: true }).limit(500);
  if (cp.error) throw new Error(cp.error.message);
  for (const l of (cp.data ?? []) as unknown as LinhaCp[]) {
    const pedido = decidirBloqueio({ ...comum(l), inicio: l.inicio, fim: l.fim, ativo: l.status === "ativo", veioDoTrinks: false, ligadoAoTrinks: false });
    if (pedido) itens.push({ tabela: "compromissos", id: l.id, ref: `cp:${l.id}`, inicio: l.inicio, fim: l.fim, tentativas: l.bloqueio_tentativas ?? 0, alvoAnterior: l.bloqueio_alvo, pedido });
  }
  for (const a of await consultasRecentes()) {
    const fim = fimDe(a);
    const pedido = decidirBloqueio({ ...comum(a), inicio: a.data_hora, fim, ativo: a.status !== "cancelado", veioDoTrinks: a.origem === "trinks", ligadoAoTrinks: a.trinks_agendamento_id != null });
    if (pedido) itens.push({ tabela: "agendamentos", id: a.id, ref: `ag:${a.id}`, inicio: a.data_hora, fim, tentativas: a.bloqueio_tentativas ?? 0, alvoAnterior: a.bloqueio_alvo, pedido });
  }
  // desmarcações primeiro (liberam a agenda da Arlete); depois o que acontece antes
  return itens.sort((x, y) => Number(y.pedido.acao === "cancelar") - Number(x.pedido.acao === "cancelar") || Date.parse(x.inicio) - Date.parse(y.inicio));
}

/** Devolve false quando o outro lado está fora do ar (não adianta tentar os demais nesta volta). */
async function enviar(i: Item): Promise<boolean> {
  const sb = getClient();
  let ok = false;
  let tentarDeNovo = true;
  let erro = "";
  let trinksId: number | null = null;
  let conflito = 0;
  try {
    const r = await fetch(urlBloqueio(), {
      method: "POST",
      headers: { Authorization: `Bearer ${segredoTrinks()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ acao: i.pedido.acao, ref_fisio: i.ref, inicio: comFuso(i.inicio), fim: comFuso(i.fim) }),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(25000),
    });
    const d = (await r.json().catch(() => null)) as { ok?: boolean; trinks_agendamento_id?: number; conflito?: number; erro?: string; tentar_de_novo?: boolean } | null;
    ok = r.ok && d?.ok === true;
    if (ok) {
      trinksId = Number.isSafeInteger(Number(d?.trinks_agendamento_id)) && Number(d?.trinks_agendamento_id) > 0 ? Number(d?.trinks_agendamento_id) : null;
      conflito = Math.max(0, Number(d?.conflito) || 0);
    } else {
      erro = d?.erro ?? `O outro painel respondeu ${r.status}.`;
      tentarDeNovo = d?.tentar_de_novo !== false;
    }
  } catch (e) {
    erro = e instanceof Error ? e.message : "Sem resposta do outro painel.";
  }

  if (ok) {
    await sb
      .from(i.tabela)
      .update({
        bloqueio_assinatura: i.pedido.alvo,
        bloqueio_alvo: i.pedido.alvo,
        bloqueio_situacao: i.pedido.acao === "cancelar" ? "liberado" : "feito",
        bloqueio_tentativas: 0,
        bloqueio_erro: null,
        bloqueio_proximo_em: null,
        bloqueio_conflito: conflito,
        // o id do bloqueio fica guardado mesmo depois de cancelar: se o Trinks avisar sobre ele, o painel reconhece e ignora
        ...(trinksId ? { bloqueio_trinks_id: trinksId } : {}),
      })
      .eq("id", i.id);
    if (conflito > 0 && i.pedido.acao !== "cancelar") {
      avisarAnderson("⚠ Choque no Trinks / Arlete", `${formatarBR(i.inicio)}\nO horário foi bloqueado, mas já existe(m) ${conflito} atendimento(s) marcado(s) lá. Confira no Trinks.`, `bloqueio-${i.id}`);
    }
    return true;
  }

  // a contagem recomeça quando o que se quer mudou (outro horário ou desmarcação)
  const tentativas = (i.alvoAnterior === i.pedido.alvo ? i.tentativas : 0) + 1;
  const espera = tentarDeNovo ? esperaMinutos(tentativas) * 60000 : 3650 * DIA; // erro definitivo: só tenta se o horário mudar
  await sb
    .from(i.tabela)
    .update({ bloqueio_situacao: "erro", bloqueio_erro: erro.slice(0, 200), bloqueio_tentativas: tentativas, bloqueio_alvo: i.pedido.alvo, bloqueio_proximo_em: new Date(Date.now() + espera).toISOString() })
    .eq("id", i.id);
  console.error("[trinks-bloqueio]", i.ref, i.pedido.acao, erro);
  if (tentarDeNovo && espera < VARREDURA_MS) agendar(espera + 1000); // tentativa curta não espera a varredura
  // Recusa definitiva: avisa sempre. Outro lado fora do ar: um aviso por hora, não um para cada horário.
  const repetida = tentarDeNovo && tentativas >= 5;
  if (!tentarDeNovo || (repetida && !(await avisouRecentemente("trinks-bloqueio-falha", 3600)))) {
    if (repetida) await marcarAviso("trinks-bloqueio-falha");
    avisarAnderson("⚠ Não consegui atualizar o Trinks", `${formatarBR(i.inicio)} (${i.pedido.acao})\n${erro.slice(0, 150)}\nConfira esse horário no Trinks.`, `bloqueio-${i.id}`);
  }
  return !tentarDeNovo;
}

export async function rodarBloqueios(): Promise<number> {
  if (!bloqueioLigado()) return 0;
  await prepararPrimeiraVez();
  const lista = (await pendentes()).slice(0, POR_VOLTA);
  for (let n = 0; n < lista.length; n++) {
    if (!(await enviar(lista[n]))) return n + 1;
    if (n < lista.length - 1) await new Promise((r) => setTimeout(r, 1200));
  }
  return lista.length;
}

export function iniciarRelogioBloqueio() {
  if (g.__bloqueioRelogio) return;
  g.__bloqueioRelogio = true;
  g.__bloqueioAcordar = () => agendar(APOS_MUDANCA_MS);
  setInterval(() => void volta(), VARREDURA_MS);
  agendar(20 * 1000); // primeira conferência logo depois de o painel subir
}
