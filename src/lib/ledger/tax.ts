/**
 * IR camada 1 (Onda A, rodada 5): isentômetro, simulador "e se eu
 * vender?" e relatório anual de apoio — funções puras sobre o
 * livro-razão, sem Firebase/React.
 *
 * Natureza: FERRAMENTA DE CÁLCULO rotulada como estimativa. Não é
 * apuração, não gera DARF e não substitui contador — a responsabilidade
 * de declarar/pagar é do usuário (validação Claude, follow-up 5).
 * Trava CVM: mostra a conta; nunca recomenda vender ou não vender.
 *
 * Regras aplicadas (camada 1):
 * - Ações (swing): vendas do mês até R$ 20.000 (total vendido, não o
 *   lucro) = isento. Passou de R$ 20.000, o lucro do mês inteiro é
 *   tributado a 15%. Prejuízo do próprio mês abate o lucro do mês
 *   (resultado líquido da cesta); prejuízo de meses anteriores NÃO é
 *   considerado nesta camada (documentado na tela/metodologia).
 * - FIIs: sem isenção, 20% sobre o lucro do mês, cesta isolada
 *   (prejuízo de FII só abate lucro de FII — nunca mistura com ações).
 * - Day trade (compra e venda do mesmo ativo no mesmo dia): apenas
 *   DETECTADO e separado, com aviso "fora do cálculo simplificado" —
 *   não entra no total da isenção nem é apurado aqui (20%, cesta
 *   própria, é camada 2).
 * - Não suportado (aviso, fora das cestas): opções, BDRs e ETFs
 *   conhecidos (alíquota divergente nas fontes), aluguel e eventos
 *   complexos não chegam como TRADE no livro-razão.
 * - Evento corporativo (bonificação/split/grupamento/subscrição) e
 *   transferência de custódia NÃO são venda: não contam no isentômetro
 *   (só ajustam quantidade/custo médio, como em positions.ts).
 * - Resultado da venda = valor bruto − taxas − quantidade × custo
 *   médio vigente (custo médio inclui taxas das compras e custo
 *   atribuído de bonificação). Venda sem posição/custo conhecido no
 *   histórico conta no total vendido (a isenção olha o total), mas o
 *   resultado é marcado incompleto em vez de inventado.
 */

import {
  computePositions,
  hasUnknownCostBasis,
  type LedgerTransactionLike,
} from './positions';
import { KNOWN_UNITS } from './assetType';
import { dedupeDividends, dividendTotal, isReceivedStatus } from './income';

export const EXEMPTION_LIMIT = 20000;
export const STOCK_TAX_RATE = 0.15;
export const FII_TAX_RATE = 0.2;

export type TaxAssetClass = 'ACAO' | 'FII' | 'NAO_SUPORTADO';

/** ETFs mais negociados — fora do cálculo (alíquota divergente). */
const KNOWN_ETFS = new Set([
  'BOVA11', 'BOVV11', 'IVVB11', 'SMAL11', 'ECOO11', 'GOVE11', 'DIVO11',
  'FIND11', 'MATB11', 'UTIL11', 'BOVX11', 'XBOV11', 'PIBB11', 'ISUS11',
  'BBSD11', 'SPXI11', 'NASD11', 'EURP11', 'ASIA11', 'WRLD11', 'HASH11',
  'QBTC11', 'ETHE11', 'DEFI11', 'META11', 'TECK11', 'GOLD11', 'ALUG11',
]);

export interface ClassifiedSymbol {
  symbol: string;
  assetClass: TaxAssetClass;
  /** 'cadastro' = tipo do ativo na carteira; 'heuristica' = pelo ticker. */
  origin: 'cadastro' | 'heuristica';
  /** Motivo quando NAO_SUPORTADO (texto para o usuário). */
  unsupportedReason: string | null;
}

/**
 * Classifica o ticker para fins fiscais. O tipo cadastrado na carteira
 * (STOCK/FII) vence a heurística, exceto nos padrões inequivocamente
 * fora do escopo (opção/BDR/ETF conhecido), que o cadastro não distingue.
 */
