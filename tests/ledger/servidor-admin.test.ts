import { describe, expect, it } from 'vitest';
import {
  chunkSymbols,
  classifyServerAsset,
  dividendEndpointOrder,
  fetchQuoteBundlesInBatches,
  normalizeSymbols,
  type QuoteBundle,
} from '../../server/brapi';
import { BenchmarkService, benchmarkFetchFrom } from '../../server/benchmark';
import { sanitizeWaitlistDoc } from '../../server/app';
import { upsertSnapshot, type DailySnapshot } from '../../src/lib/ledger/performance';

// Correções frente 3/3 (auditoria 2026-12-12): lotes de cotação sem
// teto de 20, units 11 classificadas no servidor, IPCA sem perder o
// 1º mês, snapshot do dia como upsert e waitlist do admin sem tokens.

const bundle = (symbol: string): QuoteBundle => ({
  symbol,
  price: 10,
  indicators: {
    pl: null,
    plOutlier: false,
    fundamentalsAsOf: null,
    pvp: null,
    dy: null,
    roe: null,
    ceilingPrice: null,
    vacancy: null,
  },
  checklist: { isProfitable: null, isLiquid: null, isLowDebt: null, isGrowing: null },
  updatedAt: null,
  stale: false,
});

describe('cotações em lotes (sem teto de 20)', () => {
  it('26 tickers vão em lotes de 20 + 6, sequenciais e na ordem pedida', async () => {
    const symbols = Array.from({ length: 26 }, (_, i) => `T${String(i).padStart(3, '0')}3`);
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
    expect(batches.map((b) => b.length)).toEqual([20, 6]);
    expect(maxInFlight).toBe(1); // plano gratuito: 1 requisição por vez
    expect(out.map((q) => q.symbol)).toEqual(symbols); // nada cortado
  });

  it('normaliza e deduplica antes de lotear', async () => {
    expect(normalizeSymbols([' petr4 ', 'PETR4', '', 'vale3'])).toEqual(['PETR4', 'VALE3']);
    const seen: string[][] = [];
    await fetchQuoteBundlesInBatches(['BBAS3', 'bbas3', 'FTCA11'], async (batch) => {
      seen.push(batch);
      return batch.map(bundle);
    });
    expect(seen).toEqual([['BBAS3', 'FTCA11']]);
  });

  it('chunkSymbols cobre exatos e resto', () => {
    expect(chunkSymbols(['A', 'B', 'C', 'D'], 2)).toEqual([['A', 'B'], ['C', 'D']]);
    expect(chunkSymbols([], 20)).toEqual([]);
  });
});

describe('classificação de ativo no servidor (units 11 ≠ FII)', () => {
  it('units conhecidas são ação, mesmo sem nome', () => {
    expect(classifyServerAsset('TAEE11')).toBe('ACAO');
    expect(classifyServerAsset('KLBN11')).toBe('ACAO');
    expect(classifyServerAsset('SANB11')).toBe('ACAO');
    expect(dividendEndpointOrder('TAEE11')).toEqual(['stocks']);
  });

  it('BBAS3 nunca é FII (sufixo 3–8 manda, mesmo com nome de fundo)', () => {
    expect(classifyServerAsset('BBAS3')).toBe('ACAO');
    expect(classifyServerAsset('BBAS3', 'BANCO DO BRASIL S/A')).toBe('ACAO');
    expect(classifyServerAsset('PETR4', 'FUNDO QUALQUER')).toBe('ACAO');
    expect(dividendEndpointOrder('BBAS3')).toEqual(['stocks']);
  });

  it('FII/FIAGRO/ETF pelo nome e pelas listas', () => {
    expect(classifyServerAsset('FTCA11')).toBe('FII'); // lista conhecida
    expect(classifyServerAsset('FTCA11', 'FYTO FIAGRO')).toBe('FIAGRO');
    expect(classifyServerAsset('HGLG11')).toBe('FII');
    expect(classifyServerAsset('ABCD11', 'ABCD Fundo de Investimento Imobiliário')).toBe('FII');
    expect(classifyServerAsset('BOVA11')).toBe('ETF');
    expect(classifyServerAsset('EFGH11', 'EFGH ETF Ibovespa')).toBe('ETF');
    expect(dividendEndpointOrder('FTCA11')).toEqual(['fii', 'funds']);
    expect(dividendEndpointOrder('BOVA11')).toEqual(['funds']);
  });

  it('nome de companhia decide unit fora das listas; sem sinal, não chuta', () => {
    expect(classifyServerAsset('IJKL11', 'IJKL Energia S.A.')).toBe('ACAO');
    expect(classifyServerAsset('IJKL11', 'IJKL UNT')).toBe('ACAO');
    expect(classifyServerAsset('MNOP11')).toBe('A_CLASSIFICAR');
    // Desconhecido: tenta fii/funds e por último stocks (unit nova).
    expect(dividendEndpointOrder('MNOP11')).toEqual(['fii', 'funds', 'stocks']);
  });
});

