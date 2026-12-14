"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { pausarRefresh } from "@/lib/pausa-refresh";
import { Sigilo } from "@/components/Sigilo";
import {
  ROTULO_CATEGORIA, ROTULO_FORMA, ROTULO_SITUACAO, brl, credito, diaSP, rotuloLocal, situacao, textoCobranca,
  type Despesa, type Pagamento, type Sessao, type Situacao,
} from "@/lib/financeiro-regra";

const campo = "w-full rounded-xl border border-line bg-base/70 px-3 py-2.5 text-[13.5px] text-ink outline-none focus:border-brand/60";
const botao = "rounded-lg bg-brand px-3.5 py-2 text-[12.5px] font-semibold text-[#04140d] transition hover:bg-brand-bright disabled:opacity-50";
const botao2 = "rounded-lg border border-line px-3 py-2 text-[12.5px] font-semibold text-ink-muted transition hover:border-line-strong hover:text-ink";
const rotulo = "mb-1 block text-[11px] font-semibold uppercase tracking-wider text-ink-faint";
const COR: Record<Situacao, string> = {
  recebido: "bg-brand/10 text-brand ring-brand/30",
  arlete: "bg-amber/10 text-amber ring-amber/30",
  a_receber: "bg-amber/10 text-amber ring-amber/30",
  sem_presenca: "bg-white/[0.06] text-ink-muted ring-line",
  marcada: "bg-white/[0.06] text-ink-muted ring-line",
  falta: "bg-white/[0.06] text-ink-faint ring-line",
};
const dBR = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const hoje = () => diaSP(new Date().toISOString());

type Filtro = "periodo" | "a_receber" | "arlete" | "futuras";