export function classifySymbol(
  symbol: string,
  knownType?: 'STOCK' | 'FII' | null,
): ClassifiedSymbol {
  const sym = symbol.toUpperCase().trim();
  const unsupported = (reason: string): ClassifiedSymbol => ({
    symbol: sym,
    assetClass: 'NAO_SUPORTADO',
    origin: 'heuristica',
    unsupportedReason: reason,
  });
  // Raiz de 4 caracteres: 4 letras ou letra+dígito+2 letras (B3SA).
  const root = '(?:[A-Z]{4}|[A-Z]\\d[A-Z]{2})';
  // Opção: raiz + letra da série + número (ex.: PETRA123, VALEB45).
  if (new RegExp(`^${root}[A-X]\\d{1,3}$`).test(sym)) {
    return unsupported('Opções não são suportadas neste cálculo.');
  }
  // BDR: sufixo 32–39 (ex.: AAPL34).
  if (new RegExp(`^${root}3[2-9]$`).test(sym)) {
    return unsupported('BDRs não são suportados neste cálculo.');
  }
  if (KNOWN_ETFS.has(sym)) {
    return unsupported('ETFs não são suportados neste cálculo (alíquota divergente nas fontes).');
  }
  // Padrões inequívocos vencem até cadastro errado na carteira
  // (ex.: BBAS3/B3SA3 gravados como FII, TAEE11 unit gravada como FII).
  if (new RegExp(`^${root}[3-8]$`).test(sym) || KNOWN_UNITS.has(sym)) {
    return { symbol: sym, assetClass: 'ACAO', origin: 'heuristica', unsupportedReason: null };
  }
  if (knownType === 'FII') {
    return { symbol: sym, assetClass: 'FII', origin: 'cadastro', unsupportedReason: null };
  }
  if (knownType === 'STOCK') {
    return { symbol: sym, assetClass: 'ACAO', origin: 'cadastro', unsupportedReason: null };
  }
  // Termina em 11 e não é unit conhecida = FII/FIAGRO.
  if (sym.endsWith('11')) {
    return { symbol: sym, assetClass: 'FII', origin: 'heuristica', unsupportedReason: null };
  }
  return { symbol: sym, assetClass: 'ACAO', origin: 'heuristica', unsupportedReason: null };
}

export type AssetTypeMap = Record<string, 'STOCK' | 'FII'>;

function dateOnly(value: string): string {
  const m = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1]! : value;
}

const isTrade = (t: LedgerTransactionLike) => !t.eventType || t.eventType === 'TRADE';

// ---------------------------------------------------------------------------
// Vendas realizadas (replay com custo médio)
// ---------------------------------------------------------------------------

export interface RealizedSale {
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  symbol: string;
  assetClass: TaxAssetClass;
  quantity: number;
  price: number;
  gross: number; // quantidade × preço (total vendido)
  fees: number;
  /** Custo médio vigente antes da venda; null = sem custo conhecido. */
  averageCost: number | null;
  /** Resultado (bruto − taxas − custo); null quando o custo é desconhecido. */
  result: number | null;
  /** Parcela da quantidade casada com compra do mesmo dia (day trade). */
  dayTradeQuantity: number;
}

/**
 * Replay cronológico do livro-razão produzindo cada venda TRADE com
 * custo médio e parcela day trade. Compras TRADE do mesmo dia/ativo
 * casam com as vendas do dia até a quantidade comprada (na ordem do
 * livro-razão); o restante da venda é swing.
 */
