import { describe, expect, it } from 'vitest';
import {
  annualReport,
  annualReportText,
  classifySymbol,
  monthTaxSummary,
  monthlyTaxHistory,
  realizedSales,
  simulateSale,
  type AnnualDividendLike,
} from '../../src/lib/ledger';
import type { LedgerTransactionLike } from '../../src/lib/ledger/positions';

const buy = (
  date: string,
  quantity: number,
  price: number,
  extra: Partial<LedgerTransactionLike> = {},
): LedgerTransactionLike => ({ symbol: 'PETR4', type: 'BUY', quantity, price, date, ...extra });
const sell = (
  date: string,
  quantity: number,
  price: number,
  extra: Partial<LedgerTransactionLike> = {},
): LedgerTransactionLike => ({ symbol: 'PETR4', type: 'SELL', quantity, price, date, ...extra });

describe('classifySymbol', () => {
  it('ação comum, FII por heurística e cadastro vencendo heurística', () => {
    expect(classifySymbol('PETR4').assetClass).toBe('ACAO');
    expect(classifySymbol('HGLG11').assetClass).toBe('FII');
    expect(classifySymbol('HGLG11', 'FII').origin).toBe('cadastro');
    // Unit cadastrada como ação não cai na cesta de FII.
    expect(classifySymbol('SANB11', 'STOCK').assetClass).toBe('ACAO');
  });

  it('opção, BDR e ETF conhecido = não suportado com motivo', () => {
    expect(classifySymbol('PETRA123').assetClass).toBe('NAO_SUPORTADO');
    expect(classifySymbol('AAPL34').assetClass).toBe('NAO_SUPORTADO');
    expect(classifySymbol('BOVA11').assetClass).toBe('NAO_SUPORTADO');
    expect(classifySymbol('BOVA11', 'FII').assetClass).toBe('NAO_SUPORTADO');
    expect(classifySymbol('BOVA11').unsupportedReason).toContain('ETF');
  });
});

