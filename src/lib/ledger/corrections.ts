/**
 * Correção guiada do diff × posição oficial (Onda A, rodada 2).
 *
 * Princípio: divergência se resolve lançando uma transação nova e
 * auditável (origem 'ajuste-conferencia'), nunca editando o histórico em
 * silêncio. Toda correção é reversível lançando a transação inversa
 * (buildInverseCorrection) — o histórico guarda os dois lançamentos.
 *
 * Ações oferecidas por divergência:
 * - Evento corporativo: desdobramento/grupamento (com fator) ou
 *   bonificação (com custo atribuído opcional), preço 0/custo atribuído.
 * - Compra/venda faltante: pré-preenchida com a diferença de quantidade;
 *   o usuário confirma data e preço (custo fiscal depende disso).
 * - Ignorar com registro: a divergência sai da lista, mas fica gravada
 *   na conferência (quem ignorou, quando) e pode ser desfeita.
 */

import type { PositionDiff } from './positions';
import type { ImportedTransaction, LedgerEventType, OfficialPosition } from './types';

export type CorrectionKind =
  | 'SPLIT'
  | 'REVERSE_SPLIT'
  | 'BONUS'
  | 'MISSING_BUY'
  | 'MISSING_SELL'
  | 'IGNORE';

export interface CorrectionSuggestion {
  kind: CorrectionKind;
  label: string;
  description: string;
  /** Fator do evento (2 = desdobramento 2×1; 10 = grupamento 10×1). */
  factor: number | null;
  /** Quantidade pré-preenchida do lançamento (editável na tela). */
  quantity: number;
  /** Preço pré-preenchido (0 em evento sem custo; editável). */
  price: number;
  type: 'BUY' | 'SELL' | null;
  eventType: LedgerEventType | null;
  recommended: boolean;
}

const EPS = 1e-6;

function ratioIsInteger(ratio: number): number | null {
  const rounded = Math.round(ratio);
  return rounded >= 2 && Math.abs(ratio - rounded) < 0.01 ? rounded : null;
}

/**
 * Sugestões de correção para uma divergência, da mais provável para a
 * menos. `closingPrice` (fechamento da posição oficial, quando houver)
 * pré-preenche o preço da compra/venda faltante — é só um ponto de
 * partida; o custo certo é o da operação real, que o usuário confirma.
 */
export function suggestCorrections(
  diff: PositionDiff,
  options: { closingPrice?: number | null } = {},
): CorrectionSuggestion[] {
  const suggestions: CorrectionSuggestion[] = [];
  const delta = diff.quantityDelta;
  const computed = diff.computedQuantity;
  const official = diff.officialQuantity;
  const fallbackPrice = options.closingPrice ?? diff.computedAveragePrice ?? 0;

  if (delta > EPS) {
    const splitFactor = computed > EPS ? ratioIsInteger(official / computed) : null;
    if (splitFactor) {
      suggestions.push({
        kind: 'SPLIT',
        label: `Desdobramento ${splitFactor}×1`,
        description: `A posição oficial é ${splitFactor}× a calculada. Lança a entrada de ${delta} cotas a custo zero — o custo total não muda, o preço médio se ajusta.`,
        factor: splitFactor,
        quantity: delta,
        price: 0,
        type: 'BUY',
        eventType: 'SPLIT',
        recommended: true,
      });
    }
    if (computed > EPS) {
      suggestions.push({
        kind: 'BONUS',
        label: 'Bonificação em ativos',
        description: `Lança a entrada de ${delta} cotas de bonificação. Se a empresa atribuiu custo às cotas bonificadas, informe o custo por cota; senão, fica zero.`,
        factor: null,
        quantity: delta,
        price: 0,
        type: 'BUY',
        eventType: 'BONUS',
        recommended: !splitFactor && delta / computed <= 0.25,
      });
    }
    suggestions.push({
      kind: 'MISSING_BUY',
      label: computed <= EPS ? 'Compra ou transferência de entrada faltante' : 'Compra faltante',
      description: `Lança uma compra de ${delta} cotas que não estava no histórico. Confira a data e o preço reais da operação — eles definem seu custo médio.`,
      factor: null,
      quantity: delta,
      price: fallbackPrice,
      type: 'BUY',
      eventType: 'TRADE',
      recommended: computed <= EPS || (!splitFactor && delta / Math.max(computed, EPS) > 0.25),
    });
  } else if (delta < -EPS) {
    const missing = -delta;
    const reverseFactor =
      official > EPS ? ratioIsInteger(computed / official) : null;
    if (reverseFactor) {
      suggestions.push({
        kind: 'REVERSE_SPLIT',
        label: `Grupamento ${reverseFactor}×1`,
        description: `A posição oficial é 1/${reverseFactor} da calculada. Lança a saída de ${missing} cotas a custo zero — o custo total não muda, o preço médio se ajusta. Não conta como venda.`,
        factor: reverseFactor,
        quantity: missing,
        price: 0,
        type: 'SELL',
        eventType: 'REVERSE_SPLIT',
        recommended: true,
      });
    }
    suggestions.push({
      kind: 'MISSING_SELL',
      label: official <= EPS ? 'Venda ou transferência de saída faltante' : 'Venda faltante',
      description: `Lança uma venda de ${missing} cotas que não estava no histórico. Confira a data e o preço reais da operação.`,
      factor: null,
      quantity: missing,
      price: fallbackPrice,
      type: 'SELL',
      eventType: 'TRADE',
      recommended: !reverseFactor,
    });
  }

  suggestions.push({
    kind: 'IGNORE',
    label: 'Ignorar com registro',
    description:
      Math.abs(delta) <= EPS
        ? 'A quantidade confere; só o custo médio diverge (taxas ou custo atribuído). Ignorar registra a decisão na conferência e pode ser desfeito.'
        : 'Mantém a divergência como está, com registro na conferência. Pode ser desfeito a qualquer momento.',
    factor: null,
    quantity: 0,
    price: 0,
    type: null,
    eventType: null,
    recommended: Math.abs(delta) <= EPS,
  });

  return suggestions;
}

