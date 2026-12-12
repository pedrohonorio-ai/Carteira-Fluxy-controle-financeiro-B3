/**
 * E2E local sintético (Pedro, 2026-12-12) — parte B: cálculos/funções.
 * Esperado calculado à mão × obtido das funções puras e dos serviços
 * com mock (brapi/SGS). NADA aqui grava no Firestore nem chama API real
 * com chave: brapi e Banco Central entram por função injetada.
 */
import { describe, expect, it } from 'vitest';
import { computePositions } from '../../src/lib/ledger/positions';
import { buildOpeningPlan } from '../../src/lib/ledger/importers';
import {
  assessDividendBase,
  buildIncomeEvents,
  dividendYield12m,
  goalProgress,
  incomeSummary,
  projectNext12Months,
  safePercent,
  yieldOnCost,
  type IncomeDividendLike,
} from '../../src/lib/ledger/income';
import {
  portfolioPerformance,
  upsertSnapshot,
  xirr,
} from '../../src/lib/ledger/performance';
import { annualizePct } from '../../src/lib/ledger/benchmark';
import {
  allocationDeviation,
  distributeContribution,
  incomeGoalPatrimony,
} from '../../src/lib/ledger/goals';
import {
  annualReport,
  monthTaxSummary,
  realizedSales,
  simulateSale,
} from '../../src/lib/ledger/tax';
import { chunkSymbols, fetchQuoteBundlesInBatches, type QuoteBundle } from '../../server/brapi';
import { BenchmarkService } from '../../server/benchmark';

const bundle = (symbol: string): QuoteBundle => ({
  symbol,
  price: 10,
  indicators: {
    pl: null, plOutlier: false, fundamentalsAsOf: null, pvp: null,
    dy: null, roe: null, ceilingPrice: null, vacancy: null,
  },
  checklist: { isProfitable: null, isLiquid: null, isLowDebt: null, isGrowing: null },
  updatedAt: null,
  stale: false,
});

describe('PM ponderado com venda parcial (taxas na compra)', () => {
  // 100×10+10 = 1.010; 50×12+5 = 605; custo 1.615/150 = PM 10,7666…
  // Vende 60: restam 90, custo 90×10,7666… = 969, PM inalterado.
  const txs = [
    { symbol: 'PETR4', type: 'BUY' as const, quantity: 100, price: 10, fees: 10, date: '2026-01-05' },
    { symbol: 'PETR4', type: 'BUY' as const, quantity: 50, price: 12, fees: 5, date: '2026-02-05' },
    { symbol: 'PETR4', type: 'SELL' as const, quantity: 60, price: 15, fees: 3, date: '2026-03-05' },
  ];
  it('posição restante: 90 un., custo R$ 969, PM R$ 10,7666…', () => {
    const [pos] = computePositions(txs);
    expect(pos!.quantity).toBe(90);
    expect(pos!.totalCost).toBeCloseTo(969, 6);
    expect(pos!.averagePrice).toBeCloseTo(1615 / 150, 6);
  });
  it('resultado da venda: 900 − 3 − 60×PM = R$ 251', () => {
    const [sale] = realizedSales(txs);
    expect(sale!.gross).toBe(900);
    expect(sale!.result).toBeCloseTo(251, 6);
  });
});

