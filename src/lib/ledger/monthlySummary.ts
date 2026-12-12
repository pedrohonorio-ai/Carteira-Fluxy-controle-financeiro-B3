/**
 * Resumo mensal (Onda A, rodada 6): fatos determinísticos do mês +
 * pós-checagem CVM do texto gerado por IA. Funções puras, sem
 * Firebase/React.
 *
 * Desenho (validação Claude): a IA só REDIGE a partir dos fatos que
 * este módulo calcula — ela não calcula nada. `factsToText` é ao mesmo
 * tempo (a) os fatos enviados à IA e (b) a versão de fallback mostrada
 * ao usuário quando a IA falha ou o texto dela é barrado, então precisa
 * ser legível sozinho. `detectRecommendation` é a trava CVM de saída:
 * se o texto da IA recomendar compra/venda, ele é descartado e vale o
 * fallback factual.
 *
 * Cota: 1 resumo gerado por mês (`canGenerateSummary`), cache local dos
 * últimos 12 meses (`pruneSummaryCache`) — regenerar não é permitido
 * para não virar custo/abuso; o mês fechado não muda.
 */

import {
  allocationDeviation,
  ALLOCATION_CLASS_LABEL,
  type AllocationDeviation,
  type AllocationTargets,
  type ClassValues,
} from './goals';
import { EXEMPTION_LIMIT, monthTaxSummary } from './tax';
import type { DailySnapshot } from './performance';
import type { LedgerTransactionLike } from './positions';

export interface MonthlyDividendLike {
  symbol: string;
  amount: number;
  date: string; // YYYY-MM-DD (pagamento)
  type: 'DIVIDEND' | 'JCP' | 'RENDIMENTO';
  status: string; // PAID | ANNOUNCED | PREDICTED
}

export interface MonthlySummaryInput {
  month: string; // YYYY-MM (mês fechado que o resumo cobre)
  snapshots?: DailySnapshot[];
  transactions?: LedgerTransactionLike[];
  dividends?: MonthlyDividendLike[];
  assetTypes?: Record<string, 'STOCK' | 'FII'>;
  /** Valores por classe AGORA (metas são foto atual, não do fim do mês). */
  classValuesNow?: ClassValues | null;
  targets?: AllocationTargets | null;
}

export interface MonthlyFacts {
  month: string; // YYYY-MM
  patrimonio: {
    inicio: number;
    fim: number;
    variacaoReais: number;
    /** % sobre o início; null quando o início é ≤ 0. */
    variacaoPct: number | null;
    dataInicio: string; // YYYY-MM-DD do snapshot usado como início
    dataFim: string; // YYYY-MM-DD do snapshot usado como fim
    /** true = sem snapshot antes do mês; início é o 1º registro do mês. */
    parcial: boolean;
  } | null;
  proventos: {
    total: number;
    quantidade: number;
    porTipo: Record<'DIVIDEND' | 'JCP' | 'RENDIMENTO', number>;
  };
  operacoes: {
    compras: number;
    vendas: number;
    /** compras − vendas (aporte líquido do mês; negativo = retirada). */
    liquido: number;
    quantidadeCompras: number;
    quantidadeVendas: number;
  };
  /** Só classes com meta definida pelo usuário. */
  metas: AllocationDeviation[];
  isentometro: {
    vendasAcoes: number;
    limite: number; // 20000
    restante: number;
    isento: boolean;
    impostoEstimadoAcoes: number;
    impostoEstimadoFiis: number;
    dayTradeDetectado: boolean;
    incompleto: boolean;
  };
  avisos: string[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const finite = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) ? n : 0;
const dateOnly = (value: string): string => (value ?? '').slice(0, 10);
const isTrade = (t: LedgerTransactionLike) => !t.eventType || t.eventType === 'TRADE';

/** Último dia do mês 'YYYY-MM' como 'YYYY-MM-DD'. */
function monthEnd(month: string): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return `${month}-${String(lastDay).padStart(2, '0')}`;
}

