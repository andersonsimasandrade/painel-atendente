// Onde o atendimento acontece: os dois consultórios e o domiciliar. Sem dependências (serve no navegador e no servidor).
export type LocalAtendimento = "capoeiras" | "centro" | "domiciliar";

export const ROTULO_LOCAL_ATENDIMENTO: Record<LocalAtendimento, string> = {
  capoeiras: "Capoeiras",
  centro: "Centro",
  domiciliar: "Domiciliar",
};

export function ehLocal(v: unknown): v is LocalAtendimento {
  return v === "capoeiras" || v === "centro" || v === "domiciliar";
}