describe('salário de dividendos: média, projeção e aviso de histórico curto', () => {
  // FII pagando R$ 1/cota × 100 cotas todo mês de 2025 (fato).
  const monthly2025: IncomeDividendLike[] = Array.from({ length: 12 }, (_, i) => ({
    symbol: 'MXRF11',
    amount: 100,
    amountPerShare: 1,
    quantity: 100,
    date: `2025-${String(i + 1).padStart(2, '0')}-15`,
    type: 'RENDIMENTO',
    status: 'PAID',
    source: 'b3-movimentacao',
  }));
  const buy = [{ symbol: 'MXRF11', type: 'BUY' as const, quantity: 100, date: '2024-12-01' }];

  it('12 meses completos: recebido 1.200, média 100/mês, sem aviso', () => {
    const events = buildIncomeEvents(monthly2025, buy, '2025-12-31');
    const s = incomeSummary(events, '2025-12-31');
    expect(s.last12Recebido).toBe(1200);
    expect(s.monthlyAverage12).toBe(100);
    expect(s.currentMonthRecebido).toBe(100);
    expect(s.hasFull12MonthHistory).toBe(true);
    expect(s.warning).toBeNull();
  });

  it('projeção repete o ano anterior: 12 × R$ 100 = R$ 1.200, base completa', () => {
    const p = projectNext12Months(monthly2025, buy, '2025-12-31');
    expect(p.months.map((m) => m.estimated)).toEqual(Array(12).fill(100));
    expect(p.total12).toBe(1200);
    expect(p.monthlyAverage).toBe(100);
    expect(p.complete).toBe(true);
    expect(p.monthsWithoutHistory).toEqual([]);
    expect(p.warning).toBeNull();
  });

  it('histórico curto (nov+dez = 636,29): média 318,15 (÷2 meses reais) COM aviso e projeção sinalizada', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'MXRF11', amount: 300, amountPerShare: 3, quantity: 100, date: '2026-11-15', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
      { symbol: 'MXRF11', amount: 336.29, amountPerShare: 3.3629, quantity: 100, date: '2026-12-10', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
    ];
    const txs = [{ symbol: 'MXRF11', type: 'BUY' as const, quantity: 100, date: '2026-10-01' }];
    const s = incomeSummary(buildIncomeEvents(divs, txs, '2026-12-12'), '2026-12-12');
    expect(s.last12Recebido).toBeCloseTo(636.29, 2);
    expect(s.monthlyAverage12).toBeCloseTo(318.15, 2);
    expect(s.hasFull12MonthHistory).toBe(false);
    expect(s.warning).toMatch(/Histórico de apenas 2 meses/);
    const p = projectNext12Months(divs, txs, '2026-12-12');
    expect(p.complete).toBe(false);
    // Cobertura desde out/2026: jan–set/2027 projetados sem base (9);
    // out–dez têm histórico (outubro sem pagamento = zero legítimo).
    expect(p.monthsWithoutHistory).toHaveLength(9);
    expect(p.warning).toMatch(/não têm histórico/);
  });

  it('parcelas do mesmo dia somam; anunciado/previsto vencido não vira recebido', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'KNRI11', amount: 40, amountPerShare: 0.4, quantity: 100, date: '2026-11-15', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
      { symbol: 'KNRI11', amount: 12, amountPerShare: 0.12, quantity: 100, date: '2026-11-15', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
      { symbol: 'KNRI11', amount: 999, amountPerShare: 9.99, quantity: 100, date: '2026-11-20', type: 'RENDIMENTO', status: 'ANNOUNCED', source: 'brapi' },
      { symbol: 'KNRI11', amount: 888, amountPerShare: 8.88, quantity: 100, date: '2026-11-25', type: 'RENDIMENTO', status: 'PREDICTED', source: 'brapi' },
    ];
    const txs = [{ symbol: 'KNRI11', type: 'BUY' as const, quantity: 100, date: '2026-01-05' }];
    const events = buildIncomeEvents(divs, txs, '2026-12-12');
    expect(events).toHaveLength(2);
    expect(events.reduce((a, e) => a + e.total, 0)).toBe(52);
    const s = incomeSummary(events, '2026-12-12');
    expect(s.last12Recebido).toBe(52);
  });
});