export function buildMonthlyFacts(input: MonthlySummaryInput): MonthlyFacts {
  const { month } = input;
  const avisos: string[] = [];
  const monthStart = `${month}-01`;
  const end = monthEnd(month);

  // --- Patrimônio (snapshots diários) -----------------------------------
  const snapshots = [...(input.snapshots ?? [])]
    .filter((s) => s && typeof s.date === 'string' && Number.isFinite(s.total))
    .map((s) => ({ date: dateOnly(s.date), total: s.total }))
    .filter((s) => s.date <= end)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  let patrimonio: MonthlyFacts['patrimonio'] = null;
  if (snapshots.length === 0) {
    avisos.push(
      'Sem registro de patrimônio até o fim do mês — a variação do mês não pôde ser calculada.',
    );
  } else {
    const fimSnap = snapshots[snapshots.length - 1]!;
    const antes = snapshots.filter((s) => s.date < monthStart);
    let inicioSnap: { date: string; total: number };
    let parcial = false;
    if (antes.length > 0) {
      inicioSnap = antes[antes.length - 1]!;
    } else {
      // Sem snapshot antes do mês: o primeiro dentro do mês vira o
      // início e a variação cobre só parte do mês (rotulado parcial).
      inicioSnap = snapshots[0]!;
      parcial = true;
      avisos.push(
        'Registro parcial de patrimônio: não há snapshot anterior ao mês, ' +
          'então a variação parte do primeiro registro dentro do mês.',
      );
    }
    if (fimSnap.date < monthStart) {
      avisos.push(
        'Sem registro de patrimônio dentro do mês — usado o último registro anterior a ele.',
      );
    }
    const inicio = round2(inicioSnap.total);
    const fim = round2(fimSnap.total);
    patrimonio = {
      inicio,
      fim,
      variacaoReais: round2(fim - inicio),
      variacaoPct: inicio > 0 ? round2(((fim - inicio) / inicio) * 100) : null,
      dataInicio: inicioSnap.date,
      dataFim: fimSnap.date,
      parcial,
    };
  }

  // --- Proventos pagos no mês -------------------------------------------
  const porTipo: MonthlyFacts['proventos']['porTipo'] = {
    DIVIDEND: 0,
    JCP: 0,
    RENDIMENTO: 0,
  };
  let proventosTotal = 0;
  let proventosQtd = 0;
  for (const d of input.dividends ?? []) {
    if (d.status !== 'PAID') continue;
    if (dateOnly(d.date).slice(0, 7) !== month) continue;
    if (!(d.type in porTipo)) continue;
    const amount = finite(d.amount);
    porTipo[d.type] += amount;
    proventosTotal += amount;
    proventosQtd += 1;
  }
  porTipo.DIVIDEND = round2(porTipo.DIVIDEND);
  porTipo.JCP = round2(porTipo.JCP);
  porTipo.RENDIMENTO = round2(porTipo.RENDIMENTO);

  // --- Operações com dinheiro no mês ------------------------------------
  let compras = 0;
  let vendas = 0;
  let quantidadeCompras = 0;
  let quantidadeVendas = 0;
  for (const t of input.transactions ?? []) {
    if (!isTrade(t)) continue;
    if (dateOnly(t.date).slice(0, 7) !== month) continue;
    const value = finite(t.quantity) * finite(t.price) + finite(t.fees);
    if (t.type === 'BUY') {
      compras += value;
      quantidadeCompras += 1;
    } else if (t.type === 'SELL') {
      vendas += value;
      quantidadeVendas += 1;
    }
  }
  compras = round2(compras);
  vendas = round2(vendas);

  // --- Metas (foto atual contra a meta do próprio usuário) --------------
  const metas =
    input.classValuesNow && input.targets
      ? allocationDeviation(input.classValuesNow, input.targets).filter(
          (d) => d.pctAlvo != null,
        )
      : [];

  // --- Isentômetro / imposto estimado (tax.ts) ---------------------------
  const tax = monthTaxSummary(input.transactions ?? [], month, input.assetTypes ?? {});
  if (tax.incomplete) {
    avisos.push(
      'Há venda do mês sem custo conhecido no histórico — o imposto estimado pode estar incompleto.',
    );
  }
  if (tax.dayTrade.detected) {
    avisos.push(
      'Day trade detectado no mês: fica fora do cálculo simplificado (20%, sem isenção, cesta separada).',
    );
  }
  if (tax.unsupported.salesCount > 0) {
    avisos.push(
      `Vendas de ${tax.unsupported.symbols.join(', ')} ficaram fora do cálculo de imposto (ativo não suportado nesta estimativa).`,
    );
  }

  return {
    month,
    patrimonio,
    proventos: {
      total: round2(proventosTotal),
      quantidade: proventosQtd,
      porTipo,
    },
    operacoes: {
      compras,
      vendas,
      liquido: round2(compras - vendas),
      quantidadeCompras,
      quantidadeVendas,
    },
    metas,
    isentometro: {
      vendasAcoes: round2(tax.stocks.salesTotal),
      limite: EXEMPTION_LIMIT,
      restante: round2(tax.stocks.exemptionRemaining),
      isento: tax.stocks.exempt,
      impostoEstimadoAcoes: round2(tax.stocks.estimatedTax),
      impostoEstimadoFiis: round2(tax.fiis.estimatedTax),
      dayTradeDetectado: tax.dayTrade.detected,
      incompleto: tax.incomplete,
    },
    avisos,
  };
}

