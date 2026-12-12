import { describe, expect, it } from 'vitest';
import {
  accumulateBenchmark,
  annualizePct,
  buildCashFlows,
  contributionMarkers,
  hasSnapshot,
  parseSgsPoints,
  portfolioPerformance,
  portfolioToJson,
  sanitizeSnapshots,
  upsertSnapshot,
  xirr,
  type FlowDividend,
  type FlowTransaction,
} from '../../src/lib/ledger';
import { BenchmarkService } from '../../server/benchmark';

const buy = (date: string, quantity: number, price: number, extra: Partial<FlowTransaction> = {}): FlowTransaction => ({
  symbol: 'PETR4',
  type: 'BUY',
  quantity,
  price,
  date,
  ...extra,
});
const sell = (date: string, quantity: number, price: number, extra: Partial<FlowTransaction> = {}): FlowTransaction => ({
  symbol: 'PETR4',
  type: 'SELL',
  quantity,
  price,
  date,
  ...extra,
});
const div = (date: string, amount: number, status = 'PAID'): FlowDividend => ({
  symbol: 'PETR4',
  amount,
  date,
  status,
});

describe('XIRR (função pura)', () => {
  it('aporte único: 1.000 → 1.100 em 365 dias = 10% a.a.', () => {
    const r = xirr([
      { date: '2025-01-01', amount: -1000 },
      { date: '2026-01-01', amount: 1100 },
    ]);
    expect(r).not.toBeNull();
    expect(r! * 100).toBeCloseTo(10, 6);
  });

  it('sem fluxos dos dois sinais não há raiz', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }])).toBeNull();
    expect(
      xirr([
        { date: '2025-01-01', amount: -1000 },
        { date: '2026-01-01', amount: -10 },
      ]),
    ).toBeNull();
  });

  it('prejuízo de 20% em um ano = -20% a.a.', () => {
    const r = xirr([
      { date: '2025-01-01', amount: -1000 },
      { date: '2026-01-01', amount: 800 },
    ]);
    expect(r! * 100).toBeCloseTo(-20, 6);
  });
});

