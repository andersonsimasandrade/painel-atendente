import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { getClient } from "@/lib/db";
import { criarAgendamento, getCompromissos, getVendedorBySlug, listarVendedores, pacienteSemMensagens, resolverLead } from "@/lib/agenda";
import { avisoChoque, avisoDeslocamento, conflitoDeslocamento, sobreposicao } from "@/lib/deslocamento";
import { enviarTextoInstancia, numeroNoWhatsApp } from "@/lib/evolution";
import { formatarBR } from "@/lib/slots";
import { apenasDigitos } from "@/lib/format";
import { registrarNaConversa } from "@/lib/confirmacao-envio";
import { iniciarFluxoPosAgendamento } from "@/lib/pos-agendamento";
import { variantesTelefone } from "@/lib/telefone";
import { CONSULTORIOS, ORIENTACAO_ESTACIONAMENTO_CENTRO } from "@/lib/site";
import { ehLocal } from "@/lib/locais";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/agenda/novo { telefone, nome, data (YYYY-MM-DD), hora (HH:MM), local, confirmar }
// O Anderson marca a sessão depois de combinar o horário com o paciente.
// Só quem está logado no painel chama (o middleware exige sessão).
export async function POST(req: Request) {
  const sess = await getSessao();
  if (!sess) return NextResponse.json({ ok: false, error: "Não autorizado." }, { status: 401 });

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "Dados inválidos." }, { status: 400 });
  }
  const digitado = apenasDigitos(String(b.telefone ?? ""));
  // Usa o número na forma que o cadastro (e o robô) conhece: com ou sem o 9, é a mesma pessoa.
  const existente = digitado.length >= 10 && digitado.length <= 15 ? await resolverLead(digitado) : null;
  // Lead novo: usa o número exatamente como o WhatsApp o conhece, para a resposta dele cair no mesmo cadastro (sem lead duplicado).
  const telefone = existente ?? (digitado.length >= 10 && digitado.length <= 15 ? await numeroNoWhatsApp(digitado) : null) ?? digitado;
  const nome = String(b.nome ?? "").trim().slice(0, 120) || null;
  const data = String(b.data ?? "");
  const hora = String(b.hora ?? "");
  const local = ehLocal(b.local) ? b.local : null;
  // Valor combinado desta sessão (opcional): aceita "150" ou "150,00".
  const valorTxt = String(b.valor ?? "").replace(/[^\d,.]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const valor = valorTxt && Number.isFinite(Number(valorTxt)) && Number(valorTxt) >= 0 && Number(valorTxt) < 100000 ? Number(valorTxt) : null;
  // Paciente sem mensagens automáticas: a confirmação não sai, mesmo com a caixa marcada.
  const calado = await pacienteSemMensagens(telefone);
  const confirmar = b.confirmar === true && !calado;

  if (telefone.length < 10 || telefone.length > 15)
    return NextResponse.json({ ok: false, error: "Informe o WhatsApp com DDD." }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora))
    return NextResponse.json({ ok: false, error: "Informe dia e horário." }, { status: 400 });
  if (!local) return NextResponse.json({ ok: false, error: "Escolha o local do atendimento." }, { status: 400 });

  const iso = new Date(`${data}T${hora}:00-03:00`).toISOString();
  if (!Number.isFinite(new Date(iso).getTime()))
    return NextResponse.json({ ok: false, error: "Data inválida." }, { status: 400 });

  // Consultor dono da agenda: o da sessão, ou o primeiro ativo.
  let slug = sess.papel === "vendedor" ? sess.vslug ?? "" : "";
  if (!slug) slug = (await listarVendedores())[0]?.slug ?? "";
  const vend = slug ? await getVendedorBySlug(slug) : null;
  if (!vend) return NextResponse.json({ ok: false, error: "Nenhum consultor ativo." }, { status: 400 });

  // Deslocamento entre consultórios: só AVISA (o Anderson decide), nunca bloqueia a marcação manual.
  const compromissos = await getCompromissos(vend.id);
  const choque = conflitoDeslocamento(new Date(iso).getTime(), local, compromissos);
  const cruza = sobreposicao(new Date(iso).getTime(), compromissos);
  const aviso = [
    cruza ? avisoChoque(cruza) : "",
    choque ? avisoDeslocamento(choque, local) : "",
    local === "centro" ? "Lembre de reservar a sala no Centro." : "",
    calado && b.confirmar === true ? "Paciente sem mensagens automáticas: a confirmação não foi enviada." : "",
  ]
    .filter(Boolean)
    .join(" ");

  const criado = await criarAgendamento({
    vendedorId: vend.id,
    telefone,
    nome,
    dataHora: iso,
    origem: "manual",
    local,
  });
  if (!criado.ok) {
    return NextResponse.json(
      { ok: false, error: criado.conflito ? "Já existe uma sessão nesse horário." : "Não consegui gravar." },
      { status: criado.conflito ? 409 : 500 },
    );
  }

  if (valor !== null) await getClient().from("agendamentos").update({ valor }).eq("id", criado.id);

  // Número novo: a marcação já cadastra o lead (assim ele aparece em Leads e no funil).
  try {
    if (!(await resolverLead(telefone))) {
      await getClient()
        .from("ff_contatos")
        .insert({ telefone, nome, ultima_instancia: (process.env.EVOLUTION_INSTANCE ?? "").trim() || null });
    }
  } catch (e) {
    console.error("[agenda/novo] cadastro do lead:", e);
  }

  // Funil: agendado (sem rebaixar quem já está além).
  try {
    await getClient()
      .from("ff_contatos")
      .update({ funnel_stage: "agendado", funnel_rank: 4 })
      .eq("telefone", telefone)
      .lt("funnel_rank", 4);
    // Lead sem nome no cadastro ganha o nome informado na marcação (nunca sobrescreve um nome existente).
    if (nome) await getClient().from("ff_contatos").update({ nome }).eq("telefone", telefone).is("nome", null);
  } catch (e) {
    console.error("[agenda/novo] funil:", e);
  }

  const quando = formatarBR(iso);
  const ondeCurto = local === "domiciliar" ? "domiciliar" : CONSULTORIOS[local].bairro;
  let confirmado = false;
  let enviadas: string[] = []; // o que de fato foi ao paciente (aparece na conversa do painel)
  if (confirmar) {
    // Primeira vez = sem consulta anterior (fora a que acabou de ser marcada) e sem conversa registrada.
    const variantes = variantesTelefone(telefone);
    const [anteriores, cadastro] = await Promise.all([
      getClient().from("agendamentos").select("id", { count: "exact", head: true }).in("telefone_lead", variantes).neq("status", "cancelado").neq("id", criado.id),
      getClient().from("ff_contatos").select("total_mensagens").in("telefone", variantes).limit(1),
    ]);
    const msgs = Number((cadastro.data?.[0] as { total_mensagens: number | null } | undefined)?.total_mensagens ?? 0);
    const fluxo = await iniciarFluxoPosAgendamento({ agendamentoId: criado.id, telefone, nome, iso, local, primeiraVez: (anteriores.count ?? 0) === 0 && msgs === 0, instancia: vend.instancia_whatsapp });
    confirmado = fluxo.confirmado || fluxo.aguardandoCadastro;
    enviadas = fluxo.enviadas;
    if (fluxo.erro) console.error("[agenda/novo] mensagens pós-agendamento:", fluxo.erro);
  }

  await registrarNaConversa(telefone, enviadas.length ? enviadas : [`🗒 Registro interno (NÃO foi enviado ao paciente): consulta marcada para ${quando} (${ondeCurto}).`]);

  return NextResponse.json({ ok: true, id: criado.id, quando, local: ondeCurto, confirmado, aviso: aviso || undefined });
}
