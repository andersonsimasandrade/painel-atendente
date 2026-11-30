import { NextResponse } from "next/server";
import { autorizadoTrinks, processarAvisoTrinks } from "@/lib/trinks-ponte";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/integracao/trinks/agenda — avisos do Painel Estética 360 sobre os horários do Anderson no Trinks da Arlete.
// Autenticação: Authorization: Bearer <TRINKS_PONTE_SEGREDO> (sem a variável, recusa tudo).
export async function POST(req: Request) {
  if (!autorizadoTrinks(req)) return NextResponse.json({ ok: false, erro: "Não autorizado." }, { status: 401 });
  let corpo: Record<string, unknown>;
  try {
    corpo = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, erro: "Corpo inválido." }, { status: 400 });
  }
  try {
    const r = await processarAvisoTrinks(corpo ?? {});
    return NextResponse.json(r.corpo, { status: r.status });
  } catch (e) {
    console.error("[trinks] aviso:", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, erro: "Falha ao processar. Tente de novo." }, { status: 500 });
  }
}