describe('rentabilidade da carteira', () => {
  it('aportes em datas diferentes pesam pelo tempo (XIRR ≈ 13,5% a.a.)', () => {
    const perf = portfolioPerformance({
      transactions: [buy('2025-01-01', 100, 10), buy('2025-07-02', 100, 10)],
      dividends: [],
      terminalValue: 2200,
      asOf: '2026-01-01',
    });
    expect(perf.status).toBe('ok');
    expect(perf.totalIn).toBe(2000);
    expect(perf.resultBrl).toBe(200);
    expect(perf.resultPctOnIn).toBeCloseTo(10, 6);
    expect(perf.xirrAnnualPct!).toBeGreaterThan(13);
    expect(perf.xirrAnnualPct!).toBeLessThan(14);
    expect(perf.startDate).toBe('2025-01-01');
    expect(perf.days).toBe(365);
  });

  it('venda parcial entra como resgate e o restante fica no terminal', () => {
    const perf = portfolioPerformance({
      transactions: [buy('2025-01-01', 100, 10), sell('2025-07-02', 50, 11)],
      dividends: [],
      terminalValue: 550,
      asOf: '2026-01-01',
    });
    expect(perf.totalOut).toBe(550);
    expect(perf.resultBrl).toBe(100);
    expect(perf.xirrAnnualPct!).toBeGreaterThan(12);
    expect(perf.xirrAnnualPct!).toBeLessThan(15);
  });

  it('provento pago é fluxo positivo; previsto/anunciado não entra', () => {
    const perf = portfolioPerformance({
      transactions: [buy('2025-01-01', 100, 10)],
      dividends: [div('2025-07-02', 60), div('2025-08-01', 999, 'PREDICTED')],
      terminalValue: 1000,
      asOf: '2026-01-01',
    });
    expect(perf.dividendsIn).toBe(60);
    expect(perf.resultBrl).toBe(60);
    expect(perf.xirrAnnualPct!).toBeGreaterThan(5);
    expect(perf.xirrAnnualPct!).toBeLessThan(7);
  });

  it('taxas entram no aporte e saem do resgate', () => {
    const built = buildCashFlows(
      [buy('2025-01-01', 10, 10, { fees: 5 }), sell('2025-06-01', 10, 12, { fees: 5 })],
      [],
      '2026-01-01',
    );
    expect(built.totalIn).toBe(105);
    expect(built.totalOut).toBe(115);
  });

  it('histórico curto (<30 dias) não anualiza', () => {
    const perf = portfolioPerformance({
      transactions: [buy('2026-12-01', 100, 10)],
      dividends: [],
      terminalValue: 1050,
      asOf: '2026-12-11',
    });
    expect(perf.status).toBe('short');
    expect(perf.xirrAnnualPct).toBeNull();
    expect(perf.resultPctOnIn).toBeCloseTo(5, 6);
    expect(perf.days).toBe(10);
  });

  it('sem aportes registrados é insuficiente (sem número inventado)', () => {
    const perf = portfolioPerformance({
      transactions: [],
      dividends: [],
      terminalValue: 5000,
      asOf: '2026-12-11',
    });
    expect(perf.status).toBe('insufficient');
    expect(perf.xirrAnnualPct).toBeNull();
    expect(perf.resultPctOnIn).toBeNull();
  });

  it('bonificação/desdobramento não são fluxo nem geram aviso', () => {
    const built = buildCashFlows(
      [
        buy('2025-01-01', 100, 10),
        buy('2025-06-01', 10, 0, { eventType: 'BONUS' }),
        buy('2025-07-01', 110, 0, { eventType: 'SPLIT' }),
      ],
      [],
      '2026-01-01',
    );
    expect(built.totalIn).toBe(1000);
    expect(built.warnings).toEqual([]);
  });

  it('transferência sem custo é excluída COM aviso; com custo vira aporte', () => {
    const semCusto = buildCashFlows(
      [buy('2025-01-01', 100, 0, { eventType: 'TRANSFER_IN' })],
      [],
      '2026-01-01',
    );
    expect(semCusto.totalIn).toBe(0);
    expect(semCusto.warnings.length).toBe(1);

    const comCusto = buildCashFlows(
      [buy('2025-01-01', 100, 10, { eventType: 'TRANSFER_IN' })],
      [],
      '2026-01-01',
    );
    expect(comCusto.totalIn).toBe(1000);
    expect(comCusto.warnings).toEqual([]);
  });

  it('por ativo: filtra símbolo e usa o terminal daquele ativo', () => {
    const transactions = [
      buy('2025-01-01', 100, 10),
      buy('2025-01-01', 50, 20, { symbol: 'VALE3' }),
    ];
    const petr = portfolioPerformance({
      transactions,
      dividends: [],
      terminalValue: 1200,
      asOf: '2026-01-01',
      symbol: 'PETR4',
    });
    expect(petr.totalIn).toBe(1000);
    expect(petr.xirrAnnualPct!).toBeCloseTo(20, 4);
  });

  it('posição zerada: período termina no último fluxo, não hoje', () => {
    const perf = portfolioPerformance({
      transactions: [buy('2025-01-01', 100, 10), sell('2026-01-01', 100, 11)],
      dividends: [],
      terminalValue: 0,
      asOf: '2026-12-11',
    });
    expect(perf.endDate).toBe('2026-01-01');
    expect(perf.xirrAnnualPct!).toBeCloseTo(10, 4);
  });
});