describe('IPCA não perde o 1º mês do período', () => {
  it('janela buscada da série mensal começa no dia 1º do mês de from', () => {
    expect(benchmarkFetchFrom('2026-11-15', 'monthly')).toBe('2026-11-01');
    expect(benchmarkFetchFrom('2026-11-01', 'monthly')).toBe('2026-11-01');
    expect(benchmarkFetchFrom('2026-11-15', 'daily')).toBe('2026-11-15');
  });

  it('série sintética: from no meio do mês inclui o IPCA daquele mês', async () => {
    // Simula o SGS: só devolve pontos com data >= dataInicial da URL.
    const ipca = [
      { data: '01/10/2026', valor: '0.90' }, // antes do período: fora
      { data: '01/11/2026', valor: '0.50' }, // 1º mês (era o perdido)
      { data: '01/12/2026', valor: '0.60' },
    ];
    const cdi = [
      { data: '16/11/2026', valor: '0.05' },
      { data: '17/11/2026', valor: '0.05' },
    ];
    const fetchJson = async (url: string) => {
      const m = url.match(/dataInicial=(\d{2})\/(\d{2})\/(\d{4})/);
      const start = m ? `${m[3]}-${m[2]}-${m[1]}` : '0000-01-01';
      const series = url.includes('bcdata.sgs.433') ? ipca : cdi;
      return series.filter((p) => {
        const [d, mo, y] = p.data.split('/');
        return `${y}-${mo}-${d}` >= start;
      });
    };
    const service = new BenchmarkService({ fetchJson });
    const result = await service.benchmarks('2026-11-15', '2026-12-10');
    expect(result.ipca).not.toBeNull();
    expect(result.ipca!.pointsUsed).toBe(2); // nov + dez, sem outubro
    expect(result.ipca!.firstDate).toBe('2026-11-01');
    expect(result.ipca!.accumulatedPct).toBeCloseTo((1.005 * 1.006 - 1) * 100, 10);
    expect(result.cdi!.pointsUsed).toBe(2);
  });
});

describe('snapshot do dia é upsert (passado não muda)', () => {
  const snap = (date: string, total: number): DailySnapshot => ({
    date,
    total,
    acoes: total * 0.9,
    fiis: total * 0.1,
    outros: 0,
  });

  it('recalcular no mesmo dia substitui o valor errado gravado cedo', () => {
    // Caso da auditoria: ações 0 / FIIs 49,44 gravado e travado no dia.
    let list = upsertSnapshot([], { date: '2026-12-12', total: 49.44, acoes: 0, fiis: 49.44, outros: 0 });
    list = upsertSnapshot(list, snap('2026-12-12', 50124.68));
    expect(list).toHaveLength(1);
    expect(list[0].total).toBeCloseTo(50124.68);
  });

  it('upsert de hoje não toca nos dias passados', () => {
    let list = upsertSnapshot([], snap('2026-12-10', 1000));
    list = upsertSnapshot(list, snap('2026-12-11', 1100));
    list = upsertSnapshot(list, snap('2026-12-12', 1200));
    list = upsertSnapshot(list, snap('2026-12-12', 1250));
    expect(list.map((s) => [s.date, s.total])).toEqual([
      ['2026-12-10', 1000],
      ['2026-12-11', 1100],
      ['2026-12-12', 1250],
    ]);
  });
});

describe('waitlist do admin: projeção sem segredos', () => {
  it('remove hashes de token e converte timestamps', () => {
    const entry = sanitizeWaitlistDoc({
      email: 'pessoa@exemplo.com',
      status: 'confirmado',
      interesse: 'dividendos',
      oferta: 'vitalicio',
      ativosNaoCobertos: ['cripto', 42],
      origem: 'landing',
      confirmTokenHash: 'segredo-confirmacao',
      unsubTokenHash: 'segredo-descadastro',
      criadoEm: { toDate: () => new Date('2026-12-01T12:00:00Z') },
      confirmadoEm: { toMillis: () => Date.parse('2026-12-02T12:00:00Z') },
    });
    expect(entry).toEqual({
      email: 'pessoa@exemplo.com',
      status: 'confirmado',
      interesse: 'dividendos',
      oferta: 'vitalicio',
      ativosNaoCobertos: ['cripto'],
      origem: 'landing',
      criadoEm: '2026-12-01T12:00:00.000Z',
      atualizadoEm: null,
      confirmadoEm: '2026-12-02T12:00:00.000Z',
    });
    expect(JSON.stringify(entry)).not.toContain('segredo');
  });

  it('descadastrado sem e-mail não quebra a listagem', () => {
    const entry = sanitizeWaitlistDoc({ status: 'descadastrado' });
    expect(entry.email).toBeNull();
    expect(entry.status).toBe('descadastrado');
  });
});
