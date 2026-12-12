import { describe, expect, it } from 'vitest';
import {
  buildCorrection,
  buildIncomeEvents,
  buildInverseCorrection,
  computePositions,
  conferenceState,
  diffPositions,
  goalProgress,
  incomeSummary,
  monthlyIncome,
  positionAt,
  projectNext12Months,
  sanitizeSnapshot,
  suggestCorrections,
  type IncomeDividendLike,
  type IncomeTransactionLike,
} from '../../src/lib/ledger';

// Fixtures 100% sintéticas — nenhum dado real.

function diffFor(computedQty: number, officialQty: number, avg?: number, officialAvg?: number) {
  return diffPositions(
    computedQty > 0
      ? [{ symbol: 'PETR4', quantity: computedQty, averagePrice: avg ?? 30, totalCost: computedQty * (avg ?? 30) }]
      : [],
    [{ symbol: 'PETR4', quantity: officialQty, averagePrice: officialAvg }],
  )[0]!;
}

describe('correção guiada — sugestões', () => {
  it('split 2×1 é a sugestão recomendada quando a oficial dobra', () => {
    const s = suggestCorrections(diffFor(100, 200));
    expect(s[0]).toMatchObject({ kind: 'SPLIT', factor: 2, quantity: 100, price: 0, recommended: true });
    expect(s.map((x) => x.kind)).toContain('MISSING_BUY');
    expect(s[s.length - 1]!.kind).toBe('IGNORE');
  });

  it('grupamento 10×1 quando a oficial é um décimo', () => {
    const s = suggestCorrections(diffFor(1000, 100));
    expect(s[0]).toMatchObject({ kind: 'REVERSE_SPLIT', factor: 10, quantity: 900, type: 'SELL', recommended: true });
  });

  it('fração pequena a mais sugere bonificação; só-oficial sugere compra faltante', () => {
    expect(suggestCorrections(diffFor(100, 106)).find((x) => x.recommended)?.kind).toBe('BONUS');
    const soOficial = suggestCorrections(diffFor(0, 50), { closingPrice: 41 });
    expect(soOficial.find((x) => x.recommended)).toMatchObject({ kind: 'MISSING_BUY', quantity: 50, price: 41 });
    expect(soOficial.map((x) => x.kind)).not.toContain('BONUS');
  });

  it('só-calculada sugere venda faltante; custo médio divergente só ignorar', () => {
    expect(suggestCorrections(diffFor(80, 0)).find((x) => x.recommended)).toMatchObject({
      kind: 'MISSING_SELL',
      quantity: 80,
    });
    const custo = suggestCorrections(diffFor(100, 100, 30, 32));
    expect(custo).toHaveLength(1);
    expect(custo[0]).toMatchObject({ kind: 'IGNORE', recommended: true });
  });
});

