import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { weightedDividendYield } from '../../src/lib/ledger/income';
import { roundMoney } from '../../src/lib/utils';

describe('rodada 2 pós-verificação (12/12)', () => {
  it('percentuais da composição/alocação não são literais "{formatPct2(...)}"', () => {
    const dash = readFileSync(path.join(process.cwd(), 'src/components/Dashboard.tsx'), 'utf8');
    expect(dash).not.toContain('`{formatPct2(');
    expect(dash.match(/formatPct2\(\(item\.value \/ summary\.currentValue\) \* 100\)/g)).toHaveLength(2);
  });

  it('DY médio ponderado pelo valor, ignorando DY desconhecido (não vira 0,00%)', () => {
    const r = weightedDividendYield([
      { quantity: 100, currentPrice: 10, dy: 12 }, // R$ 1.000
      { quantity: 100, currentPrice: 30, dy: 6 }, // R$ 3.000
      { quantity: 10, currentPrice: 10, dy: null }, // sem DY: fora da média
    ]);
    expect(r.pct).toBeCloseTo((12 * 1000 + 6 * 3000) / 4000, 10);
    expect(r.coverage).toBeCloseTo(4000 / 4100, 10);
  });

  it('DY sem cobertura suficiente não mostra número', () => {
    expect(weightedDividendYield([{ quantity: 1, currentPrice: 10, dy: null }]).pct).toBeNull();
    expect(
      weightedDividendYield([
        { quantity: 1, currentPrice: 10, dy: 10 },
        { quantity: 100, currentPrice: 10, dy: null },
      ]).pct,
    ).toBeNull();
  });

  it('lucro fecha no centavo somando posições arredondadas', () => {
    const positions = [
      { qty: 1330, avg: 5.95, price: 6.123 },
      { qty: 300, avg: 8.96, price: 9.047 },
      { qty: 17, avg: 33.333, price: 31.777 },
    ];
    const cost = roundMoney(positions.reduce((a, p) => a + roundMoney(p.qty * p.avg), 0));
    const value = roundMoney(positions.reduce((a, p) => a + roundMoney(p.qty * p.price), 0));
    const profit = roundMoney(value - cost);
    const sumProfits = roundMoney(
      positions.reduce((a, p) => a + roundMoney(roundMoney(p.qty * p.price) - roundMoney(p.qty * p.avg)), 0),
    );
    expect(profit).toBe(sumProfits);
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
  });

  it('sync avisa valores parciais e cotação faltante usa última salva rotulada', () => {
    const dash = readFileSync(path.join(process.cwd(), 'src/components/Dashboard.tsx'), 'utf8');
    expect(dash).toContain('não são o resultado final');
    expect(dash).toContain('última cotação salva');
    const port = readFileSync(path.join(process.cwd(), 'src/components/Portfolio.tsx'), 'utf8');
    expect(port).toContain('última cotação salva');
    expect(port).not.toContain('posição mostrada pelo custo');
    const svc = readFileSync(path.join(process.cwd(), 'src/services/portfolioService.ts'), 'utf8');
    expect(svc).toContain('lastQuoteAt');
    const market = readFileSync(path.join(process.cwd(), 'src/services/marketService.ts'), 'utf8');
    expect(market).toContain('missingAssets');
    const brapi = readFileSync(path.join(process.cwd(), 'server/brapi.ts'), 'utf8');
    expect(brapi).toContain('NÃO cachear');
  });
});
