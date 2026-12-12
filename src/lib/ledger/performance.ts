/**
 * Rentabilidade ponderada pelo dinheiro (XIRR) + snapshot diário do
 * patrimônio (Onda A, rodada 4). Funções puras, sem Firebase/React.
 *
 * Convenção de fluxo (ponto de vista do investidor):
 *  - compra/aporte  = fluxo NEGATIVO (dinheiro saiu do bolso p/ a carteira)
 *  - venda/provento = fluxo POSITIVO (dinheiro voltou)
 *  - posição atual  = fluxo positivo terminal na data de avaliação
 * O XIRR é a taxa anual que zera o valor presente desses fluxos
 * (actual/365). É a rentabilidade do DINHEIRO do usuário no tempo —
 * aportes em datas diferentes pesam pelo tempo que ficaram investidos.
 *
 * O que NÃO é fluxo de caixa:
 *  - bonificação/desdobramento/grupamento (evento sem dinheiro);
 *  - transferência de custódia sem custo registrado e entrada de ajuste
 *    com preço 0: excluídos COM AVISO, porque o valor terminal inclui
 *    esses ativos e a rentabilidade pode ficar distorcida — a tela
 *    mostra o aviso em vez de esconder (confiança verificável).
 * Transferência COM preço registrado entra como aporte/resgate naquele
 * valor (é o custo que o usuário declarou).
 *
 * Histórico curto (< 30 dias): não anualiza — XIRR de poucos dias vira
 * número enganoso (ex.: +2% em 5 dias = "+329% a.a."). Mostra o
 * resultado em R$ e sobre o total aportado, com o período rotulado.
 */

import {
  assessDividendBase,
  dedupeDividends,
  dividendTotal,
  isReceivedStatus,
  positionAt,
} from './income';

export interface CashFlow {
  date: string; // YYYY-MM-DD
  amount: number; // negativo = aporte, positivo = retorno
}

export interface FlowTransaction {
  symbol: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  fees?: number;
  date: string;
  eventType?: string;
  source?: string;
  importKey?: string;
  /** false = abertura pelo fechamento, sem custo real (base incompleta). */
  costBasisKnown?: boolean;
}

export interface FlowDividend {
  symbol: string;
  amount: number;
  amountPerShare?: number;
  quantity?: number;
  date: string;
  status: string;
  type?: string;
  source?: string;
  dataCom?: string | null;
}

export const MIN_DAYS_TO_ANNUALIZE = 30;

const DAY_MS = 86_400_000;

export function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round(
    (Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS,
  );
}

/** Hoje em America/Sao_Paulo (YYYY-MM-DD), p/ snapshot e data de avaliação. */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * XIRR (taxa anual, fração: 0.10 = 10% a.a.) dos fluxos, ou null quando
 * não há raiz (sem fluxos dos dois sinais, período zero, perda total).
 * Newton-Raphson com fallback de bisseção em (-99,99% , +1000%+).
 */