describe('abertura do consolidado: base de referência, %/yield desde a abertura (12/12)', () => {
  // Consolidado só traz fechamento (R$ 30) — não é custo. Provento de
  // R$ 120 depois da abertura e avaliação 13 meses depois: antes isto
  // gerava YoC 4% e XIRR +13,09% como se o fechamento fosse aporte.
  const plan = buildOpeningPlan(
    [{ symbol: 'PETR4', quantity: 100, closingPrice: 30 }],
    [],
    '2025-11-30',
  );
  const divs: IncomeDividendLike[] = [
    { symbol: 'PETR4', amount: 120, amountPerShare: 1.2, quantity: 100, date: '2026-06-15', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
  ];

  it('abertura pelo fechamento nasce marcada sem custo real', () => {
    expect(plan.transactions).toHaveLength(1);
    expect(plan.transactions[0]!.costBasisKnown).toBe(false);
    expect(plan.rows[0]!.costBasisKnown).toBe(false);
  });

  it('base de referência completa: YoC/DY/XIRR calculam desde a abertura, rotulados', () => {
    const base = assessDividendBase({ dividends: divs, transactions: plan.transactions, today: '2026-12-31' });
    expect(base.complete).toBe(true);
    expect(base.referenceBasis).toBe(true);
    expect(base.openingDate).toBe('2025-11-30');
    expect(base.warning).toMatch(/desde a abertura/);

    const yoc = yieldOnCost({ dividends: divs, transactions: plan.transactions, totalCost: 3000, today: '2026-12-31' });
    expect(yoc.pct).toBeCloseTo(4, 6); // 120 ÷ 3.000 (valor de abertura)
    expect(yoc.received12m).toBe(120);
    expect(yoc.warning).toMatch(/abertura/);

    const dy = dividendYield12m({ dividends: divs, transactions: plan.transactions, currentPrice: 33, today: '2026-12-31', symbol: 'PETR4' });
    expect(dy.pct).toBeCloseTo((1.2 / 33) * 100, 6);

    const perf = portfolioPerformance({
      transactions: plan.transactions, dividends: divs, terminalValue: 3300, asOf: '2026-12-31',
    });
    expect(perf.complete).toBe(true);
    expect(perf.xirrAnnualPct).not.toBeNull();
    expect(perf.resultPctOnIn).toBeCloseTo(((3300 + 120 - 3000) / 3000) * 100, 6);
    expect(perf.warnings.join(' ')).toMatch(/desde a abertura/);
  });

  it('abertura legada (importKey b3-abertura sem flag) também é base de referência', () => {
    const legacy = [{
      symbol: 'PETR4', type: 'BUY' as const, quantity: 100, price: 30,
      date: '2025-11-30', source: 'b3-consolidado', eventType: 'TRANSFER_IN',
      importKey: 'b3-abertura:PETR4:2025-11-30',
    }];
    const base = assessDividendBase({ dividends: divs, transactions: legacy, today: '2026-12-31' });
    expect(base.complete).toBe(true);
    expect(base.referenceBasis).toBe(true);
  });

  it('com preço médio real informado (R$ 25): YoC 4,8%, DY 3,64% e XIRR calculam', () => {
    const planReal = buildOpeningPlan(
      [{ symbol: 'PETR4', quantity: 100, closingPrice: 30 }],
      [],
      '2025-11-30',
      { PETR4: 25 },
    );
    expect(planReal.transactions[0]!.costBasisKnown).toBe(true);
    const yoc = yieldOnCost({ dividends: divs, transactions: planReal.transactions, totalCost: 2500, today: '2026-12-31' });
    expect(yoc.pct).toBeCloseTo(4.8, 6);
    const dy = dividendYield12m({ dividends: divs, transactions: planReal.transactions, currentPrice: 33, today: '2026-12-31', symbol: 'PETR4' });
    expect(dy.pct).toBeCloseTo((1.2 / 33) * 100, 6);
    const perf = portfolioPerformance({
      transactions: planReal.transactions, dividends: divs, terminalValue: 3300, asOf: '2026-12-31',
    });
    expect(perf.complete).toBe(true);
    expect(perf.status).toBe('ok');
    expect(perf.xirrAnnualPct).not.toBeNull();
    expect(perf.resultPctOnIn).toBeCloseTo(((3300 + 120 - 2500) / 2500) * 100, 6);
  });
});

describe('snapshot do dia: regravar corrige (inclusive p/ zero)', () => {
  it('upsert do mesmo dia substitui; passado intocado; zero remove o dia errado', () => {
    let list = upsertSnapshot([], { date: '2026-12-11', total: 1000, acoes: 1000, fiis: 0, outros: 0 });
    list = upsertSnapshot(list, { date: '2026-12-12', total: 49.44, acoes: 0, fiis: 49.44, outros: 0 });
    // Importação/cotação chegou depois: o dia é corrigido p/ a carteira real.
    list = upsertSnapshot(list, { date: '2026-12-12', total: 50124.68, acoes: 24050.27, fiis: 26074.41, outros: 0 });
    expect(list).toHaveLength(2);
    expect(list[0]!.total).toBe(1000);
    expect(list[1]!.total).toBeCloseTo(50124.68, 2);
    // Carteira zerada no dia: o registro errado sai, não fica travado.
    list = upsertSnapshot(list, { date: '2026-12-12', total: 0, acoes: 0, fiis: 0, outros: 0 });
    expect(list.map((s) => s.date)).toEqual(['2026-12-11']);
  });
});

describe('benchmark CDI/IPCA incluindo o 1º mês (mock SGS, sem rede)', () => {
  it('CDI acumula from<dia≤to; IPCA busca desde o dia 1º e inclui novembro', async () => {
    const urls: string[] = [];
    const service = new BenchmarkService({
      now: () => Date.parse('2026-12-12T12:00:00Z'),
      fetchJson: async (url: string) => {
        urls.push(url);
        if (url.includes('bcdata.sgs.12')) {
          return [
            { data: '15/11/2026', valor: '9.99' }, // dia do aporte: fora
            { data: '16/11/2026', valor: '0.05' },
            { data: '01/12/2026', valor: '0.05' },
            { data: '12/12/2026', valor: '0.05' },
            { data: '13/12/2026', valor: '9.99' }, // depois do período: fora
          ];
        }
        // SGS só devolve pontos >= dataInicial: se buscar de 15/11, o
        // ponto 01/11 some (era o bug). A URL tem que pedir 01/11.
        const inicial = decodeURIComponent(url.split('dataInicial=')[1]!.split('&')[0]!);
        const [d, m, y] = inicial.split('/');
        const fromIso = `${y}-${m}-${d}`;
        return [
          { data: '01/10/2026', valor: '9.99' },
          { data: '01/11/2026', valor: '0.50' },
          { data: '01/12/2026', valor: '0.40' },
        ].filter((p) => {
          const [pd, pm, py] = p.data.split('/');
          return `${py}-${pm}-${pd}` >= fromIso;
        });
      },
    });
    const r = await service.benchmarks('2026-11-15', '2026-12-12');
    // CDI: 1,0005³ − 1 = 0,150075…%
    expect(r.cdi!.pointsUsed).toBe(3);
    expect(r.cdi!.accumulatedPct).toBeCloseTo((Math.pow(1.0005, 3) - 1) * 100, 8);
    // IPCA: 1,005 × 1,004 − 1 = 0,902% (novembro inteiro incluído)
    expect(r.ipca!.pointsUsed).toBe(2);
    expect(r.ipca!.firstDate).toBe('2026-11-01');
    expect(r.ipca!.accumulatedPct).toBeCloseTo(0.902, 8);
    expect(urls.some((u) => u.includes('bcdata.sgs.433') && u.includes('dataInicial=01%2F11%2F2026') || u.includes('dataInicial=01/11/2026'))).toBe(true);
  });
});

describe('metas/aporte guiado sobre a base completa (R$ 50.124,68)', () => {
  const values = { ACOES: 24050.27, FIIS: 26074.41, OUTROS: 0 };
  it('desvio 50/50: ações 47,98% (−2,02 p.p., −R$ 1.012,07)', () => {
    const rows = allocationDeviation(values, { ACOES: 50, FIIS: 50 });
    const acoes = rows.find((r) => r.classe === 'ACOES')!;
    expect(acoes.pctAtual).toBeCloseTo(47.98, 2);
    expect(acoes.desvioPp).toBeCloseTo(-2.02, 2);
    expect(acoes.valorAlvo).toBeCloseTo(25062.34, 2);
    expect(acoes.desvioReais).toBeCloseTo(-1012.07, 2);
  });
  it('aporte de R$ 1.000 vai todo p/ ações (déficit R$ 1.512,07)', () => {
    const plan = distributeContribution(values, { ACOES: 50, FIIS: 50 }, 1000)!;
    expect(plan.patrimonioAntes).toBeCloseTo(50124.68, 2);
    expect(plan.fatias.find((f) => f.classe === 'ACOES')!.aporte).toBe(1000);
    expect(plan.fatias.find((f) => f.classe === 'FIIS')!.aporte).toBe(0);
    expect(plan.fatias.reduce((a, f) => a + f.aporte, 0)).toBe(1000);
  });
  it('aporte de R$ 3.000 fecha os dois déficits: 2.512,07 + 487,93', () => {
    const plan = distributeContribution(values, { ACOES: 50, FIIS: 50 }, 3000)!;
    expect(plan.fatias.find((f) => f.classe === 'ACOES')!.aporte).toBeCloseTo(2512.07, 2);
    expect(plan.fatias.find((f) => f.classe === 'FIIS')!.aporte).toBeCloseTo(487.93, 2);
    for (const f of plan.fatias.filter((x) => x.classe !== 'OUTROS')) {
      expect(f.pctFinal).toBeCloseTo(50, 2);
    }
  });
});

describe('IR camada 1: isentômetro R$ 20 mil, simulação e relatório anual', () => {
  const buy2000 = [
    { symbol: 'PETR4', type: 'BUY' as const, quantity: 2000, price: 10, date: '2026-01-05' },
  ];
  it('vendeu R$ 19.999 no mês: isento, imposto 0, sobra R$ 1 de isenção', () => {
    const txs = [...buy2000, { symbol: 'PETR4', type: 'SELL' as const, quantity: 1000, price: 19.999, date: '2026-02-10' }];
    const m = monthTaxSummary(txs, '2026-02');
    expect(m.stocks.salesTotal).toBeCloseTo(19999, 2);
    expect(m.stocks.exempt).toBe(true);
    expect(m.stocks.exemptionRemaining).toBeCloseTo(1, 2);
    expect(m.stocks.estimatedTax).toBe(0);
    expect(m.incomplete).toBe(false);
  });
  it('simular +R$ 2 estoura p/ R$ 20.001: tributa o lucro do mês (15% de 9.991)', () => {
    const txs = [...buy2000, { symbol: 'PETR4', type: 'SELL' as const, quantity: 1000, price: 19.999, date: '2026-02-10' }];
    const sim = simulateSale(txs, { symbol: 'PETR4', quantity: 1, price: 2, fees: 0, today: '2026-02-12' });
    expect(sim.monthSalesBefore).toBeCloseTo(19999, 2);
    expect(sim.monthSalesAfter).toBeCloseTo(20001, 2);
    expect(sim.exemptBefore).toBe(true);
    expect(sim.exemptAfter).toBe(false);
    // Lucro do mês: 9.999 (venda real) − 8 (simulada) = 9.991 → 15% = 1.498,65
    expect(sim.estimatedTax).toBeCloseTo(1498.65, 2);
    expect(sim.estimatedNet).toBeCloseTo(2 - 1498.65, 2);
  });
  it('FII sem isenção: lucro R$ 1.000 → imposto R$ 200', () => {
    const txs = [
      { symbol: 'MXRF11', type: 'BUY' as const, quantity: 100, price: 10, date: '2026-01-05' },
      { symbol: 'MXRF11', type: 'SELL' as const, quantity: 100, price: 20, date: '2026-02-10' },
    ];
    const m = monthTaxSummary(txs, '2026-02');
    expect(m.fiis.result).toBe(1000);
    expect(m.fiis.estimatedTax).toBe(200);
  });
  it('relatório anual: posição 31/12, proventos deduplicados e RECEIVED conta', () => {
    const report = annualReport(
      [{ symbol: 'PETR4', type: 'BUY', quantity: 100, price: 10, date: '2025-01-05' }],
      [
        { symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2026-06-01', type: 'DIVIDEND', status: 'PAID', source: 'b3-movimentacao' },
        // Mesmo provento via sync brapi: não dobra.
        { symbol: 'PETR4', amount: 50, amountPerShare: 0.5, quantity: 100, date: '2026-06-01', type: 'DIVIDEND', status: 'PAID', source: 'brapi' },
        { symbol: 'VALE3', amount: 30, amountPerShare: 0.3, quantity: 100, date: '2026-07-01', type: 'JCP', status: 'RECEIVED', source: 'manual' },
        { symbol: 'MXRF11', amount: 12, amountPerShare: 0.12, quantity: 100, date: '2026-08-01', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
      ],
      2026,
    );
    expect(report.positions).toEqual([
      { symbol: 'PETR4', quantity: 100, averagePrice: 10, totalCost: 1000 },
    ]);
    expect(report.incomeTotals.dividends).toBe(50);
    expect(report.incomeTotals.jcp).toBe(30);
    expect(report.incomeTotals.fiiIncome).toBe(12);
    expect(report.incomeTotals.total).toBe(92);
    expect(report.partialCoverage).toBe(false);
  });
});

describe('cotações brapi em lotes > 20 tickers, sem cortar (mock)', () => {
  it('45 tickers: lotes 20+20+5 sequenciais, ordem preservada, nenhum cortado', async () => {
    const symbols = Array.from({ length: 45 }, (_, i) => `T${String(i).padStart(3, '0')}3`);
    const batches: string[][] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const out = await fetchQuoteBundlesInBatches(symbols, async (batch) => {
      batches.push(batch);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      return batch.map(bundle);
    });
    expect(batches.map((b) => b.length)).toEqual([20, 20, 5]);
    expect(maxInFlight).toBe(1);
    expect(out.map((q) => q.symbol)).toEqual(symbols);
  });
  it('tamanho de lote inválido não trava nem corta', () => {
    expect(chunkSymbols(['A', 'B', 'C'], 0).flat()).toEqual(['A', 'B', 'C']);
    expect(chunkSymbols(['A', 'B', 'C'], -5).flat()).toEqual(['A', 'B', 'C']);
    expect(chunkSymbols(['A', 'B', 'C'], Number.NaN).flat()).toEqual(['A', 'B', 'C']);
  });
});

describe('divisões por zero: nunca Infinity/NaN', () => {
  it('guardas devolvem null/0 rotulado', () => {
    expect(safePercent(100, 0)).toBeNull();
    expect(safePercent(Number.POSITIVE_INFINITY, 100)).toBeNull();
    expect(goalProgress(100, 0).pct).toBeNull();
    expect(goalProgress(Number.NaN, 1000).pct).toBeNull();
    expect(incomeGoalPatrimony(1000, 0)).toBeNull();
    expect(distributeContribution({ ACOES: 0, FIIS: 0, OUTROS: 0 }, { ACOES: 50, FIIS: 50 }, 0)).toBeNull();
    expect(distributeContribution({ ACOES: 0, FIIS: 0, OUTROS: 0 }, { ACOES: 50, FIIS: 50 }, Number.NaN)).toBeNull();
    expect(xirr([])).toBeNull();
    expect(annualizePct(10, '2026-12-01', '2026-12-12')).toBeNull();
    const dy = dividendYield12m({ dividends: [], transactions: [], currentPrice: 0, today: '2026-12-12' });
    expect(dy.pct).toBeNull();
  });
  it('PM com preço/quantidade inválidos não gera NaN', () => {
    const positions = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 10, price: Number.NaN, date: '2026-01-05' },
      { symbol: 'VALE3', type: 'BUY', quantity: Number.NaN, price: 10, date: '2026-01-05' },
      { symbol: 'ITUB4', type: 'BUY', quantity: 10, price: 10, fees: Number.NaN, date: '2026-01-05' },
    ]);
    for (const p of positions) {
      expect(Number.isFinite(p.quantity)).toBe(true);
      expect(Number.isFinite(p.totalCost)).toBe(true);
      expect(Number.isFinite(p.averagePrice)).toBe(true);
    }
    expect(positions.find((p) => p.symbol === 'ITUB4')!.averagePrice).toBe(10);
  });
});

