"use client";

import { useState } from "react";
import { Panel } from "@/components/Panel";

const ACOES: { acao: string; rotulo: string }[] = [
  { acao: "criar", rotulo: "1. Criar horário" },
  { acao: "remarcar", rotulo: "2. Remarcar" },
  { acao: "cancelar", rotulo: "3. Cancelar" },
  { acao: "apagar", rotulo: "4. Apagar o teste" },
];

/** Ajustes → teste da ligação com o Trinks da Arlete, com paciente fictício. Não envia nada ao Trinks nem a pacientes. */
export function SecaoTesteTrinks({ onSessaoExpirou }: { onSessaoExpirou: () => void }) {
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);

  async function rodar(acao: string) {
    setOcupado(acao);
    setMsg(null);
    try {
      const res = await fetch("/api/trinks-teste", { method: "POST", headers: { "content-type": "application/json" }, redirect: "manual", body: JSON.stringify({ acao }) });
      if (res.type === "opaqueredirect" || res.status === 401) {
        onSessaoExpirou();
        return;
      }
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; mensagem?: string; error?: string };
      setMsg(res.ok && d.ok ? { tipo: "ok", texto: d.mensagem ?? "Feito." } : { tipo: "erro", texto: d.error ?? "Não deu certo." });
    } catch {
      setMsg({ tipo: "erro", texto: "Falha de rede. Tente de novo." });
    } finally {
      setOcupado(null);
    }
  }

  return (
    <Panel title="Trinks / Estética Arlete: teste" subtitle="Avisos de mentira com um paciente fictício, daqui a 7 dias às 07:00" delay={0}>
      <p className="text-[13px] leading-relaxed text-ink-muted">
        Faça na ordem. Depois de cancelar, espere 6 minutos antes de apagar, para o evento sair do Google Agenda. Nada é enviado ao Trinks nem a pacientes.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {ACOES.map((a) => (
          <button
            key={a.acao}
            type="button"
            onClick={() => rodar(a.acao)}
            disabled={!!ocupado}
            className="inline-flex h-10 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold text-ink transition hover:bg-white/[0.05] disabled:opacity-50"
          >
            {ocupado === a.acao ? "Enviando…" : a.rotulo}
          </button>
        ))}
      </div>
      {msg && <p className={`mt-3 text-[12.5px] ${msg.tipo === "ok" ? "text-brand" : "text-amber"}`}>{msg.texto}</p>}
    </Panel>
  );
}