export interface CorrectionInput {
  symbol: string;
  kind: Exclude<CorrectionKind, 'IGNORE'>;
  quantity: number;
  price: number;
  factor?: number | null;
  /** Data do lançamento (YYYY-MM-DD) — a data real do evento/operação. */
  date: string;
  /** Identificador único do lançamento (ex.: timestamp), p/ a chave de auditoria. */
  nonce: string;
  note?: string;
}

const KIND_LABEL: Record<Exclude<CorrectionKind, 'IGNORE'>, string> = {
  SPLIT: 'desdobramento',
  REVERSE_SPLIT: 'grupamento',
  BONUS: 'bonificação',
  MISSING_BUY: 'compra faltante',
  MISSING_SELL: 'venda faltante',
};

/**
 * Monta a transação auditável da correção. Lança Error (mensagem para o
 * usuário) se os dados não fecham — a tela mostra e nada é gravado.
 */
export function buildCorrection(input: CorrectionInput): ImportedTransaction & { note: string } {
  const symbol = input.symbol.toUpperCase().trim();
  if (!symbol) throw new Error('Ativo não informado.');
  if (!(input.quantity > 0)) throw new Error('A quantidade do ajuste precisa ser maior que zero.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('Informe a data do ajuste.');
  if (input.price < 0) throw new Error('O preço não pode ser negativo.');
  if (
    (input.kind === 'MISSING_BUY' || input.kind === 'MISSING_SELL') &&
    !(input.price > 0)
  ) {
    throw new Error(
      'Informe o preço real da operação faltante — sem ele o custo médio fica errado.',
    );
  }

  const isBuy = input.kind === 'SPLIT' || input.kind === 'BONUS' || input.kind === 'MISSING_BUY';
  const eventType: LedgerEventType =
    input.kind === 'MISSING_BUY' || input.kind === 'MISSING_SELL' ? 'TRADE' : input.kind;
  // Desdobramento/grupamento nunca têm custo: o custo total se conserva.
  const price = input.kind === 'SPLIT' || input.kind === 'REVERSE_SPLIT' ? 0 : input.price;
  const factorText =
    input.factor && (input.kind === 'SPLIT' || input.kind === 'REVERSE_SPLIT')
      ? ` ${input.factor}×1`
      : '';
  const note =
    input.note?.trim() ||
    `Ajuste de conferência: ${KIND_LABEL[input.kind]}${factorText} de ${symbol} para fechar com a posição oficial.`;

  return {
    symbol,
    type: isBuy ? 'BUY' : 'SELL',
    quantity: input.quantity,
    price,
    fees: 0,
    date: input.date,
    source: 'ajuste-conferencia',
    eventType,
    importKey: `ajuste-conferencia:${symbol}:${input.kind}:${input.nonce}`,
    rawMovement: note,
    note,
  };
}

/**
 * Transação inversa que desfaz uma correção sem apagar nada do
 * histórico: os dois lançamentos ficam visíveis e se anulam.
 */
export function buildInverseCorrection(
  correction: ImportedTransaction,
  date: string,
  nonce: string,
): ImportedTransaction & { note: string } {
  const inverseEvent: LedgerEventType =
    correction.eventType === 'SPLIT'
      ? 'REVERSE_SPLIT'
      : correction.eventType === 'REVERSE_SPLIT'
        ? 'SPLIT'
        : correction.eventType;
  const note = `Desfaz ajuste de conferência anterior (${correction.rawMovement ?? correction.eventType} de ${correction.symbol}).`;
  return {
    symbol: correction.symbol,
    type: correction.type === 'BUY' ? 'SELL' : 'BUY',
    quantity: correction.quantity,
    price: correction.price,
    fees: 0,
    date,
    source: 'ajuste-conferencia',
    eventType: inverseEvent,
    importKey: `ajuste-conferencia:${correction.symbol}:DESFAZ:${nonce}`,
    rawMovement: note,
    note,
  };
}

// ---------------------------------------------------------------------------
// Conferência persistida (última posição oficial + ignoradas + selo)
// ---------------------------------------------------------------------------

export interface IgnoredDivergence {
  symbol: string;
  /** ISO — quando o usuário decidiu ignorar. */
  registeredAt: string;
  note?: string;
}

export interface OfficialSnapshot {
  /** Origem legível (ex.: "Posição oficial da B3 (conferência)"). */
  sourceLabel: string;
  fileName?: string;
  /** ISO — quando o arquivo foi importado para conferência. */
  importedAt: string;
  positions: OfficialPosition[];
  ignored: IgnoredDivergence[];
  /** ISO — quando o diff zerou contra esta posição (selo). Null = aberto. */
  conferredAt?: string | null;
}

export interface ConferenceState {
  /** Divergências ainda abertas (sem as ignoradas com registro). */
  open: PositionDiff[];
  /** Divergências ignoradas com registro (continuam existindo). */
  ignoredDiffs: PositionDiff[];
  /** Diff zerado (ou só ignoradas registradas) contra a posição oficial. */
  isConferred: boolean;
}

export function conferenceState(
  diffs: PositionDiff[],
  ignored: IgnoredDivergence[],
): ConferenceState {
  const ignoredSymbols = new Set(ignored.map((i) => i.symbol.toUpperCase()));
  const divergences = diffs.filter((d) => d.status !== 'ok');
  const open = divergences.filter((d) => !ignoredSymbols.has(d.symbol));
  const ignoredDiffs = divergences.filter((d) => ignoredSymbols.has(d.symbol));
  return {
    open,
    ignoredDiffs,
    isConferred: diffs.length > 0 && open.length === 0,
  };
}

/** Remove campos undefined antes de gravar no Firestore (que os rejeita). */
export function sanitizeSnapshot(snapshot: OfficialSnapshot): OfficialSnapshot {
  return {
    sourceLabel: snapshot.sourceLabel,
    ...(snapshot.fileName ? { fileName: snapshot.fileName } : {}),
    importedAt: snapshot.importedAt,
    positions: snapshot.positions.map((p) => ({
      symbol: p.symbol,
      quantity: p.quantity,
      ...(p.averagePrice != null ? { averagePrice: p.averagePrice } : {}),
      ...(p.closingPrice != null ? { closingPrice: p.closingPrice } : {}),
      ...(p.name ? { name: p.name } : {}),
      ...(p.institution ? { institution: p.institution } : {}),
    })),
    ignored: snapshot.ignored.map((i) => ({
      symbol: i.symbol,
      registeredAt: i.registeredAt,
      ...(i.note ? { note: i.note } : {}),
    })),
    conferredAt: snapshot.conferredAt ?? null,
  };
}
