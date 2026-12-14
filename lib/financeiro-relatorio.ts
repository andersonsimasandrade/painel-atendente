// Relatório do financeiro em PDF e planilha (CSV). Com "nomes = false" os pacientes não aparecem, para levar ao
// controle financeiro pessoal.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { ROTULO_FORMA, ROTULO_SITUACAO, brl, diaSP, rotuloLocal, situacao, type Pagamento, type Sessao } from "./financeiro-regra";
import type { Financeiro } from "./financeiro";

const dBR = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export interface LinhaRelatorio {
  data: string;
  paciente: string;
  local: string;
  valor: number | null;
  situacao: string;
  forma: string;
  recebidoEm: string;
}

/** Atendimentos realizados no período (e os que já foram pagos adiantado dentro dele). */
export function linhasDoPeriodo(f: Financeiro, de: string, ate: string, nomes: boolean): LinhaRelatorio[] {
  const porId = new Map<string, Pagamento>(f.pagamentos.map((p) => [p.id, p]));
  return f.sessoes
    .filter((s: Sessao) => s.status === "compareceu" && diaSP(s.data_hora) >= de && diaSP(s.data_hora) <= ate)
    .sort((a, b) => a.data_hora.localeCompare(b.data_hora))
    .map((s) => {
      const p = s.pagamento_id ? porId.get(s.pagamento_id) : undefined;
      return {
        data: dBR(diaSP(s.data_hora)),
        paciente: nomes ? s.nome : "",
        local: rotuloLocal(s.local),
        valor: s.valor,
        situacao: ROTULO_SITUACAO[situacao(s, p)],
        forma: p ? (p.via === "arlete" ? `${ROTULO_FORMA[p.forma]} (via Arlete)` : ROTULO_FORMA[p.forma]) : "",
        recebidoEm: p?.recebido_em ? dBR(p.recebido_em) : "",
      };
    });
}

export function csvFinanceiro(f: Financeiro, de: string, ate: string, nomes: boolean): string {
  // Célula que começa com = + - @ vira fórmula no Excel: o apóstrofo impede.
  const c = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  const num = (v: number | null) => (v === null ? "" : v.toFixed(2).replace(".", ","));
  const cab = ["Data", "Tipo", ...(nomes ? ["Paciente"] : []), "Origem", "Valor", "Situação", "Forma", "Recebido em"];
  const linhas = [cab.map(c).join(";")];
  for (const l of linhasDoPeriodo(f, de, ate, nomes)) linhas.push([l.data, "Sessão", ...(nomes ? [l.paciente] : []), l.local, num(l.valor), l.situacao, l.forma, l.recebidoEm].map(c).join(";"));
  for (const d of f.despesas) linhas.push([dBR(d.data), "Despesa", ...(nomes ? [""] : []), d.descricao ?? d.categoria, num(d.valor), "", "", ""].map(c).join(";"));
  const ads = [["Anúncios Meta", f.resumo.anunciosMeta], ["Anúncios Google", f.resumo.anunciosGoogle]] as const;
  for (const [n, v] of ads) if (v) linhas.push([`${dBR(de)} a ${dBR(ate)}`, "Despesa", ...(nomes ? [""] : []), n, num(v), "", "", ""].map(c).join(";"));
  return "﻿" + linhas.join("\r\n") + "\r\n";
}