describe('correção guiada — lançamento auditável e reversão', () => {
  it('split lança BUY a custo zero com origem ajuste-conferencia e fecha o diff', () => {
    const tx = buildCorrection({
      symbol: 'PETR4', kind: 'SPLIT', quantity: 100, price: 99, factor: 2,
      date: '2026-01-10', nonce: 'n1',
    });
    expect(tx).toMatchObject({
      type: 'BUY', price: 0, source: 'ajuste-conferencia', eventType: 'SPLIT',
      importKey: 'ajuste-conferencia:PETR4:SPLIT:n1',
    });
    const positions = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 100, price: 30, date: '2025-01-01' },
      tx,
    ]);
    // Quantidade dobra, custo total conserva, preço médio cai pela metade.
    expect(positions[0]).toMatchObject({ quantity: 200, totalCost: 3000, averagePrice: 15 });
  });

  it('compra faltante exige preço real; bonificação aceita custo atribuído', () => {
    expect(() =>
      buildCorrection({ symbol: 'PETR4', kind: 'MISSING_BUY', quantity: 10, price: 0, date: '2026-01-10', nonce: 'n2' }),
    ).toThrow(/preço real/);
    const bonus = buildCorrection({
      symbol: 'PETR4', kind: 'BONUS', quantity: 6, price: 12.5, date: '2026-01-10', nonce: 'n3',
    });
    expect(bonus).toMatchObject({ type: 'BUY', price: 12.5, eventType: 'BONUS' });
  });

  it('inversa desfaz sem apagar: split vira grupamento e o saldo volta', () => {
    const tx = buildCorrection({
      symbol: 'PETR4', kind: 'SPLIT', quantity: 100, price: 0, factor: 2,
      date: '2026-01-10', nonce: 'n1',
    });
    const inverse = buildInverseCorrection(tx, '2026-01-11', 'n4');
    expect(inverse).toMatchObject({ type: 'SELL', eventType: 'REVERSE_SPLIT', quantity: 100 });
    const positions = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 100, price: 30, date: '2025-01-01' },
      tx,
      inverse,
    ]);
    expect(positions[0]).toMatchObject({ quantity: 100, totalCost: 3000 });
  });

  it('grupamento e par saída+entrada de split conservam o custo total', () => {
    const grupamento = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 1000, price: 3, date: '2025-01-01' },
      { symbol: 'PETR4', type: 'SELL', quantity: 900, price: 0, date: '2025-06-01', eventType: 'REVERSE_SPLIT' },
    ]);
    expect(grupamento[0]).toMatchObject({ quantity: 100, totalCost: 3000, averagePrice: 30 });

    const parSplit = computePositions([
      { symbol: 'BBAS3', type: 'BUY', quantity: 200, price: 25, date: '2025-01-01' },
      { symbol: 'BBAS3', type: 'SELL', quantity: 200, price: 0, date: '2025-07-01', eventType: 'SPLIT' },
      { symbol: 'BBAS3', type: 'BUY', quantity: 400, price: 0, date: '2025-07-01', eventType: 'SPLIT' },
    ]);
    expect(parSplit[0]).toMatchObject({ quantity: 400, totalCost: 5000, averagePrice: 12.5 });
  });

  it('selo: diff zerado ou só ignoradas registradas = conferida', () => {
    const diffs = diffPositions(
      [{ symbol: 'PETR4', quantity: 100, averagePrice: 30, totalCost: 3000 }],
      [{ symbol: 'PETR4', quantity: 200 }],
    );
    expect(conferenceState(diffs, []).isConferred).toBe(false);
    const state = conferenceState(diffs, [{ symbol: 'PETR4', registeredAt: '2026-01-10T12:00:00Z' }]);
    expect(state.isConferred).toBe(true);
    expect(state.open).toHaveLength(0);
    expect(state.ignoredDiffs).toHaveLength(1);
    expect(conferenceState([], []).isConferred).toBe(false);
  });

  it('snapshot sanitizado não carrega undefined para o Firestore', () => {
    const clean = sanitizeSnapshot({
      sourceLabel: 'Posição oficial da B3',
      importedAt: '2026-01-10T12:00:00Z',
      positions: [{ symbol: 'PETR4', quantity: 100, closingPrice: undefined }],
      ignored: [{ symbol: 'PETR4', registeredAt: '2026-01-10T12:00:00Z' }],
    });
    expect(JSON.stringify(clean)).not.toContain('undefined');
    expect(clean.positions[0]).toEqual({ symbol: 'PETR4', quantity: 100 });
    expect(clean.conferredAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------

const TXS: IncomeTransactionLike[] = [
  { symbol: 'PETR4', type: 'BUY', quantity: 100, date: '2025-01-15T12:00:00.000Z' },
  { symbol: 'PETR4', type: 'BUY', quantity: 100, date: '2025-06-10' },
  { symbol: 'PETR4', type: 'SELL', quantity: 50, date: '2025-09-01' },
  { symbol: 'KNRI11', type: 'BUY', quantity: 40, date: '2025-02-01' },
];

const DIVS: IncomeDividendLike[] = [
  // Pago quando detinha 100 (antes da 2ª compra): total = 0,50 × 100.
  { id: 'd1', symbol: 'PETR4', amount: 999, amountPerShare: 0.5, date: '2025-03-20', dataCom: '2025-03-01', type: 'DIVIDEND', status: 'PAID', source: 'brapi' },
  // Mesmo provento importado do extrato B3: vence a brapi, total do extrato.
  { id: 'd1b', symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2025-03-20', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
  // Pago detendo 200: 1,00 × 200.
  { id: 'd2', symbol: 'PETR4', amount: 0, amountPerShare: 1, date: '2025-08-20', dataCom: '2025-08-01', type: 'JCP', status: 'PAID', source: 'brapi' },
  // Anunciado futuro, data-com passada detendo 150 (após a venda).
  { id: 'd3', symbol: 'PETR4', amount: 0, amountPerShare: 2, date: '2026-01-20', dataCom: '2025-12-01', type: 'DIVIDEND', status: 'ANNOUNCED', source: 'brapi' },
  // Antes de deter KNRI11: não é renda do usuário.
  { id: 'd4', symbol: 'KNRI11', amount: 0, amountPerShare: 1, date: '2025-01-15', dataCom: '2025-01-10', type: 'RENDIMENTO', status: 'PAID', source: 'brapi' },
  { id: 'd5', symbol: 'KNRI11', amount: 0, amountPerShare: 0.9, date: '2025-12-15', dataCom: '2025-11-28', type: 'RENDIMENTO', status: 'PAID', source: 'brapi' },
];

describe('salário de dividendos — posição na data-com e eventos', () => {
  it('positionAt soma compras e vendas até o dia, inclusive', () => {
    expect(positionAt(TXS, 'PETR4', '2025-01-14')).toBe(0);
    expect(positionAt(TXS, 'PETR4', '2025-01-15')).toBe(100);
    expect(positionAt(TXS, 'PETR4', '2025-12-01')).toBe(150);
  });

  it('extrato B3 vence a brapi e entra pelo total registrado', () => {
    const events = buildIncomeEvents(DIVS, TXS, '2025-12-20');
    const marco = events.filter((e) => e.paymentDate === '2025-03-20');
    expect(marco).toHaveLength(1);
    expect(marco[0]).toMatchObject({ origin: 'b3', total: 50, kind: 'recebido', certainty: 'fato' });
  });

  it('brapi calcula por cota × posição na data-com; sem posição, fora', () => {
    const events = buildIncomeEvents(DIVS, TXS, '2025-12-20');
    expect(events.find((e) => e.id === 'd2')).toMatchObject({ total: 200, quantityAtRecord: 200 });
    expect(events.find((e) => e.id === 'd4')).toBeUndefined();
    expect(events.find((e) => e.id === 'd5')).toMatchObject({ total: 36, quantityAtRecord: 40 });
  });

  it('pagamento futuro é anunciado (fato), com posição da data-com', () => {
    const events = buildIncomeEvents(DIVS, TXS, '2025-12-20');
    expect(events.find((e) => e.id === 'd3')).toMatchObject({
      kind: 'anunciado', total: 300, quantityAtRecord: 150, certainty: 'fato',
    });
  });
});

describe('salário de dividendos — fluxo, resumo, projeção e meta', () => {
  const events = buildIncomeEvents(DIVS, TXS, '2025-12-20');

  it('fluxo mensal por data de pagamento, com meses zerados', () => {
    const flow = monthlyIncome(events, '2025-03', '2025-05');
    expect(flow).toEqual([
      { month: '2025-03', recebido: 50, anunciado: 0 },
      { month: '2025-04', recebido: 0, anunciado: 0 },
      { month: '2025-05', recebido: 0, anunciado: 0 },
    ]);
  });

  it('resumo: mês atual, média de 12 meses e próximos pagamentos', () => {
    const s = incomeSummary(events, '2025-12-20');
    expect(s.currentMonthRecebido).toBe(36);
    expect(s.currentMonthAnunciado).toBe(0);
    expect(s.last12Recebido).toBe(50 + 200 + 36);
    expect(s.monthlyAverage12).toBeCloseTo(286 / s.historyMonths); // média ÷ meses reais de histórico
    expect(s.nextPayments.map((e) => e.id)).toEqual(['d3']);
  });

  it('projeção repete o mesmo mês do ano anterior × posição atual', () => {
    const p = projectNext12Months(DIVS, TXS, '2025-12-20');
    expect(p.months).toHaveLength(12);
    expect(p.months[0]!.month).toBe('2026-01');
    // Mar/2026 ← mar/2025: 0,50/cota × 150 atuais = 75 (sem duplicar B3×brapi).
    expect(p.months.find((m) => m.month === '2026-03')!.estimated).toBe(75);
    // Ago/2026 ← ago/2025: 1,00 × 150 = 150. Dez/2026 ← dez/2025: 0,90 × 40 = 36.
    expect(p.months.find((m) => m.month === '2026-08')!.estimated).toBe(150);
    expect(p.months.find((m) => m.month === '2026-12')!.estimated).toBe(36);
    // Anunciado futuro (jan/2026) não entra na base da estimativa.
    expect(p.months[0]!.estimated).toBe(0);
    expect(p.total12).toBe(75 + 150 + 36);
    expect(p.basis).toMatch(/Estimativa/);
  });

  it('progresso da meta mensal', () => {
    expect(goalProgress(250, 1000)).toEqual({ pct: 0.25, remaining: 750, reached: false });
    expect(goalProgress(1200, 1000)).toMatchObject({ pct: 1.2, remaining: 0, reached: true });
    expect(goalProgress(250, null).pct).toBeNull();
    expect(goalProgress(250, 0).pct).toBeNull();
  });
});
