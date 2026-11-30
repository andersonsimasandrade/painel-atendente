import { NextResponse } from "next/server";
import { getSessao } from "@/lib/session";
import { alterarCompromisso, cancelarCompromisso, criarCompromisso, periodo } from "@/lib/compromissos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/compromissos  (só administrador)
//   { titulo, data, inicio, fim }                 → criar
//   { id, titulo, data, inicio, fim }             → mudar horário
//   { id, cancelar: true }                        → desmarcar
export async function POST(req: Request) {
  const sess = await getSessao();
  if (!sess || sess.papel !== "admin") return NextResponse.json({ ok: false, error: "Só o administrador." }, { status: sess ? 403 : 401 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "Dados inválidos." }, { status: 400 });
  const id = typeof b.id === "string" && /^[0-9a-f-]{36}$/i.test(b.id) ? b.id : null;

  if (b.cancelar === true) {
    if (!id) return NextResponse.json({ ok: false, error: "Compromisso não informado." }, { status: 400 });
    const r = await cancelarCompromisso(id);
    return NextResponse.json(r, { status: r.ok ? 200 : 404 });
  }
  const p = periodo(b.data, b.inicio, b.fim);
  if ("erro" in p) return NextResponse.json({ ok: false, error: p.erro }, { status: 400 });
  const titulo = String(b.titulo ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const r = id ? await alterarCompromisso(id, titulo, p) : await criarCompromisso(titulo, p);
  return NextResponse.json(r, { status: r.ok ? 200 : 400 });
}