describe('benchmark CDI/IPCA (núcleo puro)', () => {
  it('parse da resposta do SGS (dd/mm/aaaa, valor em texto)', () => {
    const points = parseSgsPoints([
      { data: '03/11/2026', valor: '0.050788' },
      { data: '01/10/2026', valor: '0.14' },
      { data: 'lixo', valor: '1' },
      { data: '02/11/2026', valor: 'abc' },
    ]);
    expect(points).toEqual([
      { date: '2026-10-01', valuePct: 0.14 },
      { date: '2026-11-03', valuePct: 0.050788 },
    ]);
    expect(parseSgsPoints(null)).toEqual([]);
  });

  it('CDI diário: acumula dias úteis com from < dia ≤ to', () => {
    const points = parseSgsPoints([
      { data: '01/01/2026', valor: '0.05' },
      { data: '02/01/2026', valor: '0.05' },
      { data: '05/01/2026', valor: '0.05' },
      { data: '06/01/2026', valor: '0.05' },
    ]);
    const acc = accumulateBenchmark(points, '2026-01-01', '2026-01-05', 'daily');
    expect(acc).not.toBeNull();
    expect(acc!.pointsUsed).toBe(2); // 02 e 05; dia do aporte e dia depois fora
    expect(acc!.accumulatedPct).toBeCloseTo((1.0005 ** 2 - 1) * 100, 8);
    expect(acc!.lastDate).toBe('2026-01-05');
  });

  it('IPCA mensal: meses de referência inteiros já publicados', () => {
    const points = parseSgsPoints([
      { data: '01/06/2026', valor: '0.16' },
      { data: '01/07/2026', valor: '0.07' },
      { data: '01/08/2026', valor: '-0.32' },
      { data: '01/09/2026', valor: '0.82' },
      { data: '01/10/2026', valor: '0.14' },
    ]);
    const acc = accumulateBenchmark(points, '2026-06-15', '2026-12-11', 'monthly');
    expect(acc!.pointsUsed).toBe(5);
    expect(acc!.firstDate).toBe('2026-06-01');
    expect(acc!.lastDate).toBe('2026-10-01'); // nov/dez ainda não publicados
    expect(acc!.accumulatedPct).toBeCloseTo(
      (1.0016 * 1.0007 * 0.9968 * 1.0082 * 1.0014 - 1) * 100,
      8,
    );
  });

  it('sem ponto no período devolve null (não 0%)', () => {
    expect(accumulateBenchmark([], '2026-01-01', '2026-02-01', 'daily')).toBeNull();
  });

  it('anualização segue a mesma regra dos 30 dias', () => {
    expect(annualizePct(10, '2025-01-01', '2026-01-01')).toBeCloseTo(10, 6);
    expect(annualizePct(1, '2026-12-01', '2026-12-11')).toBeNull();
  });
});

describe('benchmark no servidor (cache e degradação)', () => {
  const cdiPayload = [
    { data: '02/01/2026', valor: '0.05' },
    { data: '05/01/2026', valor: '0.05' },
  ];
  const ipcaPayload = [{ data: '01/01/2026', valor: '0.33' }];

  it('busca SGS 12/433, acumula e cacheia por 24 h', async () => {
    let calls = 0;
    const service = new BenchmarkService({
      fetchJson: async (url) => {
        calls++;
        return url.includes('sgs.12') ? cdiPayload : ipcaPayload;
      },
      now: () => Date.parse('2026-12-11T12:00:00Z'),
    });
    const first = await service.benchmarks('2026-01-01', '2026-12-11');
    expect(first.cdi?.accumulatedPct).toBeCloseTo((1.0005 ** 2 - 1) * 100, 8);
    expect(first.ipca?.accumulatedPct).toBeCloseTo(0.33, 8);
    expect(first.cdi?.source).toContain('SGS 12');
    expect(first.cdi?.stale).toBe(false);
    await service.benchmarks('2026-01-01', '2026-12-11');
    expect(calls).toBe(2); // segunda vez veio do cache
  });

  it('fonte fora do ar após o TTL: serve cache vencido rotulado stale', async () => {
    let now = Date.parse('2026-12-11T12:00:00Z');
    let fail = false;
    const service = new BenchmarkService({
      fetchJson: async (url) => {
        if (fail) throw new Error('rede fora');
        return url.includes('sgs.12') ? cdiPayload : ipcaPayload;
      },
      now: () => now,
    });
    await service.benchmarks('2026-01-01', '2026-12-11');
    now += 25 * 60 * 60 * 1000;
    fail = true;
    const result = await service.benchmarks('2026-01-01', '2026-12-11');
    expect(result.cdi?.stale).toBe(true);
    expect(result.ipca?.stale).toBe(true);
  });

  it('fonte fora do ar sem cache: pernas null, sem número inventado', async () => {
    const service = new BenchmarkService({
      fetchJson: async () => {
        throw new Error('rede fora');
      },
    });
    const result = await service.benchmarks('2026-01-01', '2026-12-11');
    expect(result.cdi).toBeNull();
    expect(result.ipca).toBeNull();
  });

  it('período maior que 10 anos é cortado e o corte é declarado', async () => {
    const service = new BenchmarkService({
      fetchJson: async (url) => (url.includes('sgs.12') ? cdiPayload : ipcaPayload),
    });
    const result = await service.benchmarks('2010-01-01', '2026-12-11');
    expect(result.clampedFrom).toBeDefined();
    expect(result.from).toBe(result.clampedFrom);
    expect(result.from > '2016-01-01').toBe(true);
  });
});