// ---------------------------------------------------------------------------
// Mês anterior / rótulo
// ---------------------------------------------------------------------------

/** '2026-12-11' → '2026-11'; janeiro → dezembro do ano anterior. */
export function previousMonth(todayIso: string): string {
  const year = Number(todayIso.slice(0, 4));
  const mon = Number(todayIso.slice(5, 7));
  const prev = new Date(Date.UTC(year, mon - 2, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
}

const MONTH_NAMES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

/** '2026-11' → 'novembro de 2026'. */
export function monthLabel(month: string): string {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month;
  return `${name} de ${month.slice(0, 4)}`;
}

// ---------------------------------------------------------------------------
// Fatos em texto (entrada da IA + fallback legível)
// ---------------------------------------------------------------------------

const brlFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});
const brl = (n: number): string => brlFmt.format(n);
const pct = (n: number): string =>
  `${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
const signedPct = (n: number): string => `${n > 0 ? '+' : ''}${pct(n)}`;
const brDate = (iso: string): string =>
  `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const plural = (n: number, singular: string, pluralForm: string): string =>
  `${n} ${n === 1 ? singular : pluralForm}`;

export function factsToText(facts: MonthlyFacts): string {
  const lines: string[] = [`Resumo de ${monthLabel(facts.month)}`];

  const p = facts.patrimonio;
  if (p) {
    const variacao =
      p.variacaoPct != null
        ? `${brl(p.variacaoReais)} (${signedPct(p.variacaoPct)})`
        : brl(p.variacaoReais);
    lines.push(
      `Patrimônio: começou em ${brl(p.inicio)} (registro de ${brDate(p.dataInicio)}) ` +
        `e terminou em ${brl(p.fim)} (registro de ${brDate(p.dataFim)}), ` +
        `variação de ${variacao}${p.parcial ? ' no período registrado (parcial)' : ''}.`,
    );
  } else {
    lines.push('Patrimônio: sem registros até o fim do mês para comparar a variação.');
  }

  const prov = facts.proventos;
  if (prov.quantidade > 0) {
    const parts: string[] = [];
    if (prov.porTipo.DIVIDEND !== 0) parts.push(`dividendos ${brl(prov.porTipo.DIVIDEND)}`);
    if (prov.porTipo.JCP !== 0) parts.push(`JCP ${brl(prov.porTipo.JCP)}`);
    if (prov.porTipo.RENDIMENTO !== 0) {
      parts.push(`rendimentos de FII ${brl(prov.porTipo.RENDIMENTO)}`);
    }
    lines.push(
      `Proventos recebidos: ${brl(prov.total)} em ${plural(prov.quantidade, 'pagamento', 'pagamentos')}` +
        (parts.length > 0 ? ` (${parts.join('; ')})` : '') +
        '.',
    );
  } else {
    lines.push('Proventos recebidos: nenhum pagamento registrado no mês.');
  }

  const op = facts.operacoes;
  if (op.quantidadeCompras + op.quantidadeVendas > 0) {
    lines.push(
      `Operações no mês: compras de ${brl(op.compras)} em ${plural(op.quantidadeCompras, 'operação', 'operações')}; ` +
        `vendas de ${brl(op.vendas)} em ${plural(op.quantidadeVendas, 'operação', 'operações')}; ` +
        `líquido (compras menos vendas) de ${brl(op.liquido)}.`,
    );
  } else {
    lines.push('Operações no mês: nenhuma compra ou venda registrada.');
  }

  if (facts.metas.length > 0) {
    lines.push('Suas metas por classe (foto atual):');
    for (const m of facts.metas) {
      const desvio =
        m.desvioPp == null || m.desvioPp === 0
          ? 'na sua meta'
          : `${pct(Math.abs(m.desvioPp))} ${m.desvioPp > 0 ? 'acima' : 'abaixo'} da sua meta`;
      lines.push(
        `- ${ALLOCATION_CLASS_LABEL[m.classe]}: ${pct(m.pctAtual)} do patrimônio, ` +
          `meta de ${pct(m.pctAlvo ?? 0)} (${desvio}).`,
      );
    }
  }

  const iso = facts.isentometro;
  if (iso.vendasAcoes > 0) {
    lines.push(
      `Isentômetro de ações: vendas de ações no mês somaram ${brl(iso.vendasAcoes)} ` +
        `de um limite de ${brl(iso.limite)}; restante de ${brl(iso.restante)}; ` +
        (iso.isento
          ? 'dentro da faixa de isenção neste cálculo.'
          : 'acima do limite de isenção neste cálculo.'),
    );
  } else {
    lines.push(
      `Isentômetro de ações: nenhuma venda de ações registrada no mês; ` +
        `limite de isenção de ${brl(iso.limite)} intacto neste cálculo.`,
    );
  }
  if (iso.impostoEstimadoAcoes > 0 || iso.impostoEstimadoFiis > 0) {
    lines.push(
      `Imposto estimado do mês: ações ${brl(iso.impostoEstimadoAcoes)}; ` +
        `FIIs ${brl(iso.impostoEstimadoFiis)} (estimativa, não é apuração).`,
    );
  }

  for (const aviso of facts.avisos) lines.push(`Aviso: ${aviso}`);

  lines.push(
    'Resumo de organização e estimativas a partir dos seus registros — ' +
      'não é recomendação de compra ou venda.',
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Trava CVM: pós-checagem do texto da IA
// ---------------------------------------------------------------------------

/**
 * Normaliza p/ casar padrões (minúsculas, sem acentos) mantendo o mapa
 * de índices p/ devolver o trecho do texto ORIGINAL.
 */
function normalizeWithMap(text: string): { normalized: string; map: number[] } {
  let normalized = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const decomposed = text[i]!.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const ch of decomposed.toLowerCase()) {
      normalized += ch;
      map.push(i);
    }
  }
  return { normalized, map };
}

