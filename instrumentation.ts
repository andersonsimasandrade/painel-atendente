// Roda uma vez quando o servidor do painel sobe (Next.js instrumentation).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { iniciarRelogioInstagram } = await import("./lib/ig-relogio");
    iniciarRelogioInstagram();
    const { iniciarRelogioDeTarefas } = await import("./lib/tarefas-relogio");
    iniciarRelogioDeTarefas();
    const { iniciarRelogioDeConversoes } = await import("./lib/conversoes-relogio");
    iniciarRelogioDeConversoes();
    const { iniciarRelogioCheckinExercicios } = await import("./lib/exercicios-checkin");
    iniciarRelogioCheckinExercicios();
    const { iniciarRelogioConfirmacoes } = await import("./lib/pos-agendamento");
    iniciarRelogioConfirmacoes();
    const { iniciarRelogioProspeccao } = await import("./lib/prospeccao");
    iniciarRelogioProspeccao();
    const { iniciarRelogioPush } = await import("./lib/push");
    iniciarRelogioPush();
    const { iniciarRelogioBloqueio } = await import("./lib/trinks-bloqueio");
    iniciarRelogioBloqueio();
  }
}
