import Link from "next/link";
import { redirect } from "next/navigation";
import { SubNav } from "@/components/SubNav";
import { FinanceiroBoard } from "@/components/FinanceiroBoard";
import { getSessao } from "@/lib/session";
import { carregarFinanceiro } from "@/lib/financeiro";
import { brl, diaSP } from "@/lib/financeiro-regra";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const DIA = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** Primeiro e último dia do mês que está `d` meses antes/depois de "AAAA-MM". */
function mes(base: string, d = 0): { de: string; ate: string; nome: string } {
  const [a, m] = base.split("-").map(Number);
  const i = new Date(Date.UTC(a, m - 1 + d, 1));
  const f = new Date(Date.UTC(a, m + d, 0));
  return { de: i.toISOString().slice(0, 10), ate: f.toISOString().slice(0, 10), nome: MESES[i.getUTCMonth()] };
}

export default async function FinanceiroPage({ searchParams }: { searchParams: { de?: string; ate?: string; paciente?: string } }) {
  const sess = await getSessao();
  if (sess?.papel === "vendedor") redirect("/leads");
  const atual = mes(diaSP(new Date().toISOString()).slice(0, 7));
  const de = DIA.test(searchParams.de ?? "") ? (searchParams.de as string) : atual.de;
  const ate = DIA.test(searchParams.ate ?? "") && (searchParams.ate as string) >= de ? (searchParams.ate as string) : atual.ate;
  const f = await carregarFinanceiro(de, ate).catch((e) => {
    console.error("[financeiro]", e instanceof Error ? e.message : e);
    return null;
  });
  const anterior = mes(de.slice(0, 7), -1);
  const proximo = mes(de.slice(0, 7), 1);
  const link = "rounded-lg border border-line px-3 py-1.5 text-[12.5px] font-semibold text-ink-muted transition hover:border-line-strong hover:text-ink";
  const rel = (formato: string, nomes: 0 | 1) => `/api/financeiro/relatorio?de=${de}&ate=${ate}&formato=${formato}&nomes=${nomes}`;
  const r = f?.resumo;

  return (
    <div className="relative z-[1] min-h-screen">
      <SubNav title="Financeiro" subtitle="O que foi atendido, o que entrou, o que falta receber e as despesas" />
      <main className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-6 lg:px-8">
        <form method="get" className="mb-4 flex flex-wrap items-center gap-2">
          <Link href={`/financeiro?de=${anterior.de}&ate=${anterior.ate}`} className={link}>← {anterior.nome}</Link>
          <input type="date" name="de" defaultValue={de} key={`de-${de}`} aria-label="De" className="rounded-lg border border-line bg-base/70 px-2 py-1.5 text-[13px] text-ink" />
          <span className="text-[12.5px] text-ink-muted">até</span>
          <input type="date" name="ate" defaultValue={ate} key={`ate-${ate}`} aria-label="Até" className="rounded-lg border border-line bg-base/70 px-2 py-1.5 text-[13px] text-ink" />
          <button type="submit" className={link}>Ver período</button>
          <Link href={`/financeiro?de=${proximo.de}&ate=${proximo.ate}`} className={link}>{proximo.nome} →</Link>
        </form>

        {!f || !r ? (
          <p className="card-surface rounded-xl border border-line p-5 text-[13.5px] text-ink-muted">Não consegui ler o financeiro. Atualize a página em um minuto.</p>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Atendimentos", String(r.atendimentos), r.porLocal.map((l) => `${l.local.split(" ")[0]} ${l.qtd}`).join(" · ")],
                ["Valor atendido", brl(r.valorAtendido), r.semValor ? `${r.semValor} sem valor` : ""],
                ["Recebido", brl(r.recebido), r.creditos ? `${brl(r.creditos)} adiantado` : ""],
                ["A receber", brl(r.aReceber), r.aReceberAntes ? `+ ${brl(r.aReceberAntes)} de antes` : `${r.aReceberQtd} sessão(ões)`],
                ["Com a Arlete", brl(r.comArlete), "a repassar"],
                ["Despesas", brl(r.despesas), r.anunciosMeta ? `anúncios Meta ${brl(r.anunciosMeta)}` : ""],
                ["Resultado", brl(r.resultado), "recebido menos despesas"],
                ["Sem presença marcada", String(r.semPresenca), "confirme na ficha"],
              ].map(([t, v, s]) => (
                <div key={t} className="card-surface rounded-xl border border-line px-4 py-3">
                  <p className="text-[11px] uppercase tracking-wider text-ink-faint">{t}</p>
                  <p className="mt-1 text-[20px] font-semibold text-ink">{v}</p>
                  {s && <p className="text-[11.5px] text-ink-faint">{s}</p>}
                </div>
              ))}
            </div>
            <div className="mb-4 flex flex-wrap gap-2">
              <a href={rel("pdf", 1)} className={link}>Baixar PDF</a>
              <a href={rel("pdf", 0)} className={link}>PDF sem nomes (para o financeiro pessoal)</a>
              <a href={rel("csv", 1)} className={link}>Planilha (Excel)</a>
              <a href={rel("csv", 0)} className={link}>Planilha sem nomes</a>
            </div>
            <FinanceiroBoard sessoes={f.sessoes} pagamentos={f.pagamentos} despesas={f.despesas} de={de} ate={ate} paciente={searchParams.paciente ?? ""} />
          </>
        )}
      </main>
    </div>
  );
}