const TICKER = '[a-z]{4}\\d{1,2}';
const NEAR = '[^.!?;\\n]{0,40}?'; // mesma oração, janela curta

const RECOMMENDATION_PATTERNS: RegExp[] = [
  // recomendo / recomendamos / recomendação de compra|venda (e afins)
  new RegExp(
    `\\b(recomendo|recomendamos|recomenda-se|recomendacao|recomendado|recomendada)\\b${NEAR}\\b(compra|venda|comprar|vender)\\b`,
    'g',
  ),
  // recomendo/sugiro/indico + ticker direto ("recomendo PETR4")
  new RegExp(
    `\\b(recomendo|recomendamos|sugiro|sugerimos|indico|indicamos)\\b[^.!?;\\n]{0,20}?\\b${TICKER}\\b`,
    'g',
  ),
  // imperativo dirigido a ativo: "Compre PETR4", "venda suas cotas",
  // "compre mais", "venda agora" — mas não o substantivo ("a venda de…")
  new RegExp(
    `\\b(compre|comprem|venda|vendam)\\s+(mais|agora|hoje|tudo|todas|todos|suas|seus|sua|seu|as|os|a|o|${TICKER}|cotas|acoes|papeis|posicao|fundos?)\\b`,
    'g',
  ),
  // deve/deveria/considere/vale a pena/sugiro/indicamos/hora de… + comprar/vender
  new RegExp(
    `\\b(deve|deveria|considere|considerar|vale a pena|sugiro|sugerimos|sugere|indicamos|indico|hora de|momento de|momento ideal|pense em|avalie)\\b${NEAR}\\b(comprar|vender|compra|venda|aumentar|reduzir|diminuir)\\b`,
    'g',
  ),
  // "comprar agora vale a pena" (ordem invertida)
  /\b(comprar|vender)\b[^.!?;\n]{0,25}?\bvale a pena\b/g,
  // preço-alvo
  /\bpreco[-\s]alvo\b/g,
  // oportunidade de compra
  new RegExp(`\\boportunidade\\b[^.!?;\\n]{0,20}?\\b(compra|comprar)\\b`, 'g'),
  // aumente/reduza/diminua a posição/exposição
  new RegExp(
    `\\b(aumente|aumentar|reduza|reduzir|diminua|diminuir|eleve|baixe)\\b[^.!?;\\n]{0,30}?\\b(posicao|exposicao|participacao|alocacao)\\b`,
    'g',
  ),
  // invista em / invista agora (imperativo; "investiu/investimento" não)
  /\binvista(m)?\b/g,
  // mantenha a posição/cotas; continue comprando; evite/pare de comprar
  new RegExp(
    `\\b(mantenha|manter|segure)\\b[^.!?;\\n]{0,30}?\\b(posicao|cotas|acoes|papeis)\\b`,
    'g',
  ),
  /\b(continue|continuar)\s+(comprando|aportando|vendendo)\b/g,
  /\b(evite|pare de)\s+(comprar|vender)\b/g,
  // aproveite (para) comprar/vender; não venda/compre (imperativo negado
  // também é conselho — a negação faz parte do casamento, não o suprime)
  /\baproveite\b[^.!?;\n]{0,20}?\b(comprar|vender|compra|venda)\b/g,
  /\bnao\s+(venda|vendam|compre|comprem)\b/g,
  // realize lucros; zere/encerre/dobre a posição
  /\brealize(m)?\s+(o\s+)?lucros?\b/g,
  new RegExp(
    `\\b(zere|encerre|dobre|saia de|entre em)\\b[^.!?;\\n]{0,25}?\\b(posicao|${TICKER})\\b`,
    'g',
  ),
  // previsão de preço: vai/deve subir/cair/valorizar/desvalorizar
  /\b(vai|vao|deve|devem|devera|tende a)\s+(subir|cair|valorizar|desvalorizar|disparar|despencar)\b/g,
  // preço justo / está barato ou caro (opinião de valor, não fato)
  /\bpreco\s+justo\b/g,
  /\b(esta|parece|ficou)\s+(barato|caro|barata|cara)\b/g,
];

