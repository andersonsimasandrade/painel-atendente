import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { listarParaSync } from "@/lib/agenda";
import { TIPOS } from "@/lib/tarefas-tipos";
import { tarefasParaAgenda } from "@/lib/tarefas";
import { CONSULTORIOS } from "@/lib/site";
import { getClient } from "@/lib/db";
import { compromissosParaSync } from "@/lib/compromissos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/agenda/sync — lista as sessões para o Google Agenda.
// Quem chama é um Apps Script na conta Google do Anderson, a cada poucos minutos.
// Autenticação: Authorization: Bearer <AGENDA_SYNC_TOKEN> (sem a variável, recusa tudo).
function ok(req: Request): boolean {
  const esperado = (process.env.AGENDA_SYNC_TOKEN ?? "").trim();
  if (esperado.length < 24) return false;
  const h = req.headers.get("authorization") ?? "";
  const dado = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  const a = Buffer.from(dado);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

export async function GET(req: Request) {
  if (!ok(req)) return NextResponse.json({ ok: false, error: "Não autorizado." }, { status: 401 });
  const itens = await listarParaSync();
  // Domiciliar: o endereço do evento é o do cadastro do paciente (para abrir o mapa direto do Google Agenda).
  const casas = new Map<string, string>();
  const telsCasa = itens.filter((a) => a.local === "domiciliar" && a.telefone).map((a) => a.telefone);
  if (telsCasa.length) {
    const r = await getClient().from("ff_contatos").select("telefone, logradouro, numero, complemento, bairro, cidade, uf, cep").in("telefone", telsCasa);
    for (const c of (r.data ?? []) as Record<string, string | null>[]) {
      const rua = [c.logradouro, c.numero, c.complemento].filter(Boolean).join(", ");
      const cidade = [c.cidade, c.uf].filter(Boolean).join("/");
      casas.set(String(c.telefone), [rua, c.bairro, cidade, c.cep].filter(Boolean).join(" - "));
    }
  }
  const eventos = itens.map((a) => {
    const emCasa = a.local === "domiciliar";
    const cons = a.local === "capoeiras" || a.local === "centro" ? CONSULTORIOS[a.local] : null;
    const ini = new Date(a.data_hora);
    const fim = new Date(ini.getTime() + a.duracao_min * 60000);
    const trinks = a.origem === "trinks";
    return {
      id: a.id,
      cancelado: a.status === "cancelado",
      status: a.status,
      titulo: `Fisioterapia${trinks ? " · Trinks / Arlete" : emCasa ? " · Domiciliar" : cons ? ` · ${cons.bairro}` : ""}: ${a.nome ?? (a.telefone || "Paciente")}`,
      inicio: ini.toISOString(),
      fim: fim.toISOString(),
      local: emCasa ? casas.get(a.telefone) ?? "" : cons ? `${cons.nome} — ${cons.linhaEndereco}` : "",
      descricao: `Paciente: ${a.nome ?? "—"}\nWhatsApp: ${a.telefone ? `https://wa.me/${a.telefone}` : "sem número"}\nLocal: ${emCasa ? "Domiciliar" : cons ? cons.bairro : "-"}
Origem: ${trinks ? "Trinks / Arlete (remarcar no Trinks)" : a.origem ?? "—"}\nStatus: ${a.status}${a.local === "centro" ? "\n⚠ Reservar a sala no Centro" : ""}`,
    };
  });
  // Tarefas de relacionamento (aprovar/fazer) também entram na agenda, no horário planejado.
  const tarefas = await tarefasParaAgenda().catch(() => []);
  const eventosTarefas = tarefas.map((t) => {
    const ini = new Date(t.devida_em);
    const prefixo = t.status === "executada" ? "✔ " : t.status === "sugerida" ? "(aprovar) " : "";
    return {
      id: `t${t.id}`,
      cancelado: t.status === "descartada",
      status: t.status,
      titulo: `${prefixo}${TIPOS[t.tipo].emoji} ${TIPOS[t.tipo].label}: ${t.nome ?? "Paciente"}`,
      inicio: ini.toISOString(),
      fim: new Date(ini.getTime() + 20 * 60000).toISOString(),
      local: "",
      descricao: [
        t.motivo ? `Motivo: ${t.motivo}` : "",
        t.mensagem ? "Mensagem planejada: " + t.mensagem : "",
        `Canal: ${t.canal}`,
        t.telefone ? `Paciente: https://wa.me/${t.telefone}` : "",
        "Aprovar ou editar: https://painel.andersonandradefisio.com.br/tarefas",
      ]
        .filter(Boolean)
        .join(" | "),
    };
  });
  // Compromissos sem paciente (marcados no painel): entram na agenda e saem quando desmarcados.
  const compromissos = await compromissosParaSync().catch(() => []);
  const eventosCompromissos = compromissos.map((c) => ({
    id: `c${c.id}`,
    cancelado: c.status === "cancelado",
    status: c.status,
    titulo: `Compromisso: ${c.titulo}`,
    inicio: new Date(c.inicio).toISOString(),
    fim: new Date(c.fim).toISOString(),
    local: "",
    descricao: "Marcado no painel da fisioterapia (sem paciente).",
  }));
  return NextResponse.json({ ok: true, eventos: [...eventos, ...eventosTarefas, ...eventosCompromissos] });
}