describe('isentômetro (resumo mensal)', () => {
  it('vendas até R$ 20.000 = isento, imposto 0 mesmo com lucro', () => {
    const txs = [buy('2026-01-05', 1000, 10), sell('2026-02-10', 1000, 20)];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBe(20000);
    expect(feb.stocks.exempt).toBe(true);
    expect(feb.stocks.exemptionRemaining).toBe(0);
    expect(feb.stocks.result).toBe(10000);
    expect(feb.stocks.estimatedTax).toBe(0);
  });

  it('estouro por R$ 1 tributa o lucro inteiro a 15%', () => {
    const txs = [buy('2026-01-05', 2000, 10), sell('2026-02-10', 1000, 20.001)];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBeCloseTo(20001, 2);
    expect(feb.stocks.exempt).toBe(false);
    expect(feb.stocks.result).toBeCloseTo(10001, 2);
    expect(feb.stocks.estimatedTax).toBeCloseTo(10001 * 0.15, 2);
  });

  it('duas vendas somam no total do mês; mês sem venda = tudo isento', () => {
    const txs = [
      buy('2026-01-05', 3000, 10),
      sell('2026-02-10', 600, 20),
      sell('2026-02-20', 600, 20),
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBe(24000);
    expect(feb.stocks.exempt).toBe(false);
    const mar = monthTaxSummary(txs, '2026-03');
    expect(mar.stocks.salesTotal).toBe(0);
    expect(mar.stocks.exemptionRemaining).toBe(20000);
  });

  it('prejuízo do mês abate lucro do mês; mês tributável com prejuízo = imposto 0', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      buy('2026-01-05', 1000, 30, { symbol: 'VALE3' }),
      sell('2026-02-10', 1000, 25), // +15.000
      sell('2026-02-11', 1000, 20, { symbol: 'VALE3' }), // −10.000
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBe(45000);
    expect(feb.stocks.result).toBe(5000);
    expect(feb.stocks.estimatedTax).toBe(750);
  });

  it('FII sem isenção: 20% mesmo vendendo pouco; cesta isolada das ações', () => {
    const txs = [
      buy('2026-01-05', 100, 100, { symbol: 'HGLG11' }),
      buy('2026-01-05', 1000, 10),
      sell('2026-02-10', 100, 110, { symbol: 'HGLG11' }), // lucro 1.000
      sell('2026-02-10', 1000, 5), // prejuízo ação −5.000, vendas 5.000 isentas
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.fiis.salesTotal).toBe(11000);
    expect(feb.fiis.estimatedTax).toBe(200);
    expect(feb.stocks.exempt).toBe(true);
    expect(feb.stocks.estimatedTax).toBe(0);
  });

  it('prejuízo de FII não abate lucro de ação tributável', () => {
    const txs = [
      buy('2026-01-05', 100, 100, { symbol: 'HGLG11' }),
      buy('2026-01-05', 2000, 10),
      sell('2026-02-10', 100, 90, { symbol: 'HGLG11' }), // −1.000 FII
      sell('2026-02-10', 2000, 20), // +20.000 ação, vendas 40.000
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.fiis.estimatedTax).toBe(0);
    expect(feb.stocks.estimatedTax).toBe(3000);
  });

  it('day trade detectado sai da isenção e fica separado', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      buy('2026-02-10', 500, 12),
      sell('2026-02-10', 500, 15), // day trade: 7.500 fora da isenção
      sell('2026-02-20', 1000, 19), // swing: 19.000 isento
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.dayTrade.detected).toBe(true);
    expect(feb.dayTrade.salesTotal).toBe(7500);
    expect(feb.stocks.salesTotal).toBe(19000);
    expect(feb.stocks.exempt).toBe(true);
  });

  it('venda maior que a compra do dia: só a parcela casada é day trade', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      buy('2026-02-10', 200, 10),
      sell('2026-02-10', 1000, 20),
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.dayTrade.salesTotal).toBe(4000); // 200 × 20
    expect(feb.stocks.salesTotal).toBe(16000); // 800 × 20
  });

  it('evento corporativo e transferência não contam como venda', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      sell('2026-02-10', 1000, 0, { eventType: 'REVERSE_SPLIT' }),
      buy('2026-02-10', 100, 0, { eventType: 'REVERSE_SPLIT' }),
      sell('2026-02-15', 50, 0, { eventType: 'TRANSFER_OUT' }),
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBe(0);
    expect(feb.stocks.salesCount).toBe(0);
  });

  it('ETF/BDR vendido vai para não suportado, fora das cestas', () => {
    const txs = [
      buy('2026-01-05', 100, 100, { symbol: 'BOVA11' }),
      sell('2026-02-10', 100, 120, { symbol: 'BOVA11' }),
    ];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.unsupported.salesTotal).toBe(12000);
    expect(feb.unsupported.symbols).toEqual(['BOVA11']);
    expect(feb.fiis.salesTotal).toBe(0);
    expect(feb.stocks.salesTotal).toBe(0);
  });

  it('venda sem custo conhecido conta no total e marca incompleto', () => {
    const txs = [sell('2026-02-10', 1000, 25)];
    const feb = monthTaxSummary(txs, '2026-02');
    expect(feb.stocks.salesTotal).toBe(25000);
    expect(feb.stocks.exempt).toBe(false);
    expect(feb.stocks.salesWithoutCost).toBe(1);
    expect(feb.incomplete).toBe(true);
    expect(realizedSales(txs)[0]!.result).toBeNull();
  });

  it('histórico mensal ordenado do mais recente, só meses com venda', () => {
    const txs = [
      buy('2026-01-05', 3000, 10),
      sell('2026-02-10', 500, 20),
      sell('2026-04-10', 500, 20),
    ];
    expect(monthlyTaxHistory(txs).map((m) => m.month)).toEqual(['2026-04', '2026-02']);
  });
});

