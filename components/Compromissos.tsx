"use client";

import { useEffect, useState } from "react";
import { pausarRefresh } from "@/lib/pausa-refresh";
import { SeloBloqueio } from "@/components/SeloBloqueio";
import { formatarBR } from "@/lib/slots";
import type { Compromisso } from "@/lib/compromissos";

const campo = "w-full rounded-xl border border-line bg-base/70 px-3 py-2.5 text-[13.5px] text-ink outline-none focus:border-brand/60";
const sp = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600 * 1000).toISOString();

/** Agenda → "Compromisso": ocupa um horário sem paciente (bloqueia o robô, o site, o Google Agenda e o Trinks). */
export function Compromissos({ itens }: { itens: Compromisso[] }) {
  const [aberto, setAberto] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [titulo, setTitulo] = useState("");
  const [data, setData] = useState("");
  const [inicio, setInicio] = useState("");
  const [fim, setFim] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [msg, setMsg] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);

  useEffect(() => {
    if (!aberto) return;
    pausarRefresh(true);
    return () => pausarRefresh(false);
  }, [aberto]);

  function abrir(c?: Compromisso) {
    setId(c?.id ?? null);
    setTitulo(c?.titulo ?? "");
    setData(c ? sp(c.inicio).slice(0, 10) : "");
    setInicio(c ? sp(c.inicio).slice(11, 16) : "");
    setFim(c ? sp(c.fim).slice(11, 16) : "");
    setMsg(null);
    setAberto(true);
  }

  async function enviar(corpo: Record<string, unknown>, feito: string) {
    setEnviando(true);
    setMsg(null);
    try {
      const r = await fetch("/api/compromissos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; aviso?: string };
      if (!r.ok || !j.ok) {
        setMsg({ tipo: "erro", texto: j.error ?? "Não consegui salvar." });
        return;
      }
      setMsg({ tipo: "ok", texto: `${feito}${j.aviso ? ` ⚠ ${j.aviso}` : ""}` });
      setTimeout(() => window.location.reload(), j.aviso ? 6000 : 1200);
    } catch {
      setMsg({ tipo: "erro", texto: "Falha de rede. Tente de novo." });
    } finally {
      setEnviando(false);
    }
  }

  const pronto = !!data && !!inicio && !!fim;

  return (
    <div className="rounded-2xl border border-line bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-ink">Compromisso</h3>
          <p className="text-[12px] text-ink-muted">Ocupa um horário seu sem paciente. O robô não oferece, vai para o Google Agenda e bloqueia o Trinks.</p>
        </div>
        {!aberto && (
          <button type="button" onClick={() => abrir()} className="rounded-lg bg-brand px-3.5 py-2 text-[12.5px] font-semibold text-[#04140d] transition hover:bg-brand-bright">
            Novo compromisso
          </button>
        )}
      </div>

      {aberto && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void enviar({ id, titulo, data, inicio, fim }, id ? "Compromisso atualizado." : "Compromisso marcado.");
          }}
          className="mt-3.5 grid gap-3 border-t border-line pt-3.5 sm:grid-cols-2"
        >
          <label className="sm:col-span-2">
            <span className="mb-1 block text-[11.5px] font-medium text-ink-muted">Anotação (só você vê)</span>
            <input className={campo} value={titulo} onChange={(e) => setTitulo(e.target.value)} maxLength={80} placeholder="Ex.: banco, curso, almoço" />
          </label>
          <label className="sm:col-span-2">
            <span className="mb-1 block text-[11.5px] font-medium text-ink-muted">Dia *</span>
            <input className={campo} type="date" value={data} onChange={(e) => setData(e.target.value)} />
          </label>
          <label>
            <span className="mb-1 block text-[11.5px] font-medium text-ink-muted">Das *</span>
            <input className={campo} type="time" step={900} value={inicio} onChange={(e) => setInicio(e.target.value)} />
          </label>
          <label>
            <span className="mb-1 block text-[11.5px] font-medium text-ink-muted">Até *</span>
            <input className={campo} type="time" step={900} value={fim} onChange={(e) => setFim(e.target.value)} />
          </label>
          <div className="flex items-center gap-2 sm:col-span-2">
            <button type="submit" disabled={!pronto || enviando} className="rounded-xl bg-brand px-4 py-2.5 text-[13px] font-semibold text-[#04140d] transition hover:bg-brand-bright disabled:cursor-not-allowed disabled:opacity-50">
              {enviando ? "Salvando…" : id ? "Salvar" : "Marcar compromisso"}
            </button>
            <button type="button" onClick={() => setAberto(false)} className="text-[12.5px] text-ink-faint transition hover:text-ink-muted">
              fechar
            </button>
          </div>
        </form>
      )}
      {msg && <p className={`mt-3 text-[12.5px] ${msg.tipo === "ok" ? "text-brand" : "text-red-300"}`}>{msg.texto}</p>}

      {itens.length > 0 && (
        <ul className="mt-3.5 flex flex-col divide-y divide-line border-t border-line">
          {itens.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2.5 py-2.5">
              <span className="text-[13px] font-semibold text-ink">{c.titulo}</span>
              <span className="text-[12.5px] text-ink-muted">
                {formatarBR(c.inicio)} até {sp(c.fim).slice(11, 16)}
              </span>
              <SeloBloqueio situacao={c.bloqueio_situacao} erro={c.bloqueio_erro} conflito={c.bloqueio_conflito} />
              <span className="ml-auto flex items-center gap-3">
                <button type="button" onClick={() => abrir(c)} className="text-[12px] text-ink-muted underline-offset-2 hover:text-ink hover:underline">
                  mudar
                </button>
                <button
                  type="button"
                  disabled={enviando}
                  onClick={() => {
                    if (window.confirm("Desmarcar este compromisso? O horário volta a ficar livre.")) void enviar({ id: c.id, cancelar: true }, "Compromisso desmarcado.");
                  }}
                  className="text-[12px] text-red-300 underline-offset-2 hover:underline disabled:opacity-50"
                >
                  desmarcar
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
