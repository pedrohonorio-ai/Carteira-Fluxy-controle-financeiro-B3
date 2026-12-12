/**
 * Correção frente 2/3 (2026-12-12) — telas e cálculos:
 * provento sem dupla multiplicação, rótulos honestos, guardas de
 * divisão, base incompleta (XIRR/YoC/projeção) e dedup B3 × brapi.
 * Valores sintéticos espelham a auditoria: 22 proventos = R$ 636,29
 * sobre carteira real, com só 3 ativos parciais registrados
 * (custo R$ 1.221,28) — o cenário que gerava XIRR/YoC de ~+52%.
 */
import { describe, expect, it } from 'vitest';
import {
  assessDividendBase,
  buildIncomeEvents,
  dedupeDividends,
  dividendTotal,
  filterUserReceivedDividends,
  incomeSummary,
  projectNext12Months,
  safePercent,
  sumAnnouncedDividends,
  sumReceivedDividends,
  yieldOnCost,
  type IncomeDividendLike,
  type IncomeTransactionLike,
} from '../../src/lib/ledger/income';
import {
  buildCashFlows,
  portfolioPerformance,
  type FlowDividend,
  type FlowTransaction,
} from '../../src/lib/ledger/performance';

// 22 proventos B3 somando R$ 636,29, a maioria de tickers SEM asset/
// transação registrada (posição real maior que a importada).
const PROVENTOS_636: IncomeDividendLike[] = [
  ...Array.from({ length: 21 }, (_, i) => ({
    id: `p${i}`,
    symbol: `TICK${i}11`,
    amount: 30,
    amountPerShare: 0.1,
    quantity: 300,
    date: i % 2 === 0 ? '2026-11-10' : '2026-12-05',
    type: 'RENDIMENTO',
    status: 'PAID',
    source: 'b3-movimentacao',
  })),
  {
    id: 'p21',
    symbol: 'BBAS3',
    amount: 6.29,
    amountPerShare: 0.1258,
    quantity: 50,
    date: '2026-12-08',
    type: 'DIVIDEND',
    status: 'PAID',
    source: 'b3-movimentacao',
  },
];

// Só as compras parciais registradas (custo 399,84 + 772,00 + 49,44).
const COMPRAS_PARCIAIS: IncomeTransactionLike[] = [
  { symbol: 'ALOS3', type: 'BUY', quantity: 16, date: '2026-11-05' },
  { symbol: 'BBAS3', type: 'BUY', quantity: 50, date: '2026-11-05' },
  { symbol: 'FTCA11', type: 'BUY', quantity: 8, date: '2026-11-06' },
];
const CUSTO_PARCIAL = 16 * 24.99 + 50 * 15.44 + 8 * 6.18; // 1.221,28

describe('provento sem dupla multiplicação', () => {
  it('amount já é o total: soma dos 22 proventos = 636,29 (não amount × qtd)', () => {
    expect(sumReceivedDividends(PROVENTOS_636)).toBeCloseTo(636.29, 2);
    // Ticker sem asset/transação não zera: filtro do usuário mantém B3.
    const doUsuario = filterUserReceivedDividends(PROVENTOS_636, COMPRAS_PARCIAIS);
    expect(doUsuario.reduce((acc, d) => acc + dividendTotal(d), 0)).toBeCloseTo(636.29, 2);
  });

  it('RECEIVED conta como recebido; ANNOUNCED/PREDICTED vão p/ anunciados', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'PETR4', amount: 100, amountPerShare: 1, quantity: 100, date: '2026-12-01', type: 'DIVIDEND', status: 'RECEIVED', source: 'manual' },
      { symbol: 'PETR4', amount: 40, amountPerShare: 0.4, quantity: 100, date: '2026-12-20', type: 'DIVIDEND', status: 'ANNOUNCED', source: 'brapi' },
      { symbol: 'VALE3', amount: 10, amountPerShare: 0.1, quantity: 100, date: '2026-12-22', type: 'JCP', status: 'PREDICTED', source: 'brapi' },
    ];
    expect(sumReceivedDividends(divs)).toBe(100);
    expect(sumAnnouncedDividends(divs, { from: '2026-12-12' })).toBe(50);
  });

  it('amount ausente/zero deriva de valor por cota × qtd DO REGISTRO', () => {
    expect(dividendTotal({ amount: 0, amountPerShare: 0.5, quantity: 200 })).toBe(100);
    expect(dividendTotal({ amount: 636.29, amountPerShare: 0.1, quantity: 300 })).toBe(636.29);
  });
});