/**
 * Pós-checagem CVM do texto gerado: retorna o trecho detectado (do texto
 * original) ou null se nada casar. Linguagem factual não casa ("vendas
 * de ações somaram…", "você comprou", "total vendido", "continua
 * isento", "acima da sua meta") e negação na mesma oração suprime o
 * casamento ("não é recomendação de compra ou venda").
 */
export function detectRecommendation(text: string): string | null {
  if (!text) return null;
  const { normalized, map } = normalizeWithMap(text);

  for (const pattern of RECOMMENDATION_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(normalized)) !== null) {
      const start = match.index;
      // Negação antes do trecho, na mesma oração (delimitada por
      // pontuação, vírgula ou dois-pontos) e perto dele, suprime.
      const clauseStart = Math.max(
        normalized.lastIndexOf('.', start - 1),
        normalized.lastIndexOf('!', start - 1),
        normalized.lastIndexOf('?', start - 1),
        normalized.lastIndexOf(';', start - 1),
        normalized.lastIndexOf('\n', start - 1),
        normalized.lastIndexOf(',', start - 1),
        normalized.lastIndexOf(':', start - 1),
      );
      const before = normalized.slice(Math.max(clauseStart + 1, start - 40), start);
      if (/\b(nao|nunca|jamais)\b/.test(before)) continue;
      const origStart = map[start] ?? start;
      const origEnd = (map[start + match[0].length - 1] ?? start) + 1;
      return text.slice(origStart, origEnd);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cache / cota (1 resumo por mês, últimos 12 meses)
// ---------------------------------------------------------------------------

export interface CachedMonthlySummary {
  texto: string;
  fonte: 'ia' | 'fatos';
  geradoEm: string; // ISO
}

export type MonthlySummaryCache = Record<string, CachedMonthlySummary>;

/** Mantém só os `keep` meses mais recentes (chave YYYY-MM ordena). */
export function pruneSummaryCache(
  cache: MonthlySummaryCache,
  keep = 12,
): MonthlySummaryCache {
  if (keep <= 0) return {};
  const keys = Object.keys(cache).sort();
  const kept = keys.slice(-keep);
  const out: MonthlySummaryCache = {};
  for (const key of kept) out[key] = cache[key]!;
  return out;
}

/** Cota 1/mês: já existe resumo do mês → não gera outro. */
export function canGenerateSummary(
  cache: MonthlySummaryCache | null | undefined,
  month: string,
): boolean {
  return !(cache && cache[month]);
}
