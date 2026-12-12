/**
 * Salário de dividendos (Onda A, rodada 2): fluxo de proventos por data
 * de pagamento, calculado sobre a posição na data-com.
 *
 * Fato × estimativa, sempre separados:
 * - "recebido" (pagamento até hoje) e "anunciado" (pagamento futuro já
 *   declarado pela empresa/fundo) são fatos — o valor é valor por cota ×
 *   quantidade detida na data-com, a partir das transações do usuário.
 * - Provento importado do extrato oficial da B3 entra pelo total que a
 *   B3 registrou (fato, sem recalcular) e vence o mesmo provento vindo
 *   da brapi na deduplicação.
 * - A projeção de 12 meses é ESTIMATIVA rotulada: repete, para cada mês
 *   futuro, o valor por cota pago no mesmo mês do ano anterior × posição
 *   atual. Não é promessa nem recomendação de compra/venda (trava CVM).
 *
 * Limitação conhecida: valor por cota histórico anterior a um
 * desdobramento, multiplicado pela posição atual (já desdobrada), pode
 * superestimar a projeção. Por isso ela é estimativa, nunca fato.
 */

import { hasUnknownCostBasis, OPENING_IMPORT_KEY_PREFIX } from './positions';

export interface IncomeTransactionLike {
  symbol: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  date: string; // YYYY-MM-DD ou ISO
  source?: string;
  importKey?: string;
  /** false = abertura pelo fechamento, sem custo real (base incompleta). */
  costBasisKnown?: boolean;
}

export interface IncomeDividendLike {
  id?: string;
  symbol: string;
  /** Total registrado (extrato B3/manual). Na brapi é derivado — não usar. */
  amount: number;
  amountPerShare: number;
  quantity?: number;
  date: string; // pagamento, YYYY-MM-DD ou ISO
  dataCom?: string | null;
  type: string; // DIVIDEND | JCP | RENDIMENTO
  status: string; // PAID | ANNOUNCED | PREDICTED
  source?: string; // b3-* | brapi | manual | undefined (legado = brapi)
}

export type IncomeKind = 'recebido' | 'anunciado';
export type IncomeOrigin = 'b3' | 'brapi' | 'manual';

export interface IncomeEvent {
  id?: string;
  symbol: string;
  type: string;
  paymentDate: string; // YYYY-MM-DD
  dataCom: string | null;
  amountPerShare: number;
  /** Quantidade que gerou o valor (na data-com, ou a do extrato). */
  quantityAtRecord: number;
  total: number;
  kind: IncomeKind;
  origin: IncomeOrigin;
  /** 'fato' = pago/anunciado declarado; 'estimativa' = previsto (PREDICTED). */
  certainty: 'fato' | 'estimativa';
}

function dateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1]! : null;
}

function originOf(d: IncomeDividendLike): IncomeOrigin {
  if (d.source?.startsWith('b3')) return 'b3';
  if (d.source === 'manual') return 'manual';
  return 'brapi';
}

// ---------------------------------------------------------------------------
// Total do provento, dedup B3 × brapi e base completa/incompleta
// (correção 2026-12-12: `amount` JÁ é o total recebido/a receber —
// multiplicar por quantidade de novo inflava os ativos com posição e
// zerava os tickers sem asset; ver auditoria-funcoes-2026-12-12.md)
// ---------------------------------------------------------------------------

/** Status que significam dinheiro já recebido (brapi/B3/manual). */
export const RECEIVED_DIVIDEND_STATUSES = new Set(['PAID', 'RECEIVED']);
/** Status de provento declarado com pagamento futuro (a brapi produz ANNOUNCED). */
export const ANNOUNCED_DIVIDEND_STATUSES = new Set(['ANNOUNCED', 'PREDICTED']);

export function isReceivedStatus(status: string): boolean {
  return RECEIVED_DIVIDEND_STATUSES.has(status);
}

export function isAnnouncedStatus(status: string): boolean {
  return ANNOUNCED_DIVIDEND_STATUSES.has(status);
}

export interface DividendTotalLike {
  amount: number;
  amountPerShare?: number;
  quantity?: number;
}

/**
 * Total do provento em R$. `amount` já é o total — NUNCA multiplicar
 * pela quantidade de novo. Só quando `amount` falta/é zero (registro
 * legado só com valor por cota) deriva de valor por cota × quantidade
 * DO REGISTRO (não a posição atual).
 */
export function dividendTotal(d: DividendTotalLike): number {
  if (Number.isFinite(d.amount) && d.amount > 0) return d.amount;
  const perShare = d.amountPerShare ?? 0;
  const qty = d.quantity ?? 0;
  const derived = perShare * qty;
  return Number.isFinite(derived) && derived > 0 ? derived : 0;
}

