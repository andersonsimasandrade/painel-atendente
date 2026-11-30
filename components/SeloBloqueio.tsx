// Situação do bloqueio no Trinks, ao lado de cada consulta ou compromisso. Sem situação (bloqueio desligado): não mostra nada.
export function SeloBloqueio({ situacao, erro, conflito }: { situacao: string | null; erro?: string | null; conflito?: number | null }) {
  if (situacao === "erro") {
    return (
      <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-300 ring-1 ring-inset ring-red-500/30" title={erro ?? "Falha ao bloquear no Trinks"}>
        Trinks: não bloqueado
      </span>
    );
  }
  if (situacao !== "feito") return null;
  if (conflito) {
    return (
      <span className="rounded-full bg-amber/10 px-2 py-0.5 text-[11px] font-semibold text-amber ring-1 ring-inset ring-amber/30" title="Já havia atendimento marcado no Trinks neste horário">
        Trinks: choque
      </span>
    );
  }
  return (
    <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-semibold text-ink-muted ring-1 ring-inset ring-line" title="Horário bloqueado na agenda do Trinks">
      Bloqueado no Trinks
    </span>
  );
}
