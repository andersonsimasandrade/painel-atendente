import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { apagarDespesa, definirValor, desfazerPagamento, lancarDespesa, marcarRepasse, registrarPagamento, usarCredito } from "@/lib/financeiro";
import { ROTULO_CATEGORIA, ROTULO_FORMA, type Categoria, type Forma } from "@/lib/financeiro-regra";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
const uuids = (v: unknown) => (Array.isArray(v) ? v.map(uuid).filter((x): x is string => !!x).slice(0, 200) : []);
const dia = (v: unknown) => (typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Aceita "150", "150,50" e "1.250,00". */
function dinheiro(v: unknown): number | null {
  const t = String(v ?? "").replace(/[R$\s]/g, "");
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return t && Number.isFinite(n) && n > 0 && n < 1000000 ? Math.round(n * 100) / 100 : null;
}

// POST /api/financeiro (só administrador): { acao, ... }
export async function POST(req: Request) {
  const sess = await getSessao();
  if (!sess || sess.papel !== "admin") return NextResponse.json({ ok: false, error: "Só o administrador." }, { status: sess ? 403 : 401 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const ruim = (m: string) => NextResponse.json({ ok: false, error: m }, { status: 400 });
  if (!b) return ruim("Dados inválidos.");
  const fim = (r: { ok: boolean }) => NextResponse.json(r, { status: r.ok ? 200 : 400 });

  switch (b.acao) {
    case "registrar": {
      const valor = dinheiro(b.valor);
      const pago = dia(b.pago_em);
      if (!valor) return ruim("Informe o valor recebido.");
      if (!pago) return ruim("Informe a data do pagamento.");
      if (!(String(b.forma) in ROTULO_FORMA)) return ruim("Informe como foi pago.");
      const via = b.via === "arlete" ? "arlete" : "direto";
      return fim(await registrarPagamento({ sessoes: uuids(b.sessoes), telefone: texto(b.telefone, 40), nome: texto(b.nome, 120), valor, forma: b.forma as Forma, via, pago_em: pago, recebido_em: via === "direto" ? pago : dia(b.recebido_em), observacao: texto(b.observacao, 300) }));
    }
    case "usar_credito": {
      const id = uuid(b.pagamento);
      const ids = uuids(b.sessoes);
      return id && ids.length ? fim(await usarCredito(id, ids)) : ruim("Marque as sessões.");
    }
    case "repasse": {
      const ids = uuids(b.pagamentos);
      const data = dia(b.data);
      return ids.length && data ? fim(await marcarRepasse(ids, data)) : ruim("Informe a data do repasse.");
    }
    case "desfazer": {
      const id = uuid(b.pagamento);
      return id ? fim(await desfazerPagamento(id)) : ruim("Pagamento não informado.");
    }
    case "valor": {
      const id = uuid(b.sessao);
      const vazio = texto(b.valor, 20) === "";
      const valor = vazio ? null : dinheiro(b.valor);
      return id && (vazio || valor) ? fim(await definirValor(id, valor)) : ruim("Valor inválido.");
    }
    case "despesa": {
      const valor = dinheiro(b.valor);
      const data = dia(b.data);
      if (!valor || !data || !(String(b.categoria) in ROTULO_CATEGORIA)) return ruim("Informe data, tipo e valor da despesa.");
      return fim(await lancarDespesa({ data, categoria: b.categoria as Categoria, descricao: texto(b.descricao, 200), valor }));
    }
    case "apagar_despesa": {
      const id = uuid(b.id);
      return id ? fim(await apagarDespesa(id)) : ruim("Despesa não informada.");
    }
    default:
      return ruim("Ação desconhecida.");
  }
}