describe('snapshot diário', () => {
  const snap = (date: string, total: number) => ({
    date,
    total,
    acoes: total,
    fiis: 0,
    outros: 0,
  });

  it('upsert é idempotente por data e mantém ordem', () => {
    let list = upsertSnapshot([], snap('2026-12-10', 1000));
    list = upsertSnapshot(list, snap('2026-12-11', 1100));
    list = upsertSnapshot(list, snap('2026-12-11', 1150)); // mesmo dia substitui
    expect(list).toHaveLength(2);
    expect(list[1].total).toBe(1150);
    expect(hasSnapshot(list, '2026-12-11')).toBe(true);
    expect(hasSnapshot(list, '2026-12-12')).toBe(false);
  });

  it('teto mantém só os dias mais recentes', () => {
    let list = upsertSnapshot([], snap('2026-12-09', 900), 2);
    list = upsertSnapshot(list, snap('2026-12-10', 1000), 2);
    list = upsertSnapshot(list, snap('2026-12-11', 1100), 2);
    expect(list.map((s) => s.date)).toEqual(['2026-12-10', '2026-12-11']);
  });

  it('sanitização descarta lixo vindo do Firestore', () => {
    const list = sanitizeSnapshots([
      snap('2026-12-11', 1100),
      { date: 'não-é-data', total: 5 },
      { date: '2026-12-10', total: -3, acoes: 0, fiis: 0, outros: 0 },
      null,
      'texto',
    ]);
    expect(list).toHaveLength(1);
    expect(sanitizeSnapshots(undefined)).toEqual([]);
  });

  it('marcos de aporte: meses com aporte líquido positivo', () => {
    const markers = contributionMarkers([
      buy('2026-10-05', 100, 10),
      buy('2026-10-20', 50, 10),
      sell('2026-11-03', 150, 12), // mês só de venda: fora
      buy('2026-12-01', 10, 0, { eventType: 'BONUS' }), // sem caixa: fora
      buy('2026-12-02', 10, 10),
    ]);
    expect(markers).toEqual([
      { month: '2026-10', netBrl: 1500 },
      { month: '2026-12', netBrl: 100 },
    ]);
  });

  it('exportação JSON leva o histórico de snapshots', () => {
    const json = portfolioToJson([], [], [], new Date('2026-12-11T12:00:00Z'), {
      snapshotsDiarios: [snap('2026-12-11', 1100)],
    });
    const parsed = JSON.parse(json);
    expect(parsed.snapshotsDiarios).toHaveLength(1);
    expect(parsed.snapshotsDiarios[0].total).toBe(1100);
  });
});