describe('venda maior que a posição: sem custo inventado', () => {
  it('PM após recompra: vende 15 de 10, recompra 10 a R$ 20 → 5 un. a PM R$ 20', () => {
    const [pos] = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 10, price: 10, date: '2026-01-05' },
      { symbol: 'PETR4', type: 'SELL', quantity: 15, price: 11, date: '2026-02-05' },
      { symbol: 'PETR4', type: 'BUY', quantity: 10, price: 20, date: '2026-03-05' },
    ]);
    expect(pos!.quantity).toBe(5);
    expect(pos!.totalCost).toBe(100);
    expect(pos!.averagePrice).toBe(20);
  });
  it('IR: vender 100 tendo 10 conta no isentômetro, mas resultado/imposto incompletos', () => {
    const txs = [
      { symbol: 'PETR4', type: 'BUY' as const, quantity: 10, price: 10, date: '2026-01-05' },
      { symbol: 'PETR4', type: 'SELL' as const, quantity: 100, price: 300, date: '2026-02-05' },
    ];
    const [sale] = realizedSales(txs);
    expect(sale!.gross).toBe(30000);
    expect(sale!.result).toBeNull();
    const m = monthTaxSummary(txs, '2026-02');
    expect(m.stocks.salesTotal).toBe(30000);
    expect(m.stocks.exempt).toBe(false);
    expect(m.stocks.salesWithoutCost).toBe(1);
    expect(m.stocks.estimatedTax).toBe(0);
    expect(m.incomplete).toBe(true);
  });
  it('simulador: quantidade maior que a posição não estima resultado/imposto', () => {
    const sim = simulateSale(
      [{ symbol: 'PETR4', type: 'BUY', quantity: 10, price: 10, date: '2026-01-05' }],
      { symbol: 'PETR4', quantity: 100, price: 300, fees: 0, today: '2026-02-10' },
    );
    expect(sim.gross).toBe(30000);
    expect(sim.estimatedResult).toBeNull();
    expect(sim.estimatedTax).toBeNull();
    expect(sim.estimatedNet).toBeNull();
    expect(sim.warnings.join(' ')).toMatch(/maior que a posição/);
  });
  it('XIRR sinaliza base incompleta na venda maior que a posição', () => {
    const perf = portfolioPerformance({
      transactions: [
        { symbol: 'PETR4', type: 'BUY', quantity: 10, price: 10, date: '2025-01-05' },
        { symbol: 'PETR4', type: 'SELL', quantity: 15, price: 11, date: '2025-06-05' },
      ],
      dividends: [],
      terminalValue: 0,
      asOf: '2026-01-05',
    });
    expect(perf.status).toBe('incomplete');
    expect(perf.xirrAnnualPct).toBeNull();
    expect(perf.resultPctOnIn).toBeNull();
  });
});
