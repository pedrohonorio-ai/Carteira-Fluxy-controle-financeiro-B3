/**
 * Posição calculada a partir das transações (preço médio) e diff contra a
 * posição oficial importada — o coração do "conferir com a B3".
 *
 * Regras do preço médio (mesmas do recalculateAsset, que passa a usar
 * esta função como referência):
 * - Compra: custo += quantidade × preço + taxas.
 * - Venda: quantidade cai e o custo cai proporcionalmente ao preço médio
 *   vigente (taxas da venda não mudam o preço médio do que restou).
 * - Evento corporativo (bonificação/desdobramento/grupamento) entra como
 *   BUY/SELL de preço 0 ou custo atribuído: quantidade muda, custo total
 *   só muda pelo custo atribuído — o preço médio se ajusta sozinho.
 *   Na saída de split/grupamento o custo total se conserva (não é venda);
 *   na saída de bonificação sai o custo atribuído da entrada.
 */

import type { OfficialPosition } from './types';

export interface LedgerTransactionLike {
  symbol: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  fees?: number;
  date: string;
  eventType?: string;
  source?: string;
  importKey?: string;
  /**
   * false = o preço é referência (fechamento do consolidado), NÃO custo
   * real. Abertura legada (importKey b3-abertura:* sem a flag) também é
   * tratada como sem custo real — ver hasUnknownCostBasis.
   */
  costBasisKnown?: boolean;
}

/** Prefixo da importKey da abertura de carteira pelo consolidado. */
export const OPENING_IMPORT_KEY_PREFIX = 'b3-abertura:';

/**
 * A transação entrou sem custo real conhecido? Abertura pelo preço de
 * fechamento (costBasisKnown=false) ou abertura legada gravada antes da
 * flag existir. Nesses casos PM/lucro/XIRR/YoC/DY/IR derivados do preço
 * de abertura seriam número enganoso — a base é incompleta até o usuário
 * informar o preço médio real (nova abertura editada na prévia).
 */
export function hasUnknownCostBasis(t: {
  costBasisKnown?: boolean;
  importKey?: string;
}): boolean {
  if (t.costBasisKnown === false) return true;
  return (
    t.costBasisKnown !== true &&
    typeof t.importKey === 'string' &&
    t.importKey.startsWith(OPENING_IMPORT_KEY_PREFIX)
  );
}

export interface ComputedPosition {
  symbol: string;
  quantity: number;
  averagePrice: number;
  totalCost: number;
}