export function realizedSales(
  transactions: LedgerTransactionLike[],
  assetTypes: AssetTypeMap = {},
): RealizedSale[] {
  const sorted = [...transactions].sort((a, b) => {
    const da = dateOnly(a.date);
    const db = dateOnly(b.date);
    return da === db ? 0 : da < db ? -1 : 1;
  });

  // Quantidade comprada (TRADE) por ativo/dia, p/ casar day trade.
  const boughtByDay = new Map<string, number>();
  for (const t of sorted) {
    if (t.type === 'BUY' && isTrade(t) && Number.isFinite(t.quantity) && t.quantity > 0) {
      const key = `${dateOnly(t.date)}|${t.symbol.toUpperCase()}`;
      boughtByDay.set(key, (boughtByDay.get(key) ?? 0) + t.quantity);
    }
  }
  const dayTradeRemaining = new Map(boughtByDay);

  // unknownQty = parcela da posição cujo custo é referência (abertura
  // pelo fechamento), não custo real: venda sobre ela não tem resultado
  // apurável nesta camada (incompleto, nunca inventado).
  const positions = new Map<
    string,
    { quantity: number; totalCost: number; unknownQty: number }
  >();
  const sales: RealizedSale[] = [];

  for (const t of sorted) {
    if (!Number.isFinite(t.quantity) || t.quantity <= 0) continue;
    const price = Number.isFinite(t.price) && t.price > 0 ? t.price : 0;
    const symbol = t.symbol.toUpperCase();
    const pos = positions.get(symbol) ?? { quantity: 0, totalCost: 0, unknownQty: 0 };
    const fees = Number.isFinite(t.fees) && (t.fees as number) > 0 ? (t.fees as number) : 0;
    if (t.type === 'BUY') {
      if (pos.quantity < 0) {
        // Recompra cobrindo venda maior que a posição (positions.ts):
        // só o excedente vira posição longa com custo novo.
        const longQty = Math.max(0, pos.quantity + t.quantity);
        pos.totalCost = longQty * price + (longQty > 0 ? fees * (longQty / t.quantity) : 0);
        pos.unknownQty = hasUnknownCostBasis(t) ? longQty : 0;
        pos.quantity += t.quantity;
      } else {
        pos.totalCost += t.quantity * price + fees;
        if (hasUnknownCostBasis(t)) pos.unknownQty += t.quantity;
        pos.quantity += t.quantity;
      }
    } else if (t.eventType === 'SPLIT' || t.eventType === 'REVERSE_SPLIT') {
      const before = pos.quantity;
      pos.quantity -= t.quantity; // custo total se conserva (positions.ts)
      if (before > 0) {
        pos.unknownQty = Math.max(0, pos.unknownQty * (Math.max(0, pos.quantity) / before));
      }
      if (pos.quantity <= 0) pos.unknownQty = 0;
    } else if (t.eventType === 'BONUS') {
      pos.quantity -= t.quantity;
      pos.totalCost = Math.max(0, pos.totalCost - t.quantity * price);
      if (pos.quantity <= 0) {
        pos.totalCost = 0;
        pos.unknownQty = 0;
      }
    } else {
      const heldBefore = pos.quantity;
      const avg = heldBefore > 0 ? pos.totalCost / heldBefore : null;
      // Resultado só é apurável com custo real cobrindo a venda inteira:
      // venda maior que a posição ou sobre abertura sem custo real =
      // incompleto (o bruto continua contando no isentômetro).
      const costKnown =
        avg != null && t.quantity <= heldBefore + 1e-9 && pos.unknownQty <= 1e-9;
      if (isTrade(t)) {
        const date = dateOnly(t.date);
        const key = `${date}|${symbol}`;
        const available = dayTradeRemaining.get(key) ?? 0;
        const dayTradeQuantity = Math.min(available, t.quantity);
        dayTradeRemaining.set(key, available - dayTradeQuantity);
        const gross = t.quantity * price;
        sales.push({
          date,
          month: date.slice(0, 7),
          symbol,
          assetClass: classifySymbol(symbol, assetTypes[symbol]).assetClass,
          quantity: t.quantity,
          price,
          gross,
          fees,
          averageCost: costKnown ? avg : null,
          result: costKnown && avg != null ? gross - fees - t.quantity * avg : null,
          dayTradeQuantity,
        });
      }
      // Venda/transferência de saída: custo cai proporcionalmente.
      pos.quantity -= t.quantity;
      pos.totalCost =
        pos.quantity > 0 && avg != null ? pos.quantity * avg : 0;
      pos.unknownQty =
        pos.quantity > 0 && heldBefore > 0
          ? pos.unknownQty * (pos.quantity / heldBefore)
          : 0;
    }
    positions.set(symbol, pos);
  }
  return sales;
}

// ---------------------------------------------------------------------------
// Resumo mensal (isentômetro + histórico)
// ---------------------------------------------------------------------------

export interface BasketSummary {
  /** Total vendido no mês (bruto) — é o que a isenção mede. */
  salesTotal: number;
  /** Resultado líquido do mês na cesta (lucros − prejuízos do mês). */
  result: number;
  salesCount: number;
  /** Vendas sem custo conhecido: resultado incompleto. */
  salesWithoutCost: number;
  /** Imposto estimado do mês nesta cesta (0 se isento/prejuízo). */
  estimatedTax: number;
}

