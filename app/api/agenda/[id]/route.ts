import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { getClient } from "@/lib/db";
import { enviarTextoInstancia } from "@/lib/evolution";
import { partesConfirmacao } from "@/lib/confirmacao";
import { conversaEmAndamento, enviarPartes, registrarNaConversa } from "@/lib/confirmacao-envio";
import { cancelarCobranca, moverVencimento } from "@/lib/asaas";
import { formatarBR } from "@/lib/slots";
import { CONSULTORIOS } from "@/lib/site";
import { cancelarAgendamento, getCompromissos, getVendedorBySlug, marcarAvisoNoHistorico, nomeAtualDe, pacienteSemMensagens, remarcarAgendamento } from "@/lib/agenda";
import { avisoChoque, avisoDeslocamento, conflitoDeslocamento, sobreposicao } from "@/lib/deslocamento";
import { ehLocal } from "@/lib/locais";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** " (Centro)", " (atendimento domiciliar)" ou nada, para os avisos ao paciente. */
function rotuloDoLocal(l: string | null): string {
  if (!ehLocal(l)) return "";
  return l === "domiciliar" ? " (atendimento domiciliar)" : ` (${CONSULTORIOS[l].bairro})`;
}

// PATCH /api/agenda/[id]
//   { data: "AAAA-MM-DD", hora: "HH:MM", local: "capoeiras"|"centro" } → REMARCAR (muda também no Google Agenda)
//   { cancelar: true }                                                 → CANCELAR (some do Google Agenda)
// Consultor (papel vendedor) só mexe na própria agenda. Horário que já passou nunca gera aviso ao paciente.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const sess = await getSessao();
  if (!sess) return NextResponse.json({ ok: false, error: "Não autorizado." }, { status: 401 });

  let vendedorId: string | undefined;
  if (sess.papel === "vendedor") {
    const v = sess.vslug ? await getVendedorBySlug(sess.vslug) : null;
    if (!v) return NextResponse.json({ ok: false, error: "Acesso restrito." }, { status: 403 });
    vendedorId = v.id;
  }

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "Corpo inválido." }, { status: 400 });
  }
  const id = String(params.id ?? "").trim();

  // Horário que veio do Trinks (Estética Arlete) só se remarca ou desmarca lá: o painel não altera o Trinks.
  const deOnde = await getClient().from("agendamentos").select("origem, trinks_agendamento_id, telefone_lead").eq("id", id).limit(1);
  const de = deOnde.data?.[0] as { origem?: string | null; trinks_agendamento_id?: number | null; telefone_lead?: string } | undefined;
  if (de?.origem === "trinks" || de?.trinks_agendamento_id) {
    return NextResponse.json({ ok: false, error: "Esse horário veio do Trinks / Arlete. Remarque ou desmarque no Trinks: o painel se atualiza sozinho." }, { status: 409 });
  }

  // Paciente sem mensagens automáticas: remarcar ou desmarcar não envia nada.
  const calado = de?.telefone_lead ? await pacienteSemMensagens(de.telefone_lead) : false;
  const notaCalado = calado ? "Paciente sem mensagens automáticas: nada foi enviado a ele." : "";
  if (calado) b.avisar = false;

  if (b.cancelar === true) {
    const antes = await getClient().from("agendamentos").select("telefone_lead, nome_lead, data_hora, local, status, vendedor_id").eq("id", id).limit(1);
    const era = antes.data?.[0] as { telefone_lead: string; nome_lead: string | null; data_hora: string; local: string | null; status: string; vendedor_id: string } | undefined;
    const r = await cancelarAgendamento(id, vendedorId);
    if (!r.ok) return NextResponse.json(r, { status: r.error === "Agendamento não encontrado." ? 404 : 500 });
    await cancelarCobranca(id).catch(() => undefined); // sessão desmarcada: a cobrança aberta também sai

    // Aviso de desmarcação ao paciente: deixa registrado e evita mal-entendidos.
    let avisos: { cancelamento: boolean } | undefined;
    if (b.avisar !== false && era && (era.status === "agendado" || era.status === "confirmado") && new Date(era.data_hora).getTime() > Date.now()) {
      avisos = { cancelamento: false };
      try {
        const v = await getClient().from("vendedores").select("instancia_whatsapp").eq("id", era.vendedor_id).limit(1);
        const instancia = ((v.data?.[0] as { instancia_whatsapp?: string } | undefined)?.instancia_whatsapp ?? process.env.EVOLUTION_INSTANCE ?? "").trim();
        if (instancia) {
          const nomeCerto = await nomeAtualDe(era.telefone_lead, era.nome_lead);
          const primeiro = nomeCerto ? nomeCerto.trim().split(/\s+/)[0] : "";
          const ola = (await conversaEmAndamento(era.telefone_lead)) ? "" : primeiro ? `Olá, ${primeiro}! ` : "Olá! ";
          const onde = rotuloDoLocal(era.local);
          const msg = `${ola}Passando para avisar que a sua consulta de *${formatarBR(era.data_hora)}*${onde} foi desmarcada. 😊\nQuando quiser marcar um novo horário, é só me avisar por aqui.`;
          const e = await enviarTextoInstancia(instancia, era.telefone_lead, msg);
          avisos.cancelamento = e.ok;
          if (e.ok) {
            await getClient()
              .from("n8n_chat_histories")
              .insert({ session_id: era.telefone_lead, message: { type: "ai", content: msg, tool_calls: [], additional_kwargs: { via: "sistema" }, response_metadata: {}, invalid_tool_calls: [] } })
              .then(undefined, () => undefined);
          }
        }
      } catch (e) {
        console.error("[agenda/cancelar] aviso ao paciente:", e instanceof Error ? e.message : e);
      }
      await marcarAvisoNoHistorico(id, avisos.cancelamento, "cancelado");
    }
    return NextResponse.json({ ok: true, avisos, aviso: notaCalado || undefined });
  }

  const data = String(b.data ?? "");
  const hora = String(b.hora ?? "");
  const local = ehLocal(b.local) ? b.local : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora) || !local) {
    return NextResponse.json({ ok: false, error: "Informe dia, horário e local." }, { status: 400 });
  }
  const iso = new Date(`${data}T${hora}:00-03:00`);
  if (!Number.isFinite(iso.getTime())) return NextResponse.json({ ok: false, error: "Data inválida." }, { status: 400 });

  // Deslocamento entre consultórios: só AVISA (o Anderson decide), nunca bloqueia.
  let aviso: string | undefined;
  try {
    const atual = await getClient().from("agendamentos").select("vendedor_id").eq("id", id).limit(1);
    const dono = (atual.data?.[0] as { vendedor_id?: string } | undefined)?.vendedor_id;
    if (dono) {
      const compromissos = await getCompromissos(dono, id);
      const choque = conflitoDeslocamento(iso.getTime(), local, compromissos);
      const cruza = sobreposicao(iso.getTime(), compromissos);
      aviso = [cruza ? avisoChoque(cruza) : "", choque ? avisoDeslocamento(choque, local) : "", local === "centro" ? "Lembre de reservar a sala no Centro." : ""].filter(Boolean).join(" ") || undefined;
    }
  } catch {
    /* o aviso é um extra: não impede remarcar */
  }

  // Como estava antes (para o aviso de cancelamento do horário antigo).
  const antes = await getClient()
    .from("agendamentos")
    .select("telefone_lead, nome_lead, data_hora, local, status, vendedor_id")
    .eq("id", id)
    .limit(1);
  const velho = antes.data?.[0] as { telefone_lead: string; nome_lead: string | null; data_hora: string; local: string | null; status: string; vendedor_id: string } | undefined;

  const r = await remarcarAgendamento(id, iso.toISOString(), local, vendedorId);
  if (!r.ok) {
    return NextResponse.json(
      { ok: false, error: r.conflito ? "Já existe uma consulta nesse horário." : r.error },
      { status: r.conflito ? 409 : r.error === "Agendamento não encontrado." ? 404 : 500 },
    );
  }

  await moverVencimento(id, iso.toISOString()).catch(() => undefined); // o vencimento acompanha o novo dia

  // Avisos ao paciente pelo WhatsApp: (1) o horário antigo foi cancelado; (2) confirmação da nova data, com local e horário.
  // O lembrete do dia da consulta (3h antes) já é reprogramado pela remarcação para o novo horário.
  let avisos: { cancelamento: boolean; confirmacao: boolean } | undefined;
  const mudou = !!velho && (new Date(velho.data_hora).getTime() !== iso.getTime() || velho.local !== local);
  if (b.avisar !== false && velho && mudou && (velho.status === "agendado" || velho.status === "confirmado") && new Date(velho.data_hora).getTime() > Date.now()) {
    avisos = { cancelamento: false, confirmacao: false };
    try {
      const v = await getClient().from("vendedores").select("instancia_whatsapp").eq("id", velho.vendedor_id).limit(1);
      const instancia = ((v.data?.[0] as { instancia_whatsapp?: string } | undefined)?.instancia_whatsapp ?? process.env.EVOLUTION_INSTANCE ?? "").trim();
      if (instancia) {
        const nomeCerto = await nomeAtualDe(velho.telefone_lead, velho.nome_lead);
        const primeiro = nomeCerto ? nomeCerto.trim().split(/\s+/)[0] : "";
        const ola = (await conversaEmAndamento(velho.telefone_lead)) ? "" : primeiro ? `Olá, ${primeiro}! ` : "Olá! ";
        const velhoLocal = rotuloDoLocal(velho.local);
        const msgCancela = `${ola}Passando para avisar que a sua consulta de *${formatarBR(velho.data_hora)}*${velhoLocal} foi cancelada, porque o horário foi alterado. Já te envio a confirmação do novo horário. 😊`;
        const e1 = await enviarTextoInstancia(instancia, velho.telefone_lead, msgCancela);
        avisos.cancelamento = e1.ok;
        if (e1.ok) await new Promise((res) => setTimeout(res, 1500)); // mantém a ordem das mensagens
        const nova = await enviarPartes(instancia, velho.telefone_lead, partesConfirmacao({ nome: nomeCerto, iso: iso.toISOString(), local, primeiraVez: false, remarcada: true, semSaudacao: true }));
        avisos.confirmacao = nova.ok;
        // conversa do painel e memória do robô: o texto real de cada mensagem enviada
        await registrarNaConversa(velho.telefone_lead, [...(e1.ok ? [msgCancela] : []), ...nova.enviadas]);
      }
    } catch (e) {
      console.error("[agenda/remarcar] avisos ao paciente:", e instanceof Error ? e.message : e);
    }
  }
  if (avisos) await marcarAvisoNoHistorico(id, avisos.cancelamento && avisos.confirmacao);
  return NextResponse.json({ ok: true, aviso: [aviso, notaCalado].filter(Boolean).join(" ") || undefined, avisos });
}