export function xirr(flows: CashFlow[]): number | null {
  const byDate = new Map<string, number>();
  for (const f of flows) {
    if (!isIsoDate(f.date) || !Number.isFinite(f.amount) || f.amount === 0) continue;
    byDate.set(f.date, (byDate.get(f.date) ?? 0) + f.amount);
  }
  const points = [...byDate.entries()]
    .map(([date, amount]) => ({ date, amount }))
    .filter((p) => p.amount !== 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (points.length < 2) return null;
  if (!points.some((p) => p.amount < 0) || !points.some((p) => p.amount > 0)) return null;

  const t0 = points[0].date;
  const years = points.map((p) => daysBetween(t0, p.date) / 365);
  if (years[years.length - 1] <= 0) return null;

  const npv = (r: number) =>
    points.reduce((acc, p, i) => acc + p.amount / Math.pow(1 + r, years[i]), 0);
  const dNpv = (r: number) =>
    points.reduce(
      (acc, p, i) => acc - (years[i] * p.amount) / Math.pow(1 + r, years[i] + 1),
      0,
    );

  // Newton a partir de 10% a.a.
  let r = 0.1;
  for (let i = 0; i < 100; i++) {
    const f = npv(r);
    if (Math.abs(f) < 1e-10) return r;
    const d = dNpv(r);
    if (d === 0 || !Number.isFinite(d)) break;
    const next = r - f / d;
    if (!Number.isFinite(next) || next <= -0.9999) break;
    if (Math.abs(next - r) < 1e-12) return next;
    r = next;
  }
  if (Math.abs(npv(r)) < 1e-7) return r;

  // Bisseção: NPV é decrescente quando o fluxo final é positivo; sem
  // troca de sinal no intervalo, não há raiz reportável.
  let lo = -0.9999;
  let hi = 10;
  let fLo = npv(lo);
  let fHi = npv(hi);
  while (fLo * fHi > 0 && hi < 1e6) {
    hi *= 10;
    fHi = npv(hi);
  }
  if (fLo * fHi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-10 || hi - lo < 1e-12) return mid;
    if (fLo * fMid < 0) {
      hi = mid;
      fHi = fMid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

export interface BuiltFlows {
  flows: CashFlow[];
  totalIn: number; // aportes (compras c/ taxas)
  totalOut: number; // vendas líquidas + proventos pagos (sem o terminal)
  dividendsIn: number;
  warnings: string[];
  /** false = XIRR/% sobre aportado seriam enganosos (base parcial). */
  complete: boolean;
  incompleteReasons: string[];
}

const NO_CASH_EVENTS = new Set(['BONUS', 'SPLIT', 'REVERSE_SPLIT']);

/**
 * Monta os fluxos de caixa da carteira (ou de um ativo, com `symbol`).
 * Só entra o que é dinheiro de verdade até `asOf` (inclusive).
 */
export function buildCashFlows(
  transactions: FlowTransaction[],
  dividends: FlowDividend[],
  asOf: string,
  symbol?: string,
): BuiltFlows {
  const flows: CashFlow[] = [];
  let totalIn = 0;
  let totalOut = 0;
  let dividendsIn = 0;
  let warnedNoCostIn = false;
  let warnedZeroSell = false;
  const wanted = symbol?.toUpperCase();
  const scopedTransactions = transactions.filter(
    (t) => !wanted || t.symbol.toUpperCase() === wanted,
  );
  const scopedDividends = dividends.filter(
    (d) => !wanted || d.symbol.toUpperCase() === wanted,
  );

  for (const t of transactions) {
    if (wanted && t.symbol.toUpperCase() !== wanted) continue;
    const date = (t.date ?? '').slice(0, 10);
    if (!isIsoDate(date) || date > asOf) continue;
    if (!(t.quantity > 0) || !Number.isFinite(t.price) || t.price < 0) continue;
    const event = t.eventType ?? 'TRADE';
    if (NO_CASH_EVENTS.has(event)) continue;

    const fees = Number.isFinite(t.fees) && (t.fees as number) > 0 ? (t.fees as number) : 0;
    const gross = t.quantity * t.price;

    if (t.type === 'BUY') {
      if (gross <= 0) {
        // Transferência/ajuste sem custo: o ativo está no valor terminal
        // mas não houve aporte registrado — avisar, não inventar custo.
        warnedNoCostIn = true;
        continue;
      }
      const amount = gross + fees;
      flows.push({ date, amount: -amount });
      totalIn += amount;
    } else {
      if (gross <= 0) {
        warnedZeroSell = true;
        continue;
      }
      const amount = Math.max(0, gross - fees);
      flows.push({ date, amount });
      totalOut += amount;
    }
  }

  // Proventos: amount já é o total (nunca × quantidade de novo),
  // deduplicados B3 × brapi (ticker+tipo+data+valor/origem). Histórico
  // de mercado da brapi de quando o usuário não detinha o ativo na
  // data-com não é dinheiro recebido e não vira fluxo; extrato
  // B3/manual entra sempre (e sinaliza base incompleta se órfão).
  for (const d of dedupeDividends(scopedDividends.filter((x) => isReceivedStatus(x.status)))) {
    const date = (d.date ?? '').slice(0, 10);
    if (!isIsoDate(date) || date > asOf) continue;
    const origin = d.source?.startsWith('b3') ? 'b3' : d.source === 'manual' ? 'manual' : 'brapi';
    if (origin === 'brapi') {
      const recordDay = (d.dataCom ?? date).slice(0, 10);
      if (positionAt(scopedTransactions, d.symbol, recordDay) <= 0) continue;
    }
    const amount = dividendTotal(d);
    if (!(amount > 0)) continue;
    flows.push({ date, amount });
    totalOut += amount;
    dividendsIn += amount;
  }

  // Venda maior que a posição registrada: custo/quantidade negativos
  // silenciosos distorcem tudo — sinalizar como base incompleta.
  const oversoldSymbols = new Set<string>();
  {
    const bySymbol = new Map<string, FlowTransaction[]>();
    for (const t of scopedTransactions) {
      const date = (t.date ?? '').slice(0, 10);
      if (!isIsoDate(date) || date > asOf || !(t.quantity > 0)) continue;
      const sym = t.symbol.toUpperCase();
      const list = bySymbol.get(sym) ?? [];
      list.push(t);
      bySymbol.set(sym, list);
    }
    for (const [sym, list] of bySymbol) {
      let qty = 0;
      for (const t of [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
        qty += t.type === 'BUY' ? t.quantity : -t.quantity;
        if (qty < -1e-9) oversoldSymbols.add(sym);
      }
    }
  }

  const base = assessDividendBase({
    dividends: scopedDividends,
    transactions: scopedTransactions,
    today: asOf,
  });
  const incompleteReasons = [...base.reasons];
  if (oversoldSymbols.size > 0) {
    incompleteReasons.push(
      `venda maior que a posição registrada de ${[...oversoldSymbols].sort().join(', ')}`,
    );
  }
  if (warnedNoCostIn) {
    incompleteReasons.push('entradas sem custo registrado (transferência/ajuste com preço zero)');
  }
  const complete = incompleteReasons.length === 0;

  const warnings: string[] = [];
  if (base.referenceBasis) {
    warnings.push(
      `Rentabilidade desde a abertura do consolidado${base.openingDate ? ` (${base.openingDate.split('-').reverse().join('/')})` : ''}, sobre o valor de fechamento da abertura — não desde a compra original.`,
    );
  }
  // Entrada sem custo já tem aviso específico abaixo; o genérico cobre
  // provento órfão/anterior à compra e venda maior que a posição.
  if (base.reasons.length > 0 || oversoldSymbols.size > 0) {
    warnings.push(
      `Base incompleta — importe a posição completa (${incompleteReasons.join('; ')}). ` +
        'A rentabilidade percentual não é mostrada porque dividiria retornos da carteira real por aportes parciais.',
    );
  }
  if (warnedNoCostIn) {
    warnings.push(
      'Há entradas sem custo registrado (transferência ou ajuste com preço zero): ' +
        'elas estão no patrimônio atual, mas não contam como aporte — a rentabilidade pode ficar maior que a real.',
    );
  }
  if (warnedZeroSell) {
    warnings.push(
      'Há saídas com preço zero registradas: elas não contam como resgate no cálculo.',
    );
  }

  flows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { flows, totalIn, totalOut, dividendsIn, warnings, complete, incompleteReasons };
}

export interface PerformanceResult {
  status: 'ok' | 'short' | 'insufficient' | 'incomplete';
  /** false = base parcial; xirrAnnualPct/resultPctOnIn vêm null. */
  complete: boolean;
  incompleteReasons: string[];
  startDate: string | null;
  endDate: string;
  days: number;
  totalIn: number;
  totalOut: number;
  dividendsIn: number;
  terminalValue: number;
  /** terminal + resgates/proventos − aportes (R$). */
  resultBrl: number;
  /** Resultado sobre o total aportado (%), NÃO anualizado. */
  resultPctOnIn: number | null;
  /** XIRR em % a.a.; null em período curto ou sem raiz. */
  xirrAnnualPct: number | null;
  warnings: string[];
}

/**
 * Rentabilidade da carteira (ou de um ativo) até `asOf`, com
 * `terminalValue` = valor atual da posição (qty × preço atual).
 */
export function portfolioPerformance(input: {
  transactions: FlowTransaction[];
  dividends: FlowDividend[];
  terminalValue: number;
  asOf: string;
  symbol?: string;
}): PerformanceResult {
  const { asOf } = input;
  const terminalValue =
    Number.isFinite(input.terminalValue) && input.terminalValue > 0
      ? input.terminalValue
      : 0;
  const built = buildCashFlows(input.transactions, input.dividends, asOf, input.symbol);
  const resultBrl = terminalValue + built.totalOut - built.totalIn;
  const base: PerformanceResult = {
    status: 'insufficient',
    complete: built.complete,
    incompleteReasons: built.incompleteReasons,
    startDate: null,
    endDate: asOf,
    days: 0,
    totalIn: built.totalIn,
    totalOut: built.totalOut,
    dividendsIn: built.dividendsIn,
    terminalValue,
    resultBrl,
    // % sobre aportado só com base completa e aporte > 0: base parcial
    // gerava "+52% sobre o aportado" dividindo provento da carteira
    // real pelo aporte de poucos ativos.
    resultPctOnIn:
      built.complete && built.totalIn > 0 ? (resultBrl / built.totalIn) * 100 : null,
    xirrAnnualPct: null,
    warnings: [...built.warnings],
  };
  if (built.flows.length === 0 || built.totalIn <= 0) return base;

  const startDate = built.flows[0].date;
  // Sem posição atual, o período termina no último fluxo (venda/provento),
  // não hoje — senão o XIRR diluiria num período em que nada estava investido.
  const endDate =
    terminalValue > 0 ? asOf : built.flows[built.flows.length - 1].date;
  const days = daysBetween(startDate, endDate);
  base.startDate = startDate;
  base.endDate = endDate;
  base.days = days;

  if (!built.complete) {
    base.status = 'incomplete';
    base.xirrAnnualPct = null;
    return base;
  }

  if (days < MIN_DAYS_TO_ANNUALIZE) {
    base.status = 'short';
    return base;
  }

  const flows =
    terminalValue > 0
      ? [...built.flows, { date: asOf, amount: terminalValue }]
      : built.flows;
  const rate = xirr(flows);
  base.status = 'ok';
  base.xirrAnnualPct = rate == null ? null : rate * 100;
  if (rate == null) {
    base.warnings.push(
      'Não foi possível anualizar (fluxos sem retorno positivo no período); vale o resultado em R$ e sobre o aportado.',
    );
  }
  return base;
}

// ---------------------------------------------------------------------
// Snapshot diário do patrimônio
// ---------------------------------------------------------------------

export interface DailySnapshot {
  date: string; // YYYY-MM-DD
  total: number;
  acoes: number;
  fiis: number;
  outros: number;
}

/**
 * Teto do histórico guardado no doc do perfil (~13 meses de dias).
 * Acima disso, migrar p/ subcoleção users/{uid}/snapshots (exige
 * republicar as regras) — ver relatório da rodada 4.
 */
export const SNAPSHOT_CAP = 400;

function cleanAmount(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

/** Sanitiza o que veio do Firestore: datas válidas, valores ≥ 0, 1/dia. */
export function sanitizeSnapshots(raw: unknown): DailySnapshot[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, DailySnapshot>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const date = typeof s.date === 'string' ? s.date.slice(0, 10) : '';
    if (!isIsoDate(date)) continue;
    const acoes = cleanAmount(s.acoes);
    const fiis = cleanAmount(s.fiis);
    const outros = cleanAmount(s.outros);
    const parts = acoes + fiis + outros;
    // Total é a soma das classes por construção; se o gravado diverge
    // (gravação parcial), as classes mandam — total solto distorcia a
    // evolução sem bater com a composição.
    const total = parts > 0 ? parts : cleanAmount(s.total);
    if (total <= 0) continue;
    byDate.set(date, { date, total, acoes, fiis, outros });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function hasSnapshot(list: DailySnapshot[], date: string): boolean {
  return list.some((s) => s.date === date);
}

/**
 * Insere/substitui o snapshot do dia (idempotente) e aplica o teto.
 * Regravar o dia CORRIGE o valor anterior — inclusive para zero:
 * snapshot zerado remove o registro do dia (carteira zerada não pode
 * ficar travada no último valor errado gravado cedo).
 */
export function upsertSnapshot(
  list: DailySnapshot[],
  snapshot: DailySnapshot,
  cap: number = SNAPSHOT_CAP,
): DailySnapshot[] {
  const day = typeof snapshot.date === 'string' ? snapshot.date.slice(0, 10) : '';
  const parts =
    cleanAmount(snapshot.acoes) + cleanAmount(snapshot.fiis) + cleanAmount(snapshot.outros);
  const total = parts > 0 ? parts : cleanAmount(snapshot.total);
  const rest = sanitizeSnapshots(list).filter((s) => s.date !== day);
  const clean =
    total > 0 && isIsoDate(day)
      ? sanitizeSnapshots([...rest, { ...snapshot, date: day, total }])
      : rest;
  return cap > 0 && clean.length > cap ? clean.slice(clean.length - cap) : clean;
}

export interface ContributionMarker {
  month: string; // YYYY-MM
  netBrl: number; // aportes líquidos do mês (compras − vendas, c/ taxas)
}

/**
 * Marcos de aporte p/ o gráfico de evolução: meses com aporte líquido
 * positivo (só operações com dinheiro; eventos sem caixa fora).
 */
export function contributionMarkers(
  transactions: FlowTransaction[],
): ContributionMarker[] {
  const byMonth = new Map<string, number>();
  for (const t of transactions) {
    const date = (t.date ?? '').slice(0, 10);
    if (!isIsoDate(date) || !(t.quantity > 0) || !(t.price > 0)) continue;
    if (NO_CASH_EVENTS.has(t.eventType ?? 'TRADE')) continue;
    const fees = Number.isFinite(t.fees) && (t.fees as number) > 0 ? (t.fees as number) : 0;
    const signed =
      t.type === 'BUY' ? t.quantity * t.price + fees : -(t.quantity * t.price - fees);
    const month = date.slice(0, 7);
    byMonth.set(month, (byMonth.get(month) ?? 0) + signed);
  }
  return [...byMonth.entries()]
    .filter(([, net]) => net > 0)
    .map(([month, netBrl]) => ({ month, netBrl }))
    .sort((a, b) => (a.month < b.month ? -1 : 1));
}


/**
 * Ponto inicial do gráfico de evolução: valor da abertura do
 * consolidado (soma qty × preço de fechamento das aberturas da data
 * mais antiga). Sem ele o gráfico começava no 1º snapshot (hoje) e
 * parecia não ter histórico. null sem abertura registrada.
 */
export function openingPatrimonyPoint(
  transactions: FlowTransaction[],
): { date: string; total: number } | null {
  const openings = transactions.filter(
    (t) =>
      t.type === 'BUY' &&
      typeof t.importKey === 'string' &&
      t.importKey.startsWith('b3-abertura:') &&
      isIsoDate((t.date ?? '').slice(0, 10)) &&
      t.quantity > 0 &&
      Number.isFinite(t.price) &&
      t.price > 0,
  );
  if (openings.length === 0) return null;
  const date = openings.map((t) => t.date.slice(0, 10)).sort()[0]!;
  const total = openings
    .filter((t) => t.date.slice(0, 10) === date)
    .reduce((acc, t) => acc + t.quantity * t.price, 0);
  return total > 0 ? { date, total } : null;
}