export interface MonthTaxSummary {
  month: string; // YYYY-MM
  /** Ações swing (sem a parcela day trade). */
  stocks: BasketSummary & { exempt: boolean; exemptionRemaining: number };
  fiis: BasketSummary;
  /** Parcela day trade detectada — fora do cálculo simplificado. */
  dayTrade: { salesTotal: number; result: number; salesCount: number; detected: boolean };
  unsupported: { salesTotal: number; salesCount: number; symbols: string[] };
  /** Alguma venda do mês sem custo conhecido → resultado incompleto. */
  incomplete: boolean;
}

const emptyBasket = (): BasketSummary => ({
  salesTotal: 0,
  result: 0,
  salesCount: 0,
  salesWithoutCost: 0,
  estimatedTax: 0,
});

/** Rateia bruto/taxas/resultado da venda entre day trade e swing. */
function splitSale(sale: RealizedSale) {
  const swingQty = sale.quantity - sale.dayTradeQuantity;
  const frac = (qty: number) => (sale.quantity > 0 ? qty / sale.quantity : 0);
  return {
    swing: {
      quantity: swingQty,
      gross: sale.gross * frac(swingQty),
      result: sale.result == null ? null : sale.result * frac(swingQty),
    },
    dayTrade: {
      quantity: sale.dayTradeQuantity,
      gross: sale.gross * frac(sale.dayTradeQuantity),
      result: sale.result == null ? null : sale.result * frac(sale.dayTradeQuantity),
    },
  };
}

export function summarizeMonth(month: string, sales: RealizedSale[]): MonthTaxSummary {
  const stocks = { ...emptyBasket(), exempt: true, exemptionRemaining: EXEMPTION_LIMIT };
  const fiis = emptyBasket();
  const dayTrade = { salesTotal: 0, result: 0, salesCount: 0, detected: false };
  const unsupported = { salesTotal: 0, salesCount: 0, symbols: [] as string[] };
  let incomplete = false;

  for (const sale of sales) {
    if (sale.month !== month) continue;
    if (sale.result == null) incomplete = true;
    if (sale.assetClass === 'NAO_SUPORTADO') {
      unsupported.salesTotal += sale.gross;
      unsupported.salesCount += 1;
      if (!unsupported.symbols.includes(sale.symbol)) unsupported.symbols.push(sale.symbol);
      continue;
    }
    const { swing, dayTrade: dt } = splitSale(sale);
    if (dt.quantity > 0) {
      dayTrade.detected = true;
      dayTrade.salesTotal += dt.gross;
      dayTrade.result += dt.result ?? 0;
      dayTrade.salesCount += 1;
    }
    if (swing.quantity <= 0) continue;
    const basket = sale.assetClass === 'FII' ? fiis : stocks;
    basket.salesTotal += swing.gross;
    basket.result += swing.result ?? 0;
    basket.salesCount += 1;
    if (sale.result == null) basket.salesWithoutCost += 1;
  }

  stocks.exempt = stocks.salesTotal <= EXEMPTION_LIMIT;
  stocks.exemptionRemaining = Math.max(0, EXEMPTION_LIMIT - stocks.salesTotal);
  stocks.estimatedTax = stocks.exempt
    ? 0
    : Math.max(0, stocks.result) * STOCK_TAX_RATE;
  fiis.estimatedTax = Math.max(0, fiis.result) * FII_TAX_RATE;
  unsupported.symbols.sort();

  return { month, stocks, fiis, dayTrade, unsupported, incomplete };
}

/** Meses com venda, do mais recente ao mais antigo. */
export function monthlyTaxHistory(
  transactions: LedgerTransactionLike[],
  assetTypes: AssetTypeMap = {},
): MonthTaxSummary[] {
  const sales = realizedSales(transactions, assetTypes);
  const months = [...new Set(sales.map((s) => s.month))].sort().reverse();
  return months.map((m) => summarizeMonth(m, sales));
}

/** Resumo de um mês específico (mesmo sem vendas — isentômetro do mês). */
export function monthTaxSummary(
  transactions: LedgerTransactionLike[],
  month: string,
  assetTypes: AssetTypeMap = {},
): MonthTaxSummary {
  return summarizeMonth(month, realizedSales(transactions, assetTypes));
}

// ---------------------------------------------------------------------------
// Simulador "e se eu vender?"
// ---------------------------------------------------------------------------