/** Percentual com guarda: denominador zero/negativo/não-finito → null (mostrar "—"). */
export function safePercent(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  const pct = (numerator / denominator) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export interface DedupableDividend extends DividendTotalLike {
  symbol: string;
  date: string;
  type?: string;
  status?: string;
  source?: string;
  importKey?: string;
}

/**
 * Deduplica a MESMA provento vindo de duas fontes (extrato B3 × sync
 * brapi, manual × brapi): mesmo ticker + tipo + data de pagamento.
 * - Origens diferentes = mesmo evento (o total da brapi é derivado da
 *   posição no sync e pode diferir do total real da B3) — vence a
 *   origem mais confiável: B3 > manual > brapi.
 * - Mesma origem e mesmo valor (ticker+tipo+data+valor) = duplicado.
 * - Mesma origem e valores diferentes = parcelas distintas, mantém.
 * (dedup.ts cobre importação arquivo × já gravado; isto é a lista já
 * gravada sendo somada — XIRR, cards, resumo.)
 */
export function dedupeDividends<T extends DedupableDividend>(dividends: T[]): T[] {
  const priority: Record<IncomeOrigin, number> = { b3: 3, manual: 2, brapi: 1 };
  const kept: T[] = [];
  for (const d of dividends) {
    const day = dateOnly(d.date);
    if (!day) continue;
    const symbol = d.symbol.toUpperCase();
    const type = d.type ?? '';
    const total = dividendTotal(d);
    const idx = kept.findIndex((k) => {
      if (k.symbol.toUpperCase() !== symbol || (k.type ?? '') !== type) return false;
      if (dateOnly(k.date) !== day) return false;
      if (d.importKey && k.importKey === d.importKey) return true;
      if (originOf(k as IncomeDividendLike) !== originOf(d as IncomeDividendLike)) return true;
      return Math.abs(dividendTotal(k) - total) <= 0.01;
    });
    if (idx === -1) {
      kept.push(d);
    } else if (
      priority[originOf(d as IncomeDividendLike)] >
      priority[originOf(kept[idx] as IncomeDividendLike)]
    ) {
      kept[idx] = d;
    }
  }
  return kept;
}

export interface DividendWindow {
  /** YYYY-MM-DD inclusive. */
  from?: string;
  /** YYYY-MM-DD inclusive. */
  to?: string;
}

function sumDividendsByStatus<T extends DedupableDividend & { status: string }>(
  dividends: T[],
  statuses: Set<string>,
  window: DividendWindow = {},
): number {
  return dedupeDividends(dividends.filter((d) => statuses.has(d.status))).reduce((acc, d) => {
    const day = dateOnly(d.date);
    if (!day) return acc;
    if (window.from && day < window.from) return acc;
    if (window.to && day > window.to) return acc;
    return acc + dividendTotal(d);
  }, 0);
}

/**
 * Dividendos RECEBIDOS (PAID/RECEIVED) = soma do `amount` (total) de
 * cada provento, deduplicado. Ticker sem asset/posição atual conta
 * igual — o dinheiro foi recebido; quem sinaliza base incompleta é
 * assessDividendBase, não zerar a soma.
 */
export function sumReceivedDividends<T extends DedupableDividend & { status: string }>(
  dividends: T[],
  window: DividendWindow = {},
): number {
  return sumDividendsByStatus(dividends, RECEIVED_DIVIDEND_STATUSES, window);
}

/** Proventos anunciados a receber (ANNOUNCED/PREDICTED), soma do total. */
export function sumAnnouncedDividends<T extends DedupableDividend & { status: string }>(
  dividends: T[],
  window: DividendWindow = {},
): number {
  return sumDividendsByStatus(dividends, ANNOUNCED_DIVIDEND_STATUSES, window);
}

export interface DividendBaseAssessment {
  /** false = número derivado (XIRR/YoC/DY/projeção) seria enganoso. */
  complete: boolean;
  reasons: string[];
  /** Tickers com provento recebido e nenhuma transação registrada. */
  orphanSymbols: string[];
  firstReceivedDate: string | null;
  firstTransactionDate: string | null;
  /** Meses de cobertura do histórico (transações ou proventos), teto 12. */
  historyMonths: number;
  hasFull12MonthHistory: boolean;
  /** Aviso pronto p/ UI quando incompleto ou histórico < 12 meses. */
  warning: string | null;
  /** Tickers com abertura pelo consolidado (posição provada pela B3). */
  openingSymbols: string[];
  /** Data da abertura mais antiga (YYYY-MM-DD), null sem abertura. */
  openingDate: string | null;
  /**
   * true = custo de referência é o fechamento do consolidado (não o PM
   * real): %/yield medem DESDE A ABERTURA — calculam, rotulados, em
   * vez de suprimidos como "base incompleta" (leitura real 12/12).
   */
  referenceBasis: boolean;
}

/**
 * Meses-calendário cobertos de `fromDay` até `toDay`, inclusive
 * (nov→dez = 2, jan→dez do mesmo ano = 12). É a cobertura da janela
 * "últimos 12 meses" (mês atual + 11 anteriores): histórico que começa
 * no mês inicial da janela ou antes cobre a janela inteira.
 */
function calendarMonthsCovered(fromDay: string, toDay: string): number {
  const [fy, fm] = fromDay.split('-').map(Number);
  const [ty, tm] = toDay.split('-').map(Number);
  return Math.max(0, (ty! - fy!) * 12 + (tm! - fm!) + 1);
}

/**
 * Proventos recebidos DO USUÁRIO: deduplicados, sem o histórico de
 * mercado da brapi de quando ele não detinha o ativo na data-com
 * (esse amount foi derivado no sync com a posição atual e não foi
 * recebido). Extrato B3/manual entra sempre pelo total registrado,
 * mesmo de ticker sem asset — o dinheiro entrou.
 */
export function filterUserReceivedDividends<
  T extends DedupableDividend & { status: string; dataCom?: string | null },
>(dividends: T[], transactions: IncomeTransactionLike[]): T[] {
  return dedupeDividends(dividends.filter((d) => isReceivedStatus(d.status))).filter((d) => {
    if (originOf(d as IncomeDividendLike) !== 'brapi') return true;
    const recordDay = dateOnly(d.dataCom) ?? dateOnly(d.date);
    if (!recordDay) return false;
    return positionAt(transactions, d.symbol, recordDay) > 0;
  });
}

/**
 * A base de cálculo está completa? Incompleta quando há provento
 * recebido de ticker sem nenhuma transação registrada (posição real
 * maior que a importada), provento anterior à primeira compra do
 * ticker, ou proventos sem nenhuma transação. Nesses casos XIRR/YoC
 * dividem provento da carteira real por aporte parcial (ex.: +52%) —
 * a UI deve mostrar o aviso em vez do número.
 */
export function assessDividendBase(input: {
  dividends: Array<DedupableDividend & { status: string; dataCom?: string | null }>;
  transactions: IncomeTransactionLike[];
  today: string;
}): DividendBaseAssessment {
  const todayDay = dateOnly(input.today) ?? input.today;
  const received = dedupeDividends(
    input.dividends.filter((d) => isReceivedStatus(d.status)),
  );
  const txDaysBySymbol = new Map<string, string[]>();
  let firstTransactionDate: string | null = null;
  for (const t of input.transactions) {
    const day = dateOnly(t.date);
    if (!day) continue;
    const symbol = t.symbol.toUpperCase();
    const list = txDaysBySymbol.get(symbol) ?? [];
    list.push(day);
    txDaysBySymbol.set(symbol, list);
    if (!firstTransactionDate || day < firstTransactionDate) firstTransactionDate = day;
  }

  // Abertura pelo consolidado prova que a posição já existia: provento
  // anterior à 1ª compra registrada (mas da posição do consolidado)
  // NÃO é órfão nem torna a base incompleta.
  const openingSymbols = new Set<string>();
  let openingDate: string | null = null;
  for (const t of input.transactions) {
    if (typeof t.importKey === 'string' && t.importKey.startsWith(OPENING_IMPORT_KEY_PREFIX)) {
      openingSymbols.add(t.symbol.toUpperCase());
      const day = dateOnly(t.date);
      if (day && (!openingDate || day < openingDate)) openingDate = day;
    }
  }

  const orphanSymbols = new Set<string>();
  const beforeFirstBuy = new Set<string>();
  let firstReceivedDate: string | null = null;
  for (const d of received) {
    const day = dateOnly(d.date);
    if (!day) continue;
    if (!firstReceivedDate || day < firstReceivedDate) firstReceivedDate = day;
    // Só extrato B3/manual prova recebimento real sem posição: provento
    // brapi anterior à compra é histórico de mercado trazido pelo sync,
    // não dinheiro recebido — não torna a base incompleta (e é excluído
    // das somas do usuário por filterUserReceivedDividends).
    if (originOf(d as IncomeDividendLike) === 'brapi') continue;
    const symbol = d.symbol.toUpperCase();
    if (openingSymbols.has(symbol)) continue;
    const txDays = txDaysBySymbol.get(symbol);
    if (!txDays || txDays.length === 0) {
      orphanSymbols.add(symbol);
      continue;
    }
    const firstTx = [...txDays].sort()[0]!;
    const recordDay = dateOnly(d.dataCom) ?? day;
    if (recordDay < firstTx) beforeFirstBuy.add(symbol);
  }

  // Abertura sem custo real (fechamento do consolidado ou legada sem
  // flag): o PM é referência, não aporte — YoC/XIRR/DY derivados dele
  // seriam enganosos mesmo com a posição completa e 12 meses.
  const unknownCostSymbols = new Set<string>();
  const referenceCostSymbols = new Set<string>();
  for (const t of input.transactions) {
    if (t.type === 'BUY' && hasUnknownCostBasis(t)) {
      const symbol = t.symbol.toUpperCase();
      // Abertura do consolidado pelo fechamento = base de REFERÊNCIA
      // válida (valor da posição na abertura): %/yield calculam desde
      // a abertura, rotulados — não suprimir. Sem custo real FORA da
      // abertura continua base incompleta.
      if (openingSymbols.has(symbol)) referenceCostSymbols.add(symbol);
      else unknownCostSymbols.add(symbol);
    }
  }
  const referenceBasis = referenceCostSymbols.size > 0;

  const reasons: string[] = [];
  if (unknownCostSymbols.size > 0) {
    reasons.push(
      `abertura sem custo real (preço de fechamento) de ${[...unknownCostSymbols].sort().join(', ')} — informe o preço médio real`,
    );
  }
  if (orphanSymbols.size > 0) {
    reasons.push(
      `proventos recebidos de ${[...orphanSymbols].sort().join(', ')} sem posição/transações registradas`,
    );
  }
  if (beforeFirstBuy.size > 0) {
    reasons.push(
      `provento anterior à primeira compra registrada de ${[...beforeFirstBuy].sort().join(', ')}`,
    );
  }

  const coverageStart =
    [firstTransactionDate, firstReceivedDate]
      .filter((d): d is string => d != null)
      .sort()[0] ?? null;
  const covered = coverageStart ? calendarMonthsCovered(coverageStart, todayDay) : 0;
  const hasFull12MonthHistory = coverageStart != null && covered >= 12;
  const historyMonths = Math.min(12, covered);

  const complete = reasons.length === 0;
  let warning: string | null = null;
  if (!complete) {
    warning =
      `Base incompleta — importe a posição completa/informe o custo real (${reasons.join('; ')}). ` +
      'Rentabilidade e yield não são mostrados porque dividiriam proventos da carteira real por aportes parciais ou por preço de fechamento.';
  } else {
    const parts: string[] = [];
    if (referenceBasis) {
      parts.push(
        `Base de referência: abertura do consolidado${openingDate ? ` de ${openingDate.split('-').reverse().join('/')}` : ''} pelo preço de fechamento — lucro %, yield e rentabilidade medem desde a abertura, não desde a compra original. Informe o preço médio real da corretora para medir desde a compra.`,
      );
    }
    if (coverageStart && !hasFull12MonthHistory) {
      parts.push(
        `Histórico de apenas ${historyMonths} ${historyMonths === 1 ? 'mês' : 'meses'} (< 12): ` +
          'média mensal e projeção ainda não representam um ano completo.',
      );
    }
    warning = parts.length > 0 ? parts.join(' ') : null;
  }

  return {
    complete,
    reasons,
    orphanSymbols: [...orphanSymbols].sort(),
    firstReceivedDate,
    firstTransactionDate,
    historyMonths,
    hasFull12MonthHistory,
    warning,
    openingSymbols: [...openingSymbols].sort(),
    openingDate,
    referenceBasis,
  };
}

export interface YieldOnCostResult {
  /** YoC % (recebido 12m ÷ custo); null = não mostrar número. */
  pct: number | null;
  received12m: number;
  complete: boolean;
  warning: string | null;
}

/**
 * Janela dos últimos 12 meses (inclusive): de (hoje − 1 ano + 1 dia) até
 * hoje. Incluir o mesmo dia do ano anterior contaria 366 dias e dobraria
 * o provento anual pago sempre na mesma data.
 */
export function last12MonthsWindow(today: string): { from: string; to: string } {
  const to = dateOnly(today) ?? today;
  const [y, m, d] = to.split('-').map(Number);
  const fromDate = new Date(Date.UTC(y! - 1, m! - 1, d!) + 86_400_000);
  return { from: fromDate.toISOString().slice(0, 10), to };
}

/**
 * Yield on Cost honesto: recebido nos últimos 12 meses ÷ custo atual.
 * Sem base completa, sem 12 meses de histórico ou com custo zero,
 * devolve pct null + aviso — nunca 52% de base parcial nem Infinity.
 */
export function yieldOnCost(input: {
  dividends: Array<DedupableDividend & { status: string; dataCom?: string | null }>;
  transactions: IncomeTransactionLike[];
  totalCost: number;
  today: string;
  symbol?: string;
}): YieldOnCostResult {
  const todayDay = dateOnly(input.today) ?? input.today;
  const wanted = input.symbol?.toUpperCase();
  const dividends = wanted
    ? input.dividends.filter((d) => d.symbol.toUpperCase() === wanted)
    : input.dividends;
  const transactions = wanted
    ? input.transactions.filter((t) => t.symbol.toUpperCase() === wanted)
    : input.transactions;
  const { from } = last12MonthsWindow(todayDay);
  const received12m = filterUserReceivedDividends(dividends, transactions).reduce(
    (acc, d) => {
      const day = dateOnly(d.date);
      return day && day >= from && day <= todayDay ? acc + dividendTotal(d) : acc;
    },
    0,
  );
  const base = assessDividendBase({ dividends, transactions, today: todayDay });
  if (!base.complete) {
    return { pct: null, received12m, complete: false, warning: base.warning };
  }
  const pct = safePercent(received12m, input.totalCost);
  return {
    pct,
    received12m,
    complete: pct != null && base.hasFull12MonthHistory,
    warning:
      pct == null
        ? 'Custo zero ou sem posição: yield on cost não se aplica.'
        : !base.hasFull12MonthHistory
          ? `Yield do período registrado (${base.historyMonths} ${base.historyMonths === 1 ? 'mês' : 'meses'}${base.openingDate ? ', desde a abertura' : ''}), não anualizado.`
          : base.referenceBasis
            ? 'Sobre o valor de abertura do consolidado (fechamento), não sobre o custo real de compra.'
            : null,
  };
}

export interface DividendYieldResult {
  /** DY % (proventos por cota 12m ÷ preço atual); null = não mostrar. */
  pct: number | null;
  perShare12m: number;
  complete: boolean;
  warning: string | null;
}

/**
 * Dividend Yield honesto de um ativo: soma do valor por cota pago nos
 * últimos 12 meses (deduplicado B3 × brapi, só status recebido) ÷ preço
 * atual. Sem base completa (posição parcial, abertura sem custo real),
 * sem 12 meses de histórico ou com preço zero, devolve null + aviso —
 * tratar 1 mês de proventos como ano subestimava o DY em silêncio.
 */
export function dividendYield12m(input: {
  dividends: Array<DedupableDividend & { status: string; dataCom?: string | null }>;
  transactions: IncomeTransactionLike[];
  currentPrice: number;
  today: string;
  symbol?: string;
}): DividendYieldResult {
  const todayDay = dateOnly(input.today) ?? input.today;
  const wanted = input.symbol?.toUpperCase();
  const dividends = wanted
    ? input.dividends.filter((d) => d.symbol.toUpperCase() === wanted)
    : input.dividends;
  const transactions = wanted
    ? input.transactions.filter((t) => t.symbol.toUpperCase() === wanted)
    : input.transactions;
  const { from } = last12MonthsWindow(todayDay);
  const perShare12m = dedupeDividends(
    dividends.filter((d) => isReceivedStatus(d.status)),
  ).reduce((acc, d) => {
    const day = dateOnly(d.date);
    if (!day || day < from || day > todayDay) return acc;
    const perShare =
      Number.isFinite(d.amountPerShare) && (d.amountPerShare as number) > 0
        ? (d.amountPerShare as number)
        : d.quantity && d.quantity > 0
          ? dividendTotal(d) / d.quantity
          : 0;
    return acc + (Number.isFinite(perShare) ? perShare : 0);
  }, 0);
  const base = assessDividendBase({ dividends, transactions, today: todayDay });
  if (!base.complete) {
    return { pct: null, perShare12m, complete: false, warning: base.warning };
  }
  const pct = safePercent(perShare12m, input.currentPrice);
  return {
    pct,
    perShare12m,
    complete: pct != null && base.hasFull12MonthHistory,
    warning:
      pct == null
        ? 'Sem cotação atual: dividend yield não se aplica.'
        : !base.hasFull12MonthHistory
          ? `DY do período registrado (${base.historyMonths} ${base.historyMonths === 1 ? 'mês' : 'meses'}), não de um ano completo.`
          : null,
  };
}

/** DY médio ponderado da carteira pelo valor atual de cada posição.
 * dy=null/ausente = desconhecido (NUNCA 0: o campo gravado usa 0 como
 * sentinela de "sem base" e ponderar zeros exibia 0,00%). Cobertura =
 * fração do valor com DY conhecido; abaixo de 50% não mostra número. */
export function weightedDividendYield(
  positions: Array<{ quantity: number; currentPrice: number; dy?: number | null }>,
): { pct: number | null; coverage: number } {
  let total = 0, covered = 0, weighted = 0;
  for (const p of positions) {
    const value = Number.isFinite(p.quantity) && p.quantity > 0 && Number.isFinite(p.currentPrice) && p.currentPrice > 0
      ? p.quantity * p.currentPrice : 0;
    total += value;
    if (value > 0 && typeof p.dy === 'number' && Number.isFinite(p.dy) && p.dy >= 0) {
      covered += value;
      weighted += p.dy * value;
    }
  }
  const coverage = total > 0 ? covered / total : 0;
  return { pct: covered > 0 && coverage >= 0.5 ? weighted / covered : null, coverage };
}

/** Quantidade detida do ativo ao fim do dia `date` (inclusive). */
export function positionAt(
  transactions: IncomeTransactionLike[],
  symbol: string,
  date: string,
): number {
  const sym = symbol.toUpperCase();
  const day = dateOnly(date) ?? date;
  let qty = 0;
  for (const t of transactions) {
    if (t.symbol.toUpperCase() !== sym) continue;
    const txDay = dateOnly(t.date);
    if (!txDay || txDay > day) continue;
    if (!Number.isFinite(t.quantity) || t.quantity <= 0) continue;
    qty += t.type === 'BUY' ? t.quantity : -t.quantity;
  }
  return qty;
}

/**
 * Transforma os proventos gravados em eventos de renda do usuário:
 * deduplica extrato B3 × brapi (o extrato vence), descarta provento de
 * ativo que o usuário não detinha na data-com e classifica recebido ×
 * anunciado pela data de pagamento.
 */
export function buildIncomeEvents(
  dividends: IncomeDividendLike[],
  transactions: IncomeTransactionLike[],
  today: string,
): IncomeEvent[] {
  const todayDay = dateOnly(today) ?? today;

  // Dedup B3 × brapi pela mesma regra das somas (dedupeDividends):
  // origens diferentes = mesmo evento (extrato vence); mesma origem com
  // valores diferentes = parcelas distintas do mesmo dia, que somam.
  const deduped = dedupeDividends(
    dividends.filter(
      (d) => dateOnly(d.date) && (dividendTotal(d) > 0 || d.amountPerShare > 0),
    ),
  );

  const events: IncomeEvent[] = [];
  for (const d of deduped) {
    const paymentDate = dateOnly(d.date)!;
    const dataCom = dateOnly(d.dataCom);
    const origin = originOf(d);
    const symbol = d.symbol.toUpperCase();
    // Status manda na classificação, não só a data: anunciado/previsto
    // com pagamento já vencido NÃO é recebido confirmado (sync atrasado
    // não vira fato); recebido com data futura é anunciado a receber.
    const received = isReceivedStatus(d.status) && paymentDate <= todayDay;
    const announced =
      paymentDate > todayDay && (isAnnouncedStatus(d.status) || isReceivedStatus(d.status));
    if (!received && !announced) continue;
    const amountPerShare =
      Number.isFinite(d.amountPerShare) && d.amountPerShare > 0
        ? d.amountPerShare
        : d.quantity && d.quantity > 0
          ? dividendTotal(d) / d.quantity
          : 0;
    if (!(amountPerShare > 0) && origin !== 'b3') continue;

    let total: number;
    let quantityAtRecord: number;
    if (origin === 'b3') {
      // Fato registrado pela B3: total e quantidade do extrato.
      total = dividendTotal(d);
      quantityAtRecord = d.quantity ?? 0;
      if (!(total > 0)) continue;
    } else {
      quantityAtRecord = positionAt(transactions, symbol, dataCom ?? paymentDate);
      if (quantityAtRecord <= 0) {
        // Não detinha na data-com: não é renda do usuário. Exceção:
        // lançamento manual com quantidade/total próprios e sem
        // transações do ativo (usuário registrou o recebimento à mão).
        const hasTx = transactions.some((t) => t.symbol.toUpperCase() === symbol);
        if (origin === 'manual' && !hasTx && (d.quantity ?? 0) > 0 && d.amount > 0) {
          total = d.amount;
          quantityAtRecord = d.quantity!;
        } else {
          continue;
        }
      } else {
        total = amountPerShare * quantityAtRecord;
      }
    }

    events.push({
      id: d.id,
      symbol,
      type: d.type,
      paymentDate,
      dataCom,
      amountPerShare,
      quantityAtRecord,
      total,
      kind: received ? 'recebido' : 'anunciado',
      origin,
      certainty: d.status === 'PREDICTED' ? 'estimativa' : 'fato',
    });
  }

  return events.sort((a, b) =>
    a.paymentDate === b.paymentDate
      ? a.symbol.localeCompare(b.symbol)
      : a.paymentDate < b.paymentDate
        ? -1
        : 1,
  );
}

// ---------------------------------------------------------------------------
// Fluxo mensal, resumo e meta
// ---------------------------------------------------------------------------

export interface MonthlyIncome {
  month: string; // YYYY-MM
  recebido: number;
  anunciado: number;
}

function monthKey(date: string): string {
  return date.slice(0, 7);
}

function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const total = y! * 12 + (m! - 1) + delta;
  const year = Math.floor(total / 12);
  const mon = (total % 12) + 1;
  return `${year}-${String(mon).padStart(2, '0')}`;
}