export function FinanceiroBoard({ sessoes, pagamentos, despesas, de, ate, paciente }: { sessoes: Sessao[]; pagamentos: Pagamento[]; despesas: Despesa[]; de: string; ate: string; paciente: string }) {
  const [filtro, setFiltro] = useState<Filtro>("periodo");
  const [busca, setBusca] = useState("");
  const [marcadas, setMarcadas] = useState<string[]>([]);
  const [valor, setValor] = useState("");
  const [forma, setForma] = useState("pix");
  const [via, setVia] = useState("direto");
  const [data, setData] = useState("");
  const [obs, setObs] = useState("");
  const [dataRepasse, setDataRepasse] = useState("");
  const [desp, setDesp] = useState({ data: "", categoria: "transporte", descricao: "", valor: "" });
  const [enviando, setEnviando] = useState(false);
  const [msg, setMsg] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);

  useEffect(() => {
    setData(hoje());
    setDataRepasse(hoje());
    setDesp((d) => ({ ...d, data: hoje() }));
  }, []);
  const mexendo = marcadas.length > 0 || !!desp.valor;
  useEffect(() => {
    if (!mexendo) return;
    pausarRefresh(true);
    return () => pausarRefresh(false);
  }, [mexendo]);

  const porId = useMemo(() => new Map(pagamentos.map((p) => [p.id, p])), [pagamentos]);
  const sit = (s: Sessao) => situacao(s, s.pagamento_id ? porId.get(s.pagamento_id) : undefined);
  const chave = (s: { telefone: string; nome: string | null }) => (s.telefone ? s.telefone.replace(/\D/g, "").slice(-8) : (s.nome ?? "").toLowerCase());

  const lista = sessoes
    .filter((s) => {
      if (paciente && chave(s) !== paciente.replace(/\D/g, "").slice(-8)) return false;
      if (busca && !s.nome.toLowerCase().includes(busca.toLowerCase())) return false;
      const t = sit(s);
      if (filtro === "a_receber") return t === "a_receber";
      if (filtro === "arlete") return t === "arlete";
      if (filtro === "futuras") return t === "marcada";
      const dia = diaSP(s.data_hora);
      return dia >= de && dia <= ate && t !== "marcada";
    })
    .sort((a, b) => (filtro === "futuras" ? a.data_hora.localeCompare(b.data_hora) : b.data_hora.localeCompare(a.data_hora)));

  const escolhidas = sessoes.filter((s) => marcadas.includes(s.id));
  const soma = escolhidas.reduce((t, s) => t + (s.valor ?? 0), 0);
  const semValor = escolhidas.filter((s) => s.valor === null).length;
  const adiantados = pagamentos.map((p) => ({ p, sobra: credito(p, sessoes) })).filter((x) => x.sobra > 0 && (!escolhidas.length || chave(x.p) === chave(escolhidas[0])));
  const pendentesArlete = pagamentos.filter((p) => p.via === "arlete" && !p.recebido_em);
  const doPeriodo = pagamentos.filter((p) => (p.pago_em >= de && p.pago_em <= ate) || (p.recebido_em !== null && p.recebido_em >= de && p.recebido_em <= ate));

  function alternar(s: Sessao) {
    setMsg(null);
    if (marcadas.includes(s.id)) return setMarcadas(marcadas.filter((x) => x !== s.id));
    if (escolhidas.length && chave(escolhidas[0]) !== chave(s)) return setMsg({ tipo: "erro", texto: "Marque um paciente por vez." });
    const novas = [...escolhidas, s];
    setMarcadas(novas.map((x) => x.id));
    setValor(novas.some((x) => x.valor === null) ? "" : String(novas.reduce((t, x) => t + (x.valor ?? 0), 0)).replace(".", ","));
  }

  async function enviar(corpo: Record<string, unknown>, feito: string) {
    setEnviando(true);
    setMsg(null);
    try {
      const r = await fetch("/api/financeiro", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !j.ok) return setMsg({ tipo: "erro", texto: j.error ?? "Não consegui salvar." });
      setMsg({ tipo: "ok", texto: feito });
      setTimeout(() => window.location.reload(), 900);
    } catch {
      setMsg({ tipo: "erro", texto: "Falha de rede. Tente de novo." });
    } finally {
      setEnviando(false);
    }
  }

  async function copiarCobranca() {
    try {
      await navigator.clipboard.writeText(textoCobranca(escolhidas));
      setMsg({ tipo: "ok", texto: "Texto copiado. Cole no WhatsApp e confira antes de enviar." });
    } catch {
      setMsg({ tipo: "erro", texto: "O navegador não deixou copiar." });
    }
  }

  function mudarValor(s: Sessao) {
    const v = window.prompt(`Valor da sessão de ${dBR(diaSP(s.data_hora))} (deixe vazio para apagar):`, s.valor === null ? "" : String(s.valor).replace(".", ","));
    if (v !== null) void enviar({ acao: "valor", sessao: s.id, valor: v }, "Valor atualizado.");
  }

  const filtros: [Filtro, string][] = [["periodo", "Do período"], ["a_receber", "A receber (todas)"], ["arlete", "Com a Arlete"], ["futuras", "Próximas (pagamento adiantado)"]];

  return (
    <div className="space-y-4">
      {msg && <p role="status" className={`sticky top-2 z-10 rounded-xl border border-line bg-base px-4 py-3 text-[13px] ${msg.tipo === "ok" ? "text-brand" : "text-amber"}`}>{msg.texto}</p>}

      <section className="card-surface rounded-xl border border-line p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {filtros.map(([v, t]) => (
            <button key={v} type="button" onClick={() => setFiltro(v)} className={v === filtro ? botao : botao2}>{t}</button>
          ))}
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar paciente" className={`${campo} ml-auto max-w-[220px]`} />
        </div>
        {paciente && <p className="mb-2 text-[12.5px] text-ink-muted">Mostrando um paciente só. <Link href="/financeiro" className="text-brand">Ver todos</Link></p>}
        <ul>
          {lista.map((s) => {
            const t = sit(s);
            const p = s.pagamento_id ? porId.get(s.pagamento_id) : undefined;
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2.5">
                <input type="checkbox" aria-label="Marcar sessão" className="h-5 w-5 accent-current" disabled={!!s.pagamento_id} checked={marcadas.includes(s.id)} onChange={() => alternar(s)} />
                <span className="w-[46px] font-mono text-[12.5px] text-ink-muted">{dBR(diaSP(s.data_hora))}</span>
                <span className="min-w-[150px] flex-1 text-[13.5px] font-semibold text-ink"><Sigilo>{s.nome}</Sigilo></span>
                <span className="text-[12px] text-ink-faint">{rotuloLocal(s.local)}</span>
                <button type="button" onClick={() => mudarValor(s)} disabled={!!s.pagamento_id} title={s.pagamento_id ? "Desfaça o pagamento para mudar o valor" : "Mudar o valor"} className="w-[96px] text-right text-[13.5px] text-ink enabled:underline enabled:decoration-dotted">
                  {s.valor === null ? "pôr valor" : brl(s.valor)}
                </button>
                <span className="flex min-w-[150px] flex-col items-end gap-0.5">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${COR[t]}`}>
                    {ROTULO_SITUACAO[t]}
                    {p?.recebido_em ? ` · ${p.via === "arlete" ? "Arlete" : ROTULO_FORMA[p.forma].split(" ")[0]} ${dBR(p.recebido_em)}` : ""}
                  </span>
                  {t === "sem_presenca" && s.telefone && <Link href={`/leads/${encodeURIComponent(s.telefone)}#sessoes`} className="text-[11.5px] text-brand">marcar na ficha</Link>}
                </span>
              </li>
            );
          })}
          {!lista.length && <li className="border-t border-line py-5 text-center text-[13px] text-ink-muted">Nada nesta lista.</li>}
        </ul>
      </section>

      <section className="card-surface rounded-xl border border-line p-4">
        <h3 className="text-[14px] font-semibold text-ink">Registrar pagamento</h3>
        <p className="mb-3 text-[12px] text-ink-muted">
          {escolhidas.length
            ? `${escolhidas.length} sessão(ões) marcada(s), somando ${brl(soma)}${semValor ? ` (${semValor} sem valor: o que sobrar é dividido entre elas)` : ""}.`
            : "Marque as sessões acima. Nada é enviado ao paciente."}
        </p>
        <div className="grid gap-3 sm:grid-cols-4">
          <label><span className={rotulo}>Valor recebido</span><input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="150,00" className={campo} /></label>
          <label><span className={rotulo}>Como foi pago</span>
            <select value={forma} onChange={(e) => setForma(e.target.value)} className={campo}>{Object.entries(ROTULO_FORMA).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          </label>
          <label><span className={rotulo}>Para quem foi</span>
            <select value={via} onChange={(e) => setVia(e.target.value)} className={campo}>
              <option value="direto">Direto para mim</option>
              <option value="arlete">Para a Arlete (ela repassa)</option>
            </select>
          </label>
          <label><span className={rotulo}>Data do pagamento</span><input type="date" value={data} onChange={(e) => setData(e.target.value)} className={campo} /></label>
        </div>
        <input value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Observação (ex.: pago pelo filho, Black Friday)" className={`${campo} mt-3`} />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={botao} disabled={enviando || !escolhidas.length || !valor} onClick={() => enviar({ acao: "registrar", sessoes: marcadas, valor, forma, via, pago_em: data, observacao: obs }, "Pagamento registrado.")}>Registrar pagamento</button>
          {escolhidas.length > 0 && <button type="button" className={botao2} onClick={copiarCobranca}>Copiar texto de cobrança</button>}
          {escolhidas.length > 0 && adiantados.map(({ p, sobra }) => (
            <button key={p.id} type="button" className={botao2} disabled={enviando} onClick={() => enviar({ acao: "usar_credito", pagamento: p.id, sessoes: marcadas }, "Adiantamento usado nas sessões.")}>Usar adiantamento de {brl(sobra)}</button>
          ))}
        </div>
      </section>

      {pendentesArlete.length > 0 && (
        <section className="card-surface rounded-xl border border-line p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold text-ink">A Arlete ainda vai repassar</h3>
            <label className="flex items-center gap-2 text-[12px] text-ink-muted">Data do repasse<input type="date" value={dataRepasse} onChange={(e) => setDataRepasse(e.target.value)} className={`${campo} w-auto`} /></label>
          </div>
          <ul>
            {pendentesArlete.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 border-t border-line py-2 text-[13px]">
                <span className="flex-1 text-ink"><Sigilo>{p.nome ?? "Paciente"}</Sigilo> · pago em {dBR(p.pago_em)}</span>
                <span className="text-ink">{brl(p.valor)}</span>
                <button type="button" className={botao2} disabled={enviando} onClick={() => enviar({ acao: "repasse", pagamentos: [p.id], data: dataRepasse }, "Repasse anotado.")}>Recebi o repasse</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card-surface rounded-xl border border-line p-4">
        <h3 className="text-[14px] font-semibold text-ink">Pagamentos do período</h3>
        <ul>
          {doPeriodo.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 border-t border-line py-2 text-[13px]">
              <span className="w-[46px] font-mono text-ink-muted">{dBR(p.recebido_em ?? p.pago_em)}</span>
              <span className="min-w-[150px] flex-1 text-ink"><Sigilo>{p.nome ?? "Paciente"}</Sigilo>{p.observacao ? <span className="text-ink-faint"> · {p.observacao}</span> : null}</span>
              <span className="text-ink-muted">{ROTULO_FORMA[p.forma]}{p.via === "arlete" ? " (via Arlete)" : ""}</span>
              <span className="text-ink">{brl(p.valor)}</span>
              <button type="button" className="text-[12px] text-ink-faint hover:text-amber" disabled={enviando} onClick={() => window.confirm("Desfazer este pagamento? As sessões voltam para “a receber”.") && enviar({ acao: "desfazer", pagamento: p.id }, "Pagamento desfeito.")}>desfazer</button>
            </li>
          ))}
          {!doPeriodo.length && <li className="border-t border-line py-4 text-center text-[13px] text-ink-muted">Nenhum pagamento registrado neste período.</li>}
        </ul>
      </section>

      <section className="card-surface rounded-xl border border-line p-4">
        <h3 className="text-[14px] font-semibold text-ink">Despesas</h3>
        <p className="mb-3 text-[12px] text-ink-muted">Os anúncios que o painel já acompanha entram sozinhos. Lance aqui Uber, sala e material.</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <input type="date" aria-label="Data da despesa" value={desp.data} onChange={(e) => setDesp({ ...desp, data: e.target.value })} className={campo} />
          <select aria-label="Tipo de despesa" value={desp.categoria} onChange={(e) => setDesp({ ...desp, categoria: e.target.value })} className={campo}>{Object.entries(ROTULO_CATEGORIA).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
          <input aria-label="Descrição" placeholder="Descrição (ex.: Uber até a paciente)" value={desp.descricao} onChange={(e) => setDesp({ ...desp, descricao: e.target.value })} className={campo} />
          <input aria-label="Valor da despesa" inputMode="decimal" placeholder="Valor" value={desp.valor} onChange={(e) => setDesp({ ...desp, valor: e.target.value })} className={campo} />
        </div>
        <button type="button" className={`${botao} mt-3`} disabled={enviando || !desp.valor} onClick={() => enviar({ acao: "despesa", ...desp }, "Despesa lançada.")}>Lançar despesa</button>
        <ul className="mt-2">
          {despesas.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 border-t border-line py-2 text-[13px]">
              <span className="w-[46px] font-mono text-ink-muted">{dBR(d.data)}</span>
              <span className="flex-1 text-ink">{d.descricao || ROTULO_CATEGORIA[d.categoria]}</span>
              <span className="text-ink">{brl(d.valor)}</span>
              <button type="button" className="text-[12px] text-ink-faint hover:text-amber" disabled={enviando} onClick={() => window.confirm("Apagar esta despesa?") && enviar({ acao: "apagar_despesa", id: d.id }, "Despesa apagada.")}>apagar</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