describe('custo médio no resultado', () => {
  it('taxas de compra entram no custo; taxas de venda reduzem o resultado', () => {
    const txs = [
      buy('2026-01-05', 1000, 10, { fees: 100 }), // custo médio 10,10
      sell('2026-02-10', 1000, 20, { fees: 50 }),
    ];
    const [sale] = realizedSales(txs);
    expect(sale!.averageCost).toBeCloseTo(10.1, 6);
    expect(sale!.result).toBeCloseTo(20000 - 50 - 10100, 2);
  });

  it('bonificação com custo atribuído ajusta o custo médio', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      buy('2026-01-20', 100, 5, { eventType: 'BONUS' }), // +500 de custo
      sell('2026-02-10', 1100, 20),
    ];
    const [sale] = realizedSales(txs);
    expect(sale!.averageCost).toBeCloseTo(10500 / 1100, 6);
    expect(sale!.result).toBeCloseTo(22000 - 10500, 2);
  });

  it('venda parcial mantém custo médio do restante', () => {
    const txs = [
      buy('2026-01-05', 1000, 10),
      sell('2026-02-10', 400, 20),
      sell('2026-03-10', 600, 20),
    ];
    const sales = realizedSales(txs);
    expect(sales[0]!.result).toBe(4000);
    expect(sales[1]!.averageCost).toBe(10);
    expect(sales[1]!.result).toBe(6000);
  });
});