describe('dedup B3 × brapi na soma/fluxo', () => {
  it('mesmo ticker+tipo+data de fontes diferentes conta uma vez (B3 vence)', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2026-11-20', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
      // Sync brapi do mesmo provento, total derivado da posição parcial.
      { symbol: 'PETR4', amount: 25, amountPerShare: 0.5, quantity: 50, date: '2026-11-20', type: 'DIVIDEND', status: 'PAID', source: 'brapi' },
    ];
    expect(dedupeDividends(divs)).toHaveLength(1);
    expect(sumReceivedDividends(divs)).toBe(50);
  });

  it('mesma origem, mesmo valor = duplicado; valores diferentes = parcelas', () => {
    const base = { symbol: 'KNRI11', amountPerShare: 1, quantity: 40, date: '2026-11-15', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' };
    expect(sumReceivedDividends([{ ...base, amount: 40 }, { ...base, amount: 40 }])).toBe(40);
    expect(sumReceivedDividends([{ ...base, amount: 40 }, { ...base, amount: 12 }])).toBe(52);
  });

  it('XIRR/fluxo não dobra provento B3 × brapi', () => {
    const txs: FlowTransaction[] = [
      { symbol: 'PETR4', type: 'BUY', quantity: 100, price: 10, date: '2025-01-02' },
    ];
    const divs: FlowDividend[] = [
      { symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2025-07-01', status: 'PAID', type: 'DIVIDEND', source: 'b3-movimentacao' },
      { symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2025-07-01', status: 'PAID', type: 'DIVIDEND', source: 'brapi' },
    ];
    const built = buildCashFlows(txs, divs, '2026-01-02');
    expect(built.dividendsIn).toBe(50);
    expect(built.complete).toBe(true);
  });
});

describe('base incompleta — sem número enganoso', () => {
  it('detecta proventos de tickers sem posição registrada', () => {
    const base = assessDividendBase({
      dividends: PROVENTOS_636,
      transactions: COMPRAS_PARCIAIS,
      today: '2026-12-12',
    });
    expect(base.complete).toBe(false);
    expect(base.orphanSymbols.length).toBeGreaterThan(0);
    expect(base.warning).toMatch(/Base incompleta — importe a posição completa/);
    expect(base.hasFull12MonthHistory).toBe(false);
  });

  it('detecta provento B3 anterior à primeira compra do ticker', () => {
    const base = assessDividendBase({
      dividends: [
        { symbol: 'BBAS3', amount: 20, amountPerShare: 0.4, quantity: 50, date: '2026-11-03', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
      ],
      transactions: COMPRAS_PARCIAIS,
      today: '2026-12-12',
    });
    expect(base.complete).toBe(false);
    expect(base.reasons.join(' ')).toMatch(/anterior à primeira compra/);
  });

  it('histórico brapi anterior à compra NÃO torna a base incompleta', () => {
    const base = assessDividendBase({
      dividends: [
        { symbol: 'BBAS3', amount: 20, amountPerShare: 0.4, quantity: 50, date: '2026-10-03', dataCom: '2026-09-15', type: 'DIVIDEND', status: 'PAID', source: 'brapi' },
      ],
      transactions: COMPRAS_PARCIAIS,
      today: '2026-12-12',
    });
    expect(base.complete).toBe(true);
  });

  it('XIRR do cenário da auditoria: sem +52% — status incomplete, % null', () => {
    const txs: FlowTransaction[] = [
      { symbol: 'ALOS3', type: 'BUY', quantity: 16, price: 24.99, date: '2026-11-05' },
      { symbol: 'BBAS3', type: 'BUY', quantity: 50, price: 15.44, date: '2026-11-05' },
      { symbol: 'FTCA11', type: 'BUY', quantity: 8, price: 6.18, date: '2026-11-06' },
    ];
    const perf = portfolioPerformance({
      transactions: txs,
      dividends: PROVENTOS_636,
      terminalValue: CUSTO_PARCIAL,
      asOf: '2026-12-12',
    });
    expect(perf.complete).toBe(false);
    expect(perf.status).toBe('incomplete');
    expect(perf.xirrAnnualPct).toBeNull();
    expect(perf.resultPctOnIn).toBeNull();
    expect(perf.dividendsIn).toBeCloseTo(636.29, 2);
    expect(perf.warnings.join(' ')).toMatch(/Base incompleta/);
  });

  it('YoC do cenário da auditoria: null com aviso (não 52%)', () => {
    const yoc = yieldOnCost({
      dividends: PROVENTOS_636,
      transactions: COMPRAS_PARCIAIS,
      totalCost: CUSTO_PARCIAL,
      today: '2026-12-12',
    });
    expect(yoc.pct).toBeNull();
    expect(yoc.received12m).toBeCloseTo(636.29, 2);
    expect(yoc.warning).toMatch(/Base incompleta/);
  });

  it('base completa com 12m+: YoC e XIRR calculam normalmente', () => {
    const txs: IncomeTransactionLike[] = [
      { symbol: 'PETR4', type: 'BUY', quantity: 100, date: '2024-06-03' },
    ];
    const divs: IncomeDividendLike[] = [
      { symbol: 'PETR4', amount: 60, amountPerShare: 0.6, quantity: 100, date: '2026-06-01', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
    ];
    const yoc = yieldOnCost({ dividends: divs, transactions: txs, totalCost: 1000, today: '2026-12-12' });
    expect(yoc.pct).toBeCloseTo(6, 6);
    const perf = portfolioPerformance({
      transactions: [{ symbol: 'PETR4', type: 'BUY', quantity: 100, price: 10, date: '2024-06-03' }],
      dividends: divs,
      terminalValue: 1100,
      asOf: '2026-12-12',
    });
    expect(perf.complete).toBe(true);
    expect(perf.status).toBe('ok');
    expect(perf.xirrAnnualPct).not.toBeNull();
    expect(perf.resultPctOnIn).toBeCloseTo(16, 6);
  });

  it('projeção sinaliza meses sem histórico em vez de zero silencioso', () => {
    const proj = projectNext12Months(PROVENTOS_636, COMPRAS_PARCIAIS, '2026-12-12');
    expect(proj.complete).toBe(false);
    expect(proj.monthsWithoutHistory.length).toBeGreaterThanOrEqual(10);
    expect(proj.warning).toMatch(/sem histórico|não têm histórico/);
    expect(proj.basis).toMatch(/histórico/);
  });

  it('salário: média avisa histórico < 12 meses', () => {
    const events = buildIncomeEvents(PROVENTOS_636, COMPRAS_PARCIAIS, '2026-12-12');
    const summary = incomeSummary(events, '2026-12-12');
    expect(summary.hasFull12MonthHistory).toBe(false);
    expect(summary.historyMonths).toBeLessThan(12);
    expect(summary.warning).toMatch(/Histórico de apenas/);
    // O recebido continua certo: 636,29 nos últimos 12 meses.
    expect(summary.last12Recebido).toBeCloseTo(636.29, 2);
  });
});

describe('guardas de divisão e venda maior que a posição', () => {
  it('safePercent: PM/custo zero não gera Infinity/NaN', () => {
    expect(safePercent(100, 0)).toBeNull();
    expect(safePercent(0, 0)).toBeNull();
    expect(safePercent(100, -50)).toBeNull();
    expect(safePercent(Number.NaN, 100)).toBeNull();
    expect(safePercent(50, 1000)).toBe(5);
  });

  it('YoC com custo zero = null com aviso, nunca Infinity', () => {
    const yoc = yieldOnCost({
      dividends: [
        { symbol: 'PETR4', amount: 60, amountPerShare: 0.6, quantity: 100, date: '2026-06-01', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
      ],
      transactions: [{ symbol: 'PETR4', type: 'BUY', quantity: 100, date: '2024-06-03' }],
      totalCost: 0,
      today: '2026-12-12',
    });
    expect(yoc.pct).toBeNull();
    expect(yoc.warning).toMatch(/Custo zero/);
  });

  it('venda maior que a posição sinaliza base incompleta', () => {
    const built = buildCashFlows(
      [
        { symbol: 'PETR4', type: 'BUY', quantity: 10, price: 10, date: '2025-01-02' },
        { symbol: 'PETR4', type: 'SELL', quantity: 15, price: 11, date: '2025-06-02' },
      ],
      [],
      '2026-01-02',
    );
    expect(built.complete).toBe(false);
    expect(built.incompleteReasons.join(' ')).toMatch(/venda maior que a posição/);
    expect(built.warnings.join(' ')).toMatch(/Base incompleta/);
  });
});