/** Fluxo por mês de pagamento, inclusive, preenchendo meses zerados. */
export function monthlyIncome(
  events: IncomeEvent[],
  fromMonth: string,
  toMonth: string,
): MonthlyIncome[] {
  const out: MonthlyIncome[] = [];
  for (let month = fromMonth; month <= toMonth; month = addMonths(month, 1)) {
    out.push({ month, recebido: 0, anunciado: 0 });
  }
  const index = new Map(out.map((m) => [m.month, m]));
  for (const e of events) {
    const bucket = index.get(monthKey(e.paymentDate));
    if (bucket) bucket[e.kind] += e.total;
  }
  return out;
}

export interface IncomeSummary {
  currentMonth: string;
  currentMonthRecebido: number;
  currentMonthAnunciado: number;
  /** Recebido nos últimos 12 meses (mês atual + 11 anteriores). */
  last12Recebido: number;
  /** Média mensal recebida nos últimos 12 meses. */
  monthlyAverage12: number;
  /** Próximos pagamentos anunciados (fato), em ordem de data. */
  nextPayments: IncomeEvent[];
  /** Meses de histórico de recebimento cobertos (teto 12). */
  historyMonths: number;
  hasFull12MonthHistory: boolean;
  /** Aviso quando a média dilui histórico < 12 meses; null se completo. */
  warning: string | null;
}