export interface SaleSimulationInput {
  symbol: string;
  quantity: number;
  /** Preço unitário da venda hipotética (cotação atual ou digitado). */
  price: number;
  /** Taxas estimadas da operação (editável pelo usuário). */
  fees: number;
  /** Hoje (YYYY-MM-DD, America/Sao_Paulo) — define o mês e o day trade. */
  today: string;
}

export interface SaleSimulation {
  symbol: string;
  assetClass: TaxAssetClass;
  unsupportedReason: string | null;
  quantity: number;
  price: number;
  gross: number;
  fees: number;
  /** Posição/custo médio atuais do livro-razão. */
  heldQuantity: number;
  averageCost: number | null;
  /** Resultado estimado da venda; null sem custo conhecido. */
  estimatedResult: number | null;
  /** Mês corrente antes/depois (cesta do ativo). */
  monthSalesBefore: number;
  monthSalesAfter: number;
  /** Só ações: isenção antes/depois e quanto ainda cabia isento. */
  exemptBefore: boolean | null;
  exemptAfter: boolean | null;
  exemptionRemainingBefore: number | null;
  /**
   * Imposto estimado ADICIONAL gerado por esta venda (imposto do mês
   * depois − imposto do mês antes, na cesta do ativo). Null quando o
   * resultado é desconhecido ou o ativo não é suportado.
   */
  estimatedTax: number | null;
  /** Bruto − taxas − imposto estimado adicional. */
  estimatedNet: number | null;
  warnings: string[];
}

