/**
 * Correções pós-leitura real 12/12/2026 (conta do Pedro: 23 ativos,
 * proventos R$ 636,29, patrimônio R$ 47.587,54 a mercado):
 * 1) abertura do consolidado = base de referência (yield/% calculam);
 * 2) cotação: preço utilizável + concorrência limitada;
 * 3/4) formatação centavos exatos, % 2 casas com vírgula;
 * 5) média mensal ÷ meses reais; 6) data só-dia sem fuso;
 * 7) ponto de abertura p/ gráfico de evolução.
 */
import { describe, expect, it } from 'vitest';
import {
  assessDividendBase,
  buildIncomeEvents,
  incomeSummary,
  yieldOnCost,
  type IncomeDividendLike,
} from '../../src/lib/ledger/income';
import { openingPatrimonyPoint } from '../../src/lib/ledger/performance';
import { formatBRL, formatDateOnly, formatPct2 } from '../../src/lib/utils';
import { mapWithConcurrency, pickQuotePrice } from '../../server/brapi';

const opening = [
  {
    symbol: 'HGLG11', type: 'BUY' as const, quantity: 10, price: 160,
    date: '2026-11-30', source: 'b3-consolidado', importKey: 'b3-abertura:HGLG11:2026-11-30',
    costBasisKnown: false,
  },
];

describe('1) abertura consolidado não suprime yield/%', () => {
  it('provento anterior à abertura (posição já existia) não é órfão', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'HGLG11', amount: 11, amountPerShare: 1.1, quantity: 10, date: '2026-11-14', dataCom: '2026-10-31', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
    ];
    const base = assessDividendBase({ dividends: divs, transactions: opening, today: '2026-12-12' });
    expect(base.complete).toBe(true);
    expect(base.orphanSymbols).toEqual([]);
    expect(base.referenceBasis).toBe(true);
    const yoc = yieldOnCost({ dividends: divs, transactions: opening, totalCost: 1600, today: '2026-12-12' });
    expect(yoc.pct).toBeCloseTo((11 / 1600) * 100, 6);
    expect(yoc.warning).toMatch(/período registrado|abertura/);
  });

  it('sem abertura, provento órfão continua base incompleta', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'XPML11', amount: 10, amountPerShare: 1, quantity: 10, date: '2026-11-14', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
    ];
    const base = assessDividendBase({ dividends: divs, transactions: [], today: '2026-12-12' });
    expect(base.complete).toBe(false);
  });
});

describe('2) cotação brapi', () => {
  it('pickQuotePrice: preço, fallback fechamento anterior, zero/null fora', () => {
    expect(pickQuotePrice({ regularMarketPrice: 161.5 })).toBe(161.5);
    expect(pickQuotePrice({ regularMarketPrice: 0, regularMarketPreviousClose: 160 })).toBe(160);
    expect(pickQuotePrice({ regularMarketPrice: null })).toBeNull();
    expect(pickQuotePrice(null)).toBeNull();
  });
  it('mapWithConcurrency preserva ordem e limita paralelismo', async () => {
    let active = 0; let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--; return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('3/4/6) formatação pt-BR e data sem fuso', () => {
  it('centavos exatos, sem compacto', () => {
    expect(formatBRL(47587.54)).toContain('47.587,54');
    expect(formatBRL(636.29)).toContain('636,29');
  });
  it('percentual 2 casas com vírgula (não 90,798 nem 90.80)', () => {
    expect(formatPct2(90.798)).toBe('90,80%');
    expect(formatPct2(-2.5)).toBe('-2,50%');
  });
  it('CPLE3 paga 23/12 em qualquer tela (não 22 pelo fuso)', () => {
    expect(formatDateOnly('2026-12-23')).toBe('23/12/2026');
    expect(formatDateOnly('2026-12-23T00:00:00.000Z')).toBe('23/12/2026');
  });
});

describe('5) média mensal consistente', () => {
  it('636,29 em 2 meses = 318,15/mês', () => {
    const divs: IncomeDividendLike[] = [
      { symbol: 'MXRF11', amount: 300, amountPerShare: 3, quantity: 100, date: '2026-11-15', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
      { symbol: 'MXRF11', amount: 336.29, amountPerShare: 3.3629, quantity: 100, date: '2026-12-10', type: 'RENDIMENTO', status: 'PAID', source: 'b3-movimentacao' },
    ];
    const txs = [{ symbol: 'MXRF11', type: 'BUY' as const, quantity: 100, date: '2026-10-01' }];
    const s = incomeSummary(buildIncomeEvents(divs, txs, '2026-12-12'), '2026-12-12');
    expect(s.monthlyAverage12).toBeCloseTo(318.15, 2);
    expect(s.warning).toMatch(/dividido por 2 meses/);
  });
});

describe('7) gráfico desde a abertura', () => {
  it('ponto inicial = soma das aberturas da data mais antiga', () => {
    const point = openingPatrimonyPoint([
      ...opening,
      { symbol: 'PETR4', type: 'BUY' as const, quantity: 100, price: 30, date: '2026-11-30', importKey: 'b3-abertura:PETR4:2026-11-30' },
      { symbol: 'VALE3', type: 'BUY' as const, quantity: 10, price: 60, date: '2026-12-01' },
    ]);
    expect(point).toEqual({ date: '2026-11-30', total: 1600 + 3000 });
    expect(openingPatrimonyPoint([])).toBeNull();
  });
});