export function incomeSummary(events: IncomeEvent[], today: string): IncomeSummary {
  const todayDay = dateOnly(today) ?? today;
  const currentMonth = monthKey(todayDay);
  const from = addMonths(currentMonth, -11);
  const flow = monthlyIncome(events, from, currentMonth);
  const last12Recebido = flow.reduce((acc, m) => acc + m.recebido, 0);
  const current = flow[flow.length - 1]!;
  const firstReceived = events
    .filter((e) => e.kind === 'recebido')
    .map((e) => e.paymentDate)
    .sort()[0];
  const covered = firstReceived ? calendarMonthsCovered(firstReceived, todayDay) : 0;
  const hasFull12MonthHistory = firstReceived != null && covered >= 12;
  const historyMonths = Math.min(12, covered);
  return {
    currentMonth,
    currentMonthRecebido: current.recebido,
    currentMonthAnunciado: current.anunciado,
    last12Recebido,
    // Média consistente com o total exibido: divide pelos meses REAIS
    // de histórico (teto 12) — R$ 636,29 em 2 meses = R$ 318,15/mês,
    // não R$ 53,02 diluído em 12 meses que não existiram.
    monthlyAverage12: last12Recebido / Math.max(1, historyMonths),
    nextPayments: events.filter((e) => e.kind === 'anunciado'),
    historyMonths,
    hasFull12MonthHistory,
    warning:
      firstReceived && !hasFull12MonthHistory
        ? `Histórico de apenas ${historyMonths} ${historyMonths === 1 ? 'mês' : 'meses'} de recebimentos (< 12): ` +
          `a média mensal é o total dividido por ${historyMonths} ${historyMonths === 1 ? 'mês' : 'meses'} e ainda não representa um ano completo.`
        : null,
  };
}