export function simulateSale(
  transactions: LedgerTransactionLike[],
  input: SaleSimulationInput,
  assetTypes: AssetTypeMap = {},
): SaleSimulation {
  const symbol = input.symbol.toUpperCase().trim();
  const classified = classifySymbol(symbol, assetTypes[symbol]);
  const month = input.today.slice(0, 7);
  const summary = monthTaxSummary(transactions, month, assetTypes);
  const position = computePositions(transactions).find((p) => p.symbol === symbol);
  const heldQuantity = position && position.quantity > 0 ? position.quantity : 0;
  // Posição atual contém abertura sem custo real? Replay da parcela
  // desconhecida (mesma regra de realizedSales).
  let unknownQty = 0;
  let replayQty = 0;
  for (const t of [...transactions]
    .filter((x) => x.symbol.toUpperCase() === symbol)
    .sort((a, b) => (dateOnly(a.date) < dateOnly(b.date) ? -1 : 1))) {
    if (!Number.isFinite(t.quantity) || t.quantity <= 0) continue;
    if (t.type === 'BUY') {
      if (replayQty < 0) {
        const longQty = Math.max(0, replayQty + t.quantity);
        unknownQty = hasUnknownCostBasis(t) ? longQty : 0;
      } else if (hasUnknownCostBasis(t)) {
        unknownQty += t.quantity;
      }
      replayQty += t.quantity;
    } else {
      const before = replayQty;
      replayQty -= t.quantity;
      unknownQty =
        replayQty > 0 && before > 0 ? unknownQty * (replayQty / before) : 0;
    }
  }
  const hasUnknownCost = unknownQty > 1e-9;
  const averageCost =
    position && position.quantity > 0 && !hasUnknownCost
      ? position.averagePrice
      : null;

  const quantity =
    Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 0;
  const price = Number.isFinite(input.price) && input.price > 0 ? input.price : 0;
  const fees = Number.isFinite(input.fees) && input.fees > 0 ? input.fees : 0;
  const gross = quantity * price;
  const oversold = quantity > heldQuantity + 1e-9;
  const estimatedResult =
    averageCost == null || oversold || quantity <= 0
      ? null
      : gross - fees - quantity * averageCost;

  const warnings: string[] = [];
  if (classified.unsupportedReason) warnings.push(classified.unsupportedReason);
  if (oversold) {
    warnings.push(
      `Quantidade maior que a posição registrada (${heldQuantity}) — confira o livro-razão; resultado e imposto não são estimados sobre quantidade que você não tem registrada.`,
    );
  }
  if (hasUnknownCost) {
    warnings.push(
      'Abertura sem custo real (preço de fechamento) neste ativo — informe o preço médio real; resultado e imposto não calculados sobre referência.',
    );
  } else if (averageCost == null) {
    warnings.push('Sem custo médio conhecido no histórico — resultado e imposto não calculados.');
  }
  // Day trade: comprou o mesmo ativo hoje (TRADE) e venderia hoje.
  const boughtToday = transactions.some(
    (t) =>
      t.symbol.toUpperCase() === symbol &&
      t.type === 'BUY' &&
      isTrade(t) &&
      dateOnly(t.date) === input.today,
  );
  if (boughtToday && classified.assetClass !== 'NAO_SUPORTADO') {
    warnings.push(
      'Day trade detectado — compra do mesmo ativo hoje: fora do cálculo simplificado (20%, sem isenção, cesta separada).',
    );
  }

  const isStock = classified.assetClass === 'ACAO';
  const basket = isStock ? summary.stocks : summary.fiis;
  const monthSalesBefore = basket.salesTotal;
  const monthSalesAfter = monthSalesBefore + gross;

  let estimatedTax: number | null = null;
  if (classified.assetClass !== 'NAO_SUPORTADO' && estimatedResult != null) {
    const resultAfter = basket.result + estimatedResult;
    const taxAfter = isStock
      ? monthSalesAfter <= EXEMPTION_LIMIT
        ? 0
        : Math.max(0, resultAfter) * STOCK_TAX_RATE
      : Math.max(0, resultAfter) * FII_TAX_RATE;
    estimatedTax = Math.max(0, taxAfter - basket.estimatedTax);
  }

  return {
    symbol,
    assetClass: classified.assetClass,
    unsupportedReason: classified.unsupportedReason,
    quantity,
    price,
    gross,
    fees,
    heldQuantity,
    averageCost,
    estimatedResult,
    monthSalesBefore,
    monthSalesAfter,
    exemptBefore: isStock ? summary.stocks.exempt : null,
    exemptAfter: isStock ? monthSalesAfter <= EXEMPTION_LIMIT : null,
    exemptionRemainingBefore: isStock ? summary.stocks.exemptionRemaining : null,
    estimatedTax,
    estimatedNet: estimatedTax == null ? null : gross - fees - estimatedTax,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Relatório anual (apoio à declaração — não é a declaração)
// ---------------------------------------------------------------------------

export interface AnnualDividendLike {
  symbol: string;
  amount: number;
  amountPerShare: number;
  quantity?: number;
  date: string; // pagamento
  type: string; // DIVIDEND | JCP | RENDIMENTO
  status: string; // PAID | RECEIVED | ANNOUNCED | PREDICTED
  source?: string;
  importKey?: string;
}

export interface AnnualIncomeLine {
  symbol: string;
  dividends: number; // isentos (regra geral)
  jcp: number; // tributado na fonte
  fiiIncome: number; // rendimentos de FII
  total: number;
}

export interface AnnualReport {
  year: number;
  /** Posição em 31/12 do ano (quantidade > 0), com custo médio. */
  positions: { symbol: string; quantity: number; averagePrice: number; totalCost: number }[];
  income: AnnualIncomeLine[];
  incomeTotals: { dividends: number; jcp: number; fiiIncome: number; total: number };
  /** Primeira transação do histórico (null = sem histórico). */
  historyStart: string | null;
  /**
   * true quando o histórico não cobre o ano inteiro (começa dentro do
   * ano ou depois dele): a posição de 31/12 pode estar incompleta.
   */
  partialCoverage: boolean;
  /** Ativos em 31/12 cuja abertura não tem custo real (fechamento). */
  costUnknownSymbols: string[];
  warnings: string[];
}

export function annualReport(
  transactions: LedgerTransactionLike[],
  dividends: AnnualDividendLike[],
  year: number,
): AnnualReport {
  const yearEnd = `${year}-12-31`;
  const yearStart = `${year}-01-01`;
  const dates = transactions.map((t) => dateOnly(t.date)).sort();
  const historyStart = dates[0] ?? null;
  const partialCoverage = historyStart == null || historyStart > yearStart;

  const positions = computePositions(
    transactions.filter((t) => dateOnly(t.date) <= yearEnd),
  )
    .filter((p) => p.quantity > 0)
    .map((p) => ({
      symbol: p.symbol,
      quantity: p.quantity,
      averagePrice: p.averagePrice,
      totalCost: p.totalCost,
    }));

  const bySymbol = new Map<string, AnnualIncomeLine>();
  // Recebido = PAID/RECEIVED, deduplicado B3 × brapi (o mesmo provento
  // nas duas fontes não dobra no relatório da declaração).
  const received = dedupeDividends(
    dividends.filter((d) => isReceivedStatus(d.status)),
  );
  for (const d of received) {
    const date = dateOnly(d.date);
    if (date < yearStart || date > yearEnd) continue;
    const symbol = d.symbol.toUpperCase();
    const amount = dividendTotal(d);
    if (!(amount > 0)) continue;
    const line =
      bySymbol.get(symbol) ??
      { symbol, dividends: 0, jcp: 0, fiiIncome: 0, total: 0 };
    if (d.type === 'JCP') line.jcp += amount;
    else if (d.type === 'RENDIMENTO') line.fiiIncome += amount;
    else line.dividends += amount;
    line.total += amount;
    bySymbol.set(symbol, line);
  }
  const income = [...bySymbol.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
  const incomeTotals = income.reduce(
    (acc, l) => ({
      dividends: acc.dividends + l.dividends,
      jcp: acc.jcp + l.jcp,
      fiiIncome: acc.fiiIncome + l.fiiIncome,
      total: acc.total + l.total,
    }),
    { dividends: 0, jcp: 0, fiiIncome: 0, total: 0 },
  );

  const warnings: string[] = [];
  if (historyStart == null) {
    warnings.push('Sem transações no histórico — nada a relatar.');
  } else if (partialCoverage) {
    warnings.push(
      `Histórico começa em ${historyStart}: não cobre o ano de ${year} inteiro. A posição em 31/12 pode estar incompleta (compras anteriores não importadas não aparecem).`,
    );
  }
  const heldSymbols = new Set(positions.map((p) => p.symbol));
  const costUnknownSymbols = [
    ...new Set(
      transactions
        .filter(
          (t) =>
            t.type === 'BUY' &&
            dateOnly(t.date) <= yearEnd &&
            heldSymbols.has(t.symbol.toUpperCase()) &&
            hasUnknownCostBasis(t),
        )
        .map((t) => t.symbol.toUpperCase()),
    ),
  ].sort();
  if (costUnknownSymbols.length > 0) {
    warnings.push(
      `Custo médio de ${costUnknownSymbols.join(', ')} veio de abertura sem custo real (preço de fechamento do consolidado): confira o preço médio da corretora antes de declarar — o valor acima é referência, não custo.`,
    );
  }
  warnings.push(
    'Apoio à declaração, não é a declaração: confira com o informe da corretora/B3 e, em caso de dúvida, com um contador.',
  );

  return {
    year,
    positions,
    income,
    incomeTotals,
    historyStart,
    partialCoverage,
    costUnknownSymbols,
    warnings,
  };
}

const brl = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Texto copiável do relatório anual (colar na declaração/planilha). */
export function annualReportText(report: AnnualReport): string {
  const lines: string[] = [
    `Fluxy — apoio à declaração ${report.year + 1} (ano-base ${report.year})`,
    'Estimativa a partir do seu livro-razão. Não é a declaração; confira com o informe oficial.',
    '',
    `Posição em 31/12/${report.year}:`,
  ];
  if (report.positions.length === 0) lines.push('  (nenhuma posição registrada)');
  for (const p of report.positions) {
    lines.push(
      `  ${p.symbol}: ${p.quantity} un. × custo médio ${brl(p.averagePrice)} = ${brl(p.totalCost)}`,
    );
  }
  lines.push('', `Proventos pagos em ${report.year}:`);
  if (report.income.length === 0) lines.push('  (nenhum provento pago registrado)');
  for (const l of report.income) {
    const parts: string[] = [];
    if (l.dividends > 0) parts.push(`dividendos ${brl(l.dividends)}`);
    if (l.jcp > 0) parts.push(`JCP ${brl(l.jcp)}`);
    if (l.fiiIncome > 0) parts.push(`rendimentos FII ${brl(l.fiiIncome)}`);
    lines.push(`  ${l.symbol}: ${parts.join(' · ')} (total ${brl(l.total)})`);
  }
  const t = report.incomeTotals;
  lines.push(
    `  Totais: dividendos ${brl(t.dividends)} · JCP ${brl(t.jcp)} · rendimentos FII ${brl(t.fiiIncome)} · geral ${brl(t.total)}`,
  );
  for (const w of report.warnings) lines.push('', `Aviso: ${w}`);
  return lines.join('\n');
}
