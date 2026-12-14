import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { carregarFinanceiro } from "@/lib/financeiro";
import { csvFinanceiro, pdfFinanceiro } from "@/lib/financeiro-relatorio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET ?de=AAAA-MM-DD&ate=AAAA-MM-DD&formato=pdf|csv&nomes=1|0 → relatório do período. Só o administrador.
export async function GET(req: Request) {
  const sess = await getSessao();
  if (!sess || sess.papel !== "admin") return NextResponse.json({ ok: false, error: "Acesso restrito." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const de = q.get("de") ?? "";
  const ate = q.get("ate") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || de > ate) return NextResponse.json({ ok: false, error: "Informe o período." }, { status: 400 });
  const nomes = q.get("nomes") !== "0";
  const f = await carregarFinanceiro(de, ate);
  const arquivo = `financeiro-fisio-${de}-a-${ate}${nomes ? "" : "-sem-nomes"}`;
  if (q.get("formato") === "csv") {
    return new Response(csvFinanceiro(f, de, ate, nomes), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${arquivo}.csv"`, "Cache-Control": "no-store" } });
  }
  const pdf = await pdfFinanceiro(f, de, ate, nomes);
  return new Response(Buffer.from(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${arquivo}.pdf"`, "Cache-Control": "no-store" } });
}