export interface GoalProgress {
  /** 0..1+ (pode passar de 1 quando a meta é superada); null sem meta. */
  pct: number | null;
  remaining: number;
  reached: boolean;
}

/** Progresso da meta de renda mensal sobre um valor mensal de referência. */
export function goalProgress(monthlyValue: number, goal: number | null | undefined): GoalProgress {
  if (!goal || !Number.isFinite(goal) || !(goal > 0) || !Number.isFinite(monthlyValue)) {
    return { pct: null, remaining: 0, reached: false };
  }
  const value = Math.max(0, monthlyValue);
  return {
    pct: value / goal,
    remaining: Math.max(0, goal - value),
    reached: value >= goal,
  };
}

// ---------------------------------------------------------------------------
// Projeção de 12 meses (estimativa rotulada)
// ---------------------------------------------------------------------------

export interface ProjectedMonth {
  month: string; // YYYY-MM
  estimated: number;
}

export interface IncomeProjection {
  months: ProjectedMonth[];
  total12: number;
  monthlyAverage: number;
  /** Base textual da estimativa, para exibir junto do número. */
  basis: string;
  /** Meses projetados sem histórico do ano anterior (zero ≠ previsão de zero). */
  monthsWithoutHistory: string[];
  historyMonths: number;
  /** false = base incompleta ou meses sem histórico: mostrar aviso junto. */
  complete: boolean;
  warning: string | null;
}

