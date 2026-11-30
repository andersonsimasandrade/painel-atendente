import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { getClient } from "@/lib/db";
import { appBaseUrl } from "@/lib/http";
import { segredoTrinks } from "@/lib/trinks-ponte";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/trinks-teste { acao: "criar" | "remarcar" | "cancelar" | "apagar" }  (só administrador)
// Manda avisos DE MENTIRA para o endereço real, com um paciente fictício (número que não existe). Nada vai ao Trinks.
const ID_TESTE = 999000001;
const TEL_TESTE = "5500900000000";
const NOME_TESTE = "Paciente Teste Trinks";

function inicioTeste(hora: string): { inicio: string; fim: string } {
  const d = new Date(Date.now() - 3 * 3600000 + 7 * 86400000).toISOString().slice(0, 10); // daqui a 7 dias
  const ini = new Date(`${d}T${hora}:00-03:00`);
  return { inicio: ini.toISOString(), fim: new Date(ini.getTime() + 60 * 60000).toISOString() };
}

export async function POST(req: Request) {
  const sess = await getSessao();
  if (!sess || sess.papel !== "admin") return NextResponse.json({ ok: false, error: "Só o administrador." }, { status: 403 });
  const { acao } = (await req.json().catch(() => ({}))) as { acao?: string };

  if (acao === "apagar") {
    const sb = getClient();
    const a = await sb.from("agendamentos").select("id, status").eq("trinks_agendamento_id", ID_TESTE).limit(1);
    const linha = a.data?.[0] as { id: string; status: string } | undefined;
    if (linha && linha.status !== "cancelado") return NextResponse.json({ ok: false, error: "Cancele o teste primeiro, para o evento sair do Google Agenda." }, { status: 409 });
    const ev = await sb.from("trinks_eventos").select("atualizado_em").eq("trinks_agendamento_id", ID_TESTE).limit(1);
    const quando = (ev.data?.[0] as { atualizado_em: string } | undefined)?.atualizado_em;
    if (linha && quando && Date.now() - Date.parse(quando) < 6 * 60000) {
      return NextResponse.json({ ok: false, error: "Aguarde 6 minutos após cancelar: o Google Agenda precisa apagar o evento antes." }, { status: 409 });
    }
    if (linha) {
      await sb.from("agendamento_historico").delete().eq("agendamento_id", linha.id);
      await sb.from("agendamentos").delete().eq("id", linha.id);
    }
    await sb.from("trinks_eventos").delete().eq("trinks_agendamento_id", ID_TESTE);
    await sb.from("ff_contatos").delete().eq("telefone", TEL_TESTE).eq("nome", NOME_TESTE);
    return NextResponse.json({ ok: true, mensagem: "Teste apagado." });
  }

  const segredo = segredoTrinks();
  if (!segredo) return NextResponse.json({ ok: false, error: "Falta a variável TRINKS_PONTE_SEGREDO no EasyPanel." }, { status: 400 });
  const base = { origem: "trinks-arlete", trinks_agendamento_id: ID_TESTE, enviado_em: new Date().toISOString() };
  const dados = (hora: string) => ({ ...inicioTeste(hora), duracao_min: 60, servico: "Teste da integração", status: "Aguardando confirmação", valor: 1, paciente: { nome: NOME_TESTE, celular: TEL_TESTE } });
  const corpo =
    acao === "criar" ? { ...base, acao: "criado", ...dados("07:00") } : acao === "remarcar" ? { ...base, acao: "alterado", ...dados("07:30") } : acao === "cancelar" ? { ...base, acao: "cancelado" } : null;
  if (!corpo) return NextResponse.json({ ok: false, error: "Ação desconhecida." }, { status: 400 });

  try {
    const r = await fetch(`${appBaseUrl().replace(/\/+$/, "")}/api/integracao/trinks/agenda`, {
      method: "POST",
      headers: { Authorization: `Bearer ${segredo}`, "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    const resposta = (await r.json().catch(() => ({}))) as { ok?: boolean; erro?: string; situacao?: string; ignorado?: string };
    if (!r.ok || !resposta.ok) return NextResponse.json({ ok: false, error: `O endereço respondeu ${r.status}: ${resposta.erro ?? ""}` }, { status: 502 });
    return NextResponse.json({ ok: true, mensagem: `Aviso aceito (${resposta.situacao ?? resposta.ignorado ?? "ok"}). Confira a Agenda, o celular e o Google Agenda (até 5 minutos).` });
  } catch (e) {
    return NextResponse.json({ ok: false, error: `Não consegui chamar o endereço: ${e instanceof Error ? e.message : "erro"}` }, { status: 502 });
  }
}