export function computePositions(transactions: LedgerTransactionLike[]): ComputedPosition[] {
  const sorted = [...transactions].sort((a, b) =>
    a.date === b.date ? 0 : a.date < b.date ? -1 : 1,
  );
  const bySymbol = new Map<string, { quantity: number; totalCost: number }>();
  for (const t of sorted) {
    // Guarda: quantidade/preço/taxas não-finitos ou negativos nunca
    // viram PM NaN/Infinity — a linha inválida é ignorada aqui e
    // sinalizada nas telas de conferência, não propagada como número.
    if (!Number.isFinite(t.quantity) || t.quantity <= 0) continue;
    const price = Number.isFinite(t.price) && t.price > 0 ? t.price : 0;
    const fees = Number.isFinite(t.fees) && (t.fees as number) > 0 ? (t.fees as number) : 0;
    const symbol = t.symbol.toUpperCase();
    const pos = bySymbol.get(symbol) ?? { quantity: 0, totalCost: 0 };
    if (t.type === 'BUY') {
      if (pos.quantity < 0) {
        // Recompra depois de venda maior que a posição: a parte que só
        // cobre o saldo negativo não cria custo de posição longa; só o
        // excedente entra, ao preço da recompra (senão o PM dobrava:
        // vender 15 de 10 e recomprar 10 a R$ 20 dava PM R$ 40).
        const longQty = Math.max(0, pos.quantity + t.quantity);
        pos.totalCost = longQty * price + (longQty > 0 ? fees * (longQty / t.quantity) : 0);
        pos.quantity += t.quantity;
      } else {
        pos.totalCost += t.quantity * price + fees;
        pos.quantity += t.quantity;
      }
    } else if (t.eventType === 'SPLIT' || t.eventType === 'REVERSE_SPLIT') {
      // Desdobramento/grupamento (inclusive o par saída+entrada do
      // extrato e a correção guiada): a quantidade muda, o custo total
      // se CONSERVA — sem isto, um grupamento "venderia" o custo junto.
      // Mesmo zerando a quantidade (par saída+entrada), o custo aguarda
      // a entrada seguinte; a saída final zera se a posição encerrar.
      pos.quantity -= t.quantity;
    } else if (t.eventType === 'BONUS') {
      // Saída de bonificação (reversão de ajuste): remove o custo
      // atribuído que a entrada tinha somado.
      pos.quantity -= t.quantity;
      pos.totalCost = Math.max(0, pos.totalCost - t.quantity * price);
      if (pos.quantity <= 0) pos.totalCost = 0;
    } else {
      const avg = pos.quantity > 0 ? pos.totalCost / pos.quantity : 0;
      pos.quantity -= t.quantity;
      pos.totalCost = pos.quantity > 0 ? pos.quantity * avg : 0;
    }
    bySymbol.set(symbol, pos);
  }
  return [...bySymbol.entries()]
    .map(([symbol, pos]) => ({
      symbol,
      quantity: pos.quantity,
      totalCost: pos.quantity > 0 ? pos.totalCost : 0,
      averagePrice: pos.quantity > 0 ? pos.totalCost / pos.quantity : 0,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

// ---------------------------------------------------------------------------
// Diff × posição oficial
// ---------------------------------------------------------------------------

export type DiffStatus = 'ok' | 'divergente' | 'so-oficial' | 'so-calculada';

export interface PositionDiff {
  symbol: string;
  status: DiffStatus;
  computedQuantity: number;
  officialQuantity: number;
  quantityDelta: number; // oficial − calculada
  computedAveragePrice: number | null;
  officialAveragePrice: number | null;
  averagePriceDelta: number | null; // oficial − calculado (quando há os dois)
  /** Causa provável, quando detectável — texto para o usuário, não veredito. */
  probableCause: string | null;
}

const QTY_TOLERANCE = 1e-6;

function probableCauseFor(
  computed: ComputedPosition | undefined,
  official: OfficialPosition | undefined,
): string | null {
  if (!computed && official) {
    return 'Está na posição oficial e não no seu histórico: compra ou transferência anterior ao período importado, ou evento corporativo não lançado.';
  }
  if (computed && !official) {
    return 'Está no seu histórico e não na posição oficial: venda ou transferência de saída não lançada, ou posição já encerrada na B3.';
  }
  if (!computed || !official) return null;

  const delta = official.quantity - computed.quantity;
  if (Math.abs(delta) > QTY_TOLERANCE && computed.quantity > 0) {
    const ratio = official.quantity / computed.quantity;
    const rounded = Math.round(ratio);
    if (rounded >= 2 && Math.abs(ratio - rounded) < 0.01) {
      return `Quantidade oficial é ${rounded}× a calculada — provável desdobramento (split) não lançado.`;
    }
    if (ratio > 0 && ratio < 1) {
      const inverse = Math.round(1 / ratio);
      if (inverse >= 2 && Math.abs(1 / ratio - inverse) < 0.01) {
        return `Quantidade oficial é 1/${inverse} da calculada — provável grupamento não lançado.`;
      }
    }
    if (delta > 0 && delta / computed.quantity <= 0.25) {
      return 'Oficial maior que a calculada em fração pequena — provável bonificação ou subscrição não lançada.';
    }
    if (delta > 0) {
      return 'Oficial maior que a calculada — compra ou transferência de entrada faltando no histórico.';
    }
    return 'Oficial menor que a calculada — venda ou transferência de saída faltando no histórico.';
  }

  if (
    official.averagePrice != null &&
    Math.abs(official.averagePrice - computed.averagePrice) >
      Math.max(0.01, computed.averagePrice * 0.005)
  ) {
    return 'Quantidade confere, custo médio não: taxas não lançadas, custo atribuído de bonificação ou preço de transferência sem custo.';
  }
  return null;
}

/**
 * Compara posição calculada × oficial ativo a ativo. Posição calculada
 * zerada (encerrada) e ausente na oficial conta como "ok" e nem aparece
 * se `onlyDivergences` — por padrão devolve tudo, ordenado por ativo.
 */
export function diffPositions(
  computed: ComputedPosition[],
  official: OfficialPosition[],
  options: { onlyDivergences?: boolean } = {},
): PositionDiff[] {
  const computedMap = new Map(computed.map((p) => [p.symbol.toUpperCase(), p]));
  const officialMap = new Map(official.map((p) => [p.symbol.toUpperCase(), p]));
  const symbols = [...new Set([...computedMap.keys(), ...officialMap.keys()])].sort();

  const diffs: PositionDiff[] = [];
  for (const symbol of symbols) {
    const c = computedMap.get(symbol);
    const o = officialMap.get(symbol);
    const computedQty = c?.quantity ?? 0;
    const officialQty = o?.quantity ?? 0;

    // Encerrada dos dois lados: nada a conferir.
    if (Math.abs(computedQty) <= QTY_TOLERANCE && Math.abs(officialQty) <= QTY_TOLERANCE) continue;

    const qtyMatches = Math.abs(officialQty - computedQty) <= QTY_TOLERANCE;
    const avgDelta =
      o?.averagePrice != null && c ? o.averagePrice - c.averagePrice : null;
    const avgMatches =
      avgDelta == null || Math.abs(avgDelta) <= Math.max(0.01, (c?.averagePrice ?? 0) * 0.005);

    let status: DiffStatus;
    if (!c || Math.abs(computedQty) <= QTY_TOLERANCE) status = 'so-oficial';
    else if (!o) status = 'so-calculada';
    else if (qtyMatches && avgMatches) status = 'ok';
    else status = 'divergente';

    diffs.push({
      symbol,
      status,
      computedQuantity: computedQty,
      officialQuantity: officialQty,
      quantityDelta: officialQty - computedQty,
      computedAveragePrice: c && computedQty > 0 ? c.averagePrice : null,
      officialAveragePrice: o?.averagePrice ?? null,
      averagePriceDelta: avgDelta,
      probableCause: status === 'ok' ? null : probableCauseFor(c, o),
    });
  }

  return options.onlyDivergences ? diffs.filter((d) => d.status !== 'ok') : diffs;
}
