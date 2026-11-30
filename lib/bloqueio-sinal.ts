// GATILHO do bloqueio no Trinks: quem muda a agenda chama sinalizarAgenda() e o pedido sai em segundos.
// Arquivo sem dependências para poder ser usado em qualquer lugar. Se o relógio não estiver ligado, não faz nada
// (a varredura periódica pega a mudança de qualquer forma).
export function sinalizarAgenda(): void {
  try {
    (globalThis as { __bloqueioAcordar?: () => void }).__bloqueioAcordar?.();
  } catch {
    /* o aviso é um atalho: nunca atrapalha quem está gravando */
  }
}