describe('simulador "e se eu vender?"', () => {
  const base = [buy('2026-01-05', 2000, 10)];

  it('venda dentro da isenção: imposto 0, líquido = bruto − taxas', () => {
    const sim = simulateSale(base, {
      symbol: 'PETR4', quantity: 500, price: 20, fees: 10, today: '2026-02-15',
    });
    expect(sim.gross).toBe(10000);
    expect(sim.estimatedResult).toBe(10000 - 10 - 5000);
    expect(sim.exemptAfter).toBe(true);
    expect(sim.estimatedTax).toBe(0);
    expect(sim.estimatedNet).toBe(9990);
  });

  it('venda que estoura a isenção tributa o lucro do mês (incremental)', () => {
    const txs = [...base, sell('2026-02-10', 750, 20)]; // 15.000 vendidos, lucro 7.500
    const sim = simulateSale(txs, {
      symbol: 'PETR4', quantity: 500, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(sim.monthSalesBefore).toBe(15000);
    expect(sim.monthSalesAfter).toBe(25000);
    expect(sim.exemptBefore).toBe(true);
    expect(sim.exemptAfter).toBe(false);
    // Lucro do mês após: 7.500 + 5.000 = 12.500 → 15% = 1.875 (antes 0).
    expect(sim.estimatedTax).toBe(1875);
    expect(sim.estimatedNet).toBe(10000 - 1875);
  });

  it('mês já tributável: imposto adicional só sobre o lucro novo', () => {
    const txs = [...base, sell('2026-02-10', 1500, 20)]; // 30.000, lucro 15.000, imposto 2.250
    const sim = simulateSale(txs, {
      symbol: 'PETR4', quantity: 500, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(sim.exemptBefore).toBe(false);
    expect(sim.estimatedTax).toBe(750); // 15% × 5.000
  });

  it('venda com prejuízo em mês tributável reduz o imposto do mês (adicional 0)', () => {
    const txs = [buy('2026-01-05', 2000, 30), sell('2026-02-10', 1000, 40)];
    const sim = simulateSale(txs, {
      symbol: 'PETR4', quantity: 500, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(sim.estimatedResult).toBe(-5000);
    expect(sim.estimatedTax).toBe(0);
  });

  it('FII: 20% sem isenção, sem campos de isenção', () => {
    const txs = [buy('2026-01-05', 100, 100, { symbol: 'HGLG11' })];
    const sim = simulateSale(txs, {
      symbol: 'HGLG11', quantity: 100, price: 110, fees: 0, today: '2026-02-15',
    });
    expect(sim.assetClass).toBe('FII');
    expect(sim.exemptAfter).toBeNull();
    expect(sim.estimatedTax).toBe(200);
    expect(sim.estimatedNet).toBe(10800);
  });

  it('compra hoje do mesmo ativo avisa day trade', () => {
    const txs = [...base, buy('2026-02-15', 100, 18)];
    const sim = simulateSale(txs, {
      symbol: 'PETR4', quantity: 100, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(sim.warnings.some((w) => w.includes('Day trade'))).toBe(true);
  });

  it('quantidade maior que a posição avisa; sem posição não calcula imposto', () => {
    const sim = simulateSale(base, {
      symbol: 'PETR4', quantity: 5000, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(sim.warnings.some((w) => w.includes('maior que a posição'))).toBe(true);
    const semPosicao = simulateSale([], {
      symbol: 'PETR4', quantity: 100, price: 20, fees: 0, today: '2026-02-15',
    });
    expect(semPosicao.estimatedResult).toBeNull();
    expect(semPosicao.estimatedTax).toBeNull();
    expect(semPosicao.estimatedNet).toBeNull();
  });

  it('ETF: não suportado, sem imposto estimado', () => {
    const txs = [buy('2026-01-05', 100, 100, { symbol: 'BOVA11' })];
    const sim = simulateSale(txs, {
      symbol: 'BOVA11', quantity: 100, price: 120, fees: 0, today: '2026-02-15',
    });
    expect(sim.assetClass).toBe('NAO_SUPORTADO');
    expect(sim.estimatedTax).toBeNull();
    expect(sim.warnings[0]).toContain('ETF');
  });
});

describe('relatório anual', () => {
  const div = (
    date: string,
    amount: number,
    extra: Partial<AnnualDividendLike> = {},
  ): AnnualDividendLike => ({
    symbol: 'PETR4', amount, amountPerShare: 0, date, type: 'DIVIDEND', status: 'PAID', ...extra,
  });

  it('posição em 31/12 ignora operações do ano seguinte', () => {
    const txs = [
      buy('2025-06-01', 1000, 10),
      sell('2025-09-01', 400, 15),
      buy('2026-02-01', 500, 12),
    ];
    const report = annualReport(txs, [], 2025);
    expect(report.positions).toEqual([
      { symbol: 'PETR4', quantity: 600, averagePrice: 10, totalCost: 6000 },
    ]);
    expect(report.partialCoverage).toBe(true); // histórico começa dentro de 2025
  });

  it('cobertura completa quando o histórico começa antes do ano', () => {
    const report = annualReport([buy('2024-06-01', 100, 10)], [], 2025);
    expect(report.partialCoverage).toBe(false);
    expect(report.positions[0]!.quantity).toBe(100);
  });

  it('proventos pagos do ano separados por tipo; anunciado/fora do ano fora', () => {
    const dividends = [
      div('2025-03-01', 500),
      div('2025-06-01', 300, { type: 'JCP' }),
      div('2025-07-01', 200, { symbol: 'HGLG11', type: 'RENDIMENTO' }),
      div('2025-08-01', 999, { status: 'ANNOUNCED' }),
      div('2026-01-15', 888),
    ];
    const report = annualReport([buy('2024-06-01', 100, 10)], dividends, 2025);
    expect(report.incomeTotals).toEqual({
      dividends: 500, jcp: 300, fiiIncome: 200, total: 1000,
    });
    expect(report.income.find((l) => l.symbol === 'PETR4')!.total).toBe(800);
  });

  it('sem histórico: avisa em vez de inventar', () => {
    const report = annualReport([], [], 2025);
    expect(report.positions).toEqual([]);
    expect(report.historyStart).toBeNull();
    expect(report.warnings.some((w) => w.includes('Sem transações'))).toBe(true);
  });

  it('texto copiável traz posição, proventos e avisos', () => {
    const report = annualReport(
      [buy('2024-06-01', 100, 10)],
      [div('2025-03-01', 500)],
      2025,
    );
    const text = annualReportText(report);
    expect(text).toContain('Posição em 31/12/2025');
    expect(text).toContain('PETR4: 100 un.');
    expect(text).toContain('dividendos');
    expect(text).toContain('Não é a declaração');
  });
});