export async function pdfFinanceiro(f: Financeiro, de: string, ate: string, nomes: boolean): Promise<Uint8Array> {
  const ESCURO = rgb(0.208, 0.278, 0.275);
  const MUDO = rgb(0.369, 0.451, 0.443);
  const VERDE = rgb(0.06, 0.44, 0.38);
  const LINHA = rgb(0.82, 0.86, 0.85);
  const doc = await PDFDocument.create();
  doc.setTitle(`Financeiro da fisioterapia ${dBR(de)} a ${dBR(ate)}`);
  const fn = await doc.embedFont(StandardFonts.Helvetica);
  const fb = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28;
  const M = 44;
  let page: PDFPage = doc.addPage([W, 841.89]);
  let y = 795;

  const limpa = (font: PDFFont, t: string) =>
    [...t]
      .map((ch) => {
        try {
          font.encodeText(ch);
          return ch;
        } catch {
          return ch === " " || ch === " " ? " " : "";
        }
      })
      .join("");
  const cabe = (font: PDFFont, size: number, t: string, larg: number) => {
    let s = limpa(font, t);
    while (s.length > 1 && font.widthOfTextAtSize(s, size) > larg) s = s.slice(0, -1);
    return s;
  };
  const escreve = (t: string, x: number, size = 10, font = fn, cor = ESCURO) => page.drawText(limpa(font, t), { x, y, size, font, color: cor });
  const direita = (t: string, xFim: number, size = 10, font = fn, cor = ESCURO) => page.drawText(limpa(font, t), { x: xFim - font.widthOfTextAtSize(limpa(font, t), size), y, size, font, color: cor });
  const desce = (n: number) => {
    y -= n;
    if (y < 56) {
      page = doc.addPage([W, 841.89]);
      y = 795;
    }
  };
  const titulo = (t: string) => {
    desce(26);
    escreve(t, M, 12, fb, VERDE);
    desce(6);
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: LINHA });
    desce(14);
  };
  const par = (rotulo: string, valor: string, forte = false) => {
    escreve(rotulo, M, 10.5, forte ? fb : fn);
    direita(valor, W - M, 10.5, forte ? fb : fn);
    desce(16);
  };

  const r = f.resumo;
  escreve("Financeiro da fisioterapia", M, 18, fb);
  desce(18);
  escreve(`Anderson Andrade · ${dBR(de)} a ${dBR(ate)}`, M, 10.5, fn, MUDO);

  titulo("Resumo");
  par("Atendimentos realizados", String(r.atendimentos));
  par("Valor dos atendimentos", brl(r.valorAtendido));
  par("Recebido no período", brl(r.recebido), true);
  par("A receber (sessões do período)", brl(r.aReceber));
  if (r.aReceberAntes) par("A receber de períodos anteriores", brl(r.aReceberAntes));
  if (r.comArlete) par("Com a Arlete, a repassar", brl(r.comArlete));
  if (r.creditos) par("Pago adiantado, sem sessão ainda", brl(r.creditos));
  par("Despesas", brl(r.despesas));
  par("Resultado (recebido menos despesas)", brl(r.resultado), true);
  if (r.semValor) {
    escreve(`Atenção: ${r.semValor} atendimento(s) sem valor registrado não entram nas somas.`, M, 9, fn, MUDO);
    desce(12);
  }

  if (r.porLocal.length) {
    titulo("De onde veio (atendimentos por local)");
    for (const l of r.porLocal) par(`${l.local} · ${l.qtd} sessão(ões)`, brl(l.valor));
  }
  if (r.porForma.length) {
    titulo("Como o dinheiro chegou");
    for (const l of r.porForma) par(l.forma, brl(l.valor));
  }
  if (r.porCategoria.length) {
    titulo("Despesas por tipo");
    for (const l of r.porCategoria) par(l.categoria, brl(l.valor));
  }

  const linhas = linhasDoPeriodo(f, de, ate, nomes);
  if (linhas.length) {
    titulo("Atendimentos");
    const xLocal = nomes ? 250 : 130;
    const xValor = 400;
    const cabecalho = () => {
      escreve("Data", M, 8.5, fb, MUDO);
      if (nomes) escreve("Paciente", 108, 8.5, fb, MUDO);
      escreve("Local", xLocal, 8.5, fb, MUDO);
      direita("Valor", xValor, 8.5, fb, MUDO);
      escreve("Situação", 412, 8.5, fb, MUDO);
      escreve("Recebido em", 492, 8.5, fb, MUDO);
      desce(13);
    };
    cabecalho();
    for (const l of linhas) {
      if (y < 70) {
        page = doc.addPage([W, 841.89]);
        y = 795;
        cabecalho();
      }
      escreve(l.data, M, 9);
      if (nomes) escreve(cabe(fn, 9, l.paciente, 136), 108, 9);
      escreve(cabe(fn, 9, l.local, 100), xLocal, 9);
      direita(l.valor === null ? "-" : brl(l.valor), xValor, 9);
      escreve(cabe(fn, 9, l.situacao, 76), 412, 9);
      escreve(l.recebidoEm, 492, 9);
      desce(13);
    }
  }
  return doc.save();
}