/**
 * Estima os próximos 12 meses repetindo, mês a mês, o valor por cota
 * pago no mesmo mês do ano anterior × posição atual de cada ativo.
 * Só entram proventos já pagos (fato) na base; anunciado futuro não
 * entra na estimativa (ele já aparece como fato separado).
 */
export function projectNext12Months(
  dividends: IncomeDividendLike[],
  transactions: IncomeTransactionLike[],
  today: string,
): IncomeProjection {
  const todayDay = dateOnly(today) ?? today;
  const currentMonth = monthKey(todayDay);

  // Base: valor por cota pago por ativo/mês nos últimos 12 meses
  // (deduplicado B3 × brapi pela mesma regra dos eventos).
  const paidPerShare = new Map<string, number>(); // symbol|YYYY-MM -> soma por cota
  // Só fato recebido (PAID/RECEIVED até hoje), deduplicado B3 × brapi
  // com parcelas do mesmo dia somando — anunciado/previsto vencido não
  // é base de projeção.
  const paid = dedupeDividends(
    dividends.filter(
      (d) =>
        isReceivedStatus(d.status) && (dividendTotal(d) > 0 || d.amountPerShare > 0),
    ),
  );
  for (const d of paid) {
    const paymentDate = dateOnly(d.date);
    if (!paymentDate || paymentDate > todayDay) continue;
    const amountPerShare =
      Number.isFinite(d.amountPerShare) && d.amountPerShare > 0
        ? d.amountPerShare
        : d.quantity && d.quantity > 0
          ? dividendTotal(d) / d.quantity
          : 0;
    if (!(amountPerShare > 0)) continue;
    const symbol = d.symbol.toUpperCase();
    // Base é o que o usuário de fato recebeu: provento de antes de deter
    // o ativo não entra (extrato B3 já é recebimento registrado).
    if (
      originOf(d) !== 'b3' &&
      positionAt(transactions, symbol, dateOnly(d.dataCom) ?? paymentDate) <= 0
    ) {
      continue;
    }
    const key = `${symbol}|${monthKey(paymentDate)}`;
    paidPerShare.set(key, (paidPerShare.get(key) ?? 0) + amountPerShare);
  }

  const symbols = [...new Set(transactions.map((t) => t.symbol.toUpperCase()))];
  const currentQty = new Map(symbols.map((s) => [s, positionAt(transactions, s, todayDay)]));

  const months: ProjectedMonth[] = [];
  for (let i = 1; i <= 12; i++) {
    const month = addMonths(currentMonth, i);
    const sameMonthLastYear = addMonths(month, -12);
    let estimated = 0;
    for (const symbol of symbols) {
      const perShare = paidPerShare.get(`${symbol}|${sameMonthLastYear}`) ?? 0;
      const qty = currentQty.get(symbol) ?? 0;
      if (perShare > 0 && qty > 0) estimated += perShare * qty;
    }
    months.push({ month, estimated });
  }

  const total12 = months.reduce((acc, m) => acc + m.estimated, 0);

  // Mês projetado cujo mês-base (ano anterior) está antes do início da
  // cobertura (1ª transação ou 1º provento recebido) não é "previsão de
  // zero": é ausência de histórico — sinalizar em vez de zero silencioso.
  const base = assessDividendBase({ dividends, transactions, today: todayDay });
  const coverageStartMonth = [base.firstTransactionDate, base.firstReceivedDate]
    .filter((d): d is string => d != null)
    .sort()[0]
    ?.slice(0, 7);
  const monthsWithoutHistory = months
    .filter((m) => {
      const baseMonth = addMonths(m.month, -12);
      return !coverageStartMonth || baseMonth < coverageStartMonth;
    })
    .map((m) => m.month);
  const complete = base.complete && monthsWithoutHistory.length === 0;
  const warningParts: string[] = [];
  if (!base.complete && base.warning) warningParts.push(base.warning);
  if (monthsWithoutHistory.length > 0) {
    warningParts.push(
      `${monthsWithoutHistory.length} de 12 meses projetados não têm histórico do ano anterior ` +
        `(${monthsWithoutHistory.join(', ')}): aparecem como R$ 0 por falta de base, não como previsão de não pagamento.`,
    );
  }
  const warning = warningParts.length > 0 ? warningParts.join(' ') : null;

  return {
    months,
    total12,
    monthlyAverage: total12 / 12,
    basis:
      'Estimativa: repete o valor por cota pago no mesmo mês do ano anterior, multiplicado pela sua posição atual em cada ativo. Empresas e fundos podem pagar mais, menos ou nada — não é promessa nem recomendação.' +
      (warning ? ` ${warning}` : ''),
    monthsWithoutHistory,
    historyMonths: base.historyMonths,
    complete,
    warning,
  };
}
