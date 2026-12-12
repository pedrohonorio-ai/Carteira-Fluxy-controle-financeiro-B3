import { describe, expect, it } from 'vitest';
import {
  ACTIVATION_EVENTS,
  activationProgress,
  buildMonthlyFacts,
  canGenerateSummary,
  detectRecommendation,
  factsToText,
  monthLabel,
  previousMonth,
  pruneSummaryCache,
  recordActivation,
  sanitizeFeedback,
  shouldRecordActivation,
  type CachedMonthlySummary,
  type DailySnapshot,
  type MonthlyDividendLike,
  type MonthlySummaryCache,
} from '../../src/lib/ledger';
import type { LedgerTransactionLike } from '../../src/lib/ledger/positions';

const snap = (date: string, total: number): DailySnapshot => ({
  date,
  total,
  acoes: total,
  fiis: 0,
  outros: 0,
});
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
const div = (
  date: string,
  amount: number,
  extra: Partial<MonthlyDividendLike> = {},
): MonthlyDividendLike => ({
  symbol: 'PETR4', amount, date, type: 'DIVIDEND', status: 'PAID', ...extra,
});

describe('buildMonthlyFacts — patrimônio', () => {
  it('início = último snapshot antes do mês; fim = último até o fim do mês', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      snapshots: [
        snap('2026-10-15', 9000),
        snap('2026-10-31', 10000),
        snap('2026-11-15', 10500),
        snap('2026-11-30', 11000),
        snap('2026-12-05', 99999), // depois do mês: fora
      ],
    });
    expect(facts.patrimonio).toEqual({
      inicio: 10000,
      fim: 11000,
      variacaoReais: 1000,
      variacaoPct: 10,
      dataInicio: '2026-10-31',
      dataFim: '2026-11-30',
      parcial: false,
    });
  });

  it('sem snapshot antes do mês: primeiro do mês vira início, parcial + aviso', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      snapshots: [snap('2026-11-10', 8000), snap('2026-11-28', 8800)],
    });
    expect(facts.patrimonio?.inicio).toBe(8000);
    expect(facts.patrimonio?.fim).toBe(8800);
    expect(facts.patrimonio?.variacaoPct).toBe(10);
    expect(facts.patrimonio?.parcial).toBe(true);
    expect(facts.avisos.some((a) => a.includes('parcial'))).toBe(true);
  });

  it('sem snapshot até o fim do mês: patrimônio null + aviso', () => {
    const semNada = buildMonthlyFacts({ month: '2026-11' });
    expect(semNada.patrimonio).toBeNull();
    expect(semNada.avisos.length).toBeGreaterThan(0);
    const soDepois = buildMonthlyFacts({
      month: '2026-11',
      snapshots: [snap('2026-12-01', 5000)],
    });
    expect(soDepois.patrimonio).toBeNull();
  });

  it('início zerado: variação em R$ sem % (não divide por zero)', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      snapshots: [snap('2026-10-31', 0), snap('2026-11-30', 5000)],
    });
    expect(facts.patrimonio?.variacaoReais).toBe(5000);
    expect(facts.patrimonio?.variacaoPct).toBeNull();
  });
});

describe('buildMonthlyFacts — proventos e operações', () => {
  it('proventos: só PAID dentro do mês, separados por tipo', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      dividends: [
        div('2026-11-05', 100),
        div('2026-11-10', 50, { type: 'JCP' }),
        div('2026-11-15', 200, { symbol: 'HGLG11', type: 'RENDIMENTO' }),
        div('2026-11-20', 999, { status: 'ANNOUNCED' }),
        div('2026-10-31', 777),
        div('2026-12-01', 888),
      ],
    });
    expect(facts.proventos).toEqual({
      total: 350,
      quantidade: 3,
      porTipo: { DIVIDEND: 100, JCP: 50, RENDIMENTO: 200 },
    });
  });

  it('operações: só TRADE do mês; BONUS/SPLIT fora; líquido = compras − vendas', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      transactions: [
        buy('2026-11-03', 100, 10, { fees: 5 }), // 1.005
        sell('2026-11-20', 50, 12, { fees: 5 }), // 605
        buy('2026-11-10', 10, 0, { eventType: 'BONUS' }),
        sell('2026-11-12', 100, 0, { eventType: 'SPLIT' }),
        buy('2026-10-03', 100, 10), // fora do mês
      ],
    });
    expect(facts.operacoes).toEqual({
      compras: 1005,
      vendas: 605,
      liquido: 400,
      quantidadeCompras: 1,
      quantidadeVendas: 1,
    });
  });

  it('mês vazio: zeros, sem metas, isentômetro intacto', () => {
    const facts = buildMonthlyFacts({ month: '2026-11' });
    expect(facts.proventos.total).toBe(0);
    expect(facts.operacoes.liquido).toBe(0);
    expect(facts.metas).toEqual([]);
    expect(facts.isentometro).toEqual({
      vendasAcoes: 0,
      limite: 20000,
      restante: 20000,
      isento: true,
      impostoEstimadoAcoes: 0,
      impostoEstimadoFiis: 0,
      dayTradeDetectado: false,
      incompleto: false,
    });
  });
});

describe('buildMonthlyFacts — metas e isentômetro', () => {
  it('metas: só classes com alvo definido, desvio contra a meta do usuário', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      classValuesNow: { ACOES: 6000, FIIS: 3000, OUTROS: 1000 },
      targets: { ACOES: 50, FIIS: 40 },
    });
    expect(facts.metas.map((m) => m.classe)).toEqual(['ACOES', 'FIIS']);
    expect(facts.metas[0]).toMatchObject({ pctAtual: 60, pctAlvo: 50, desvioPp: 10 });
    expect(facts.metas[1]).toMatchObject({ pctAtual: 30, pctAlvo: 40, desvioPp: -10 });
  });

  it('sem valores atuais ou sem metas: lista vazia', () => {
    expect(
      buildMonthlyFacts({ month: '2026-11', targets: { ACOES: 50 } }).metas,
    ).toEqual([]);
    expect(
      buildMonthlyFacts({
        month: '2026-11',
        classValuesNow: { ACOES: 1, FIIS: 0, OUTROS: 0 },
      }).metas,
    ).toEqual([]);
    expect(
      buildMonthlyFacts({
        month: '2026-11',
        classValuesNow: { ACOES: 1, FIIS: 0, OUTROS: 0 },
        targets: {},
      }).metas,
    ).toEqual([]);
  });

  it('isentômetro isento: vendas até 20 mil, restante e imposto 0', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      transactions: [buy('2026-10-05', 1000, 10), sell('2026-11-10', 1000, 15)],
    });
    expect(facts.isentometro.vendasAcoes).toBe(15000);
    expect(facts.isentometro.restante).toBe(5000);
    expect(facts.isentometro.isento).toBe(true);
    expect(facts.isentometro.impostoEstimadoAcoes).toBe(0);
  });

  it('isentômetro estourado: imposto estimado de 15% sobre o lucro', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      transactions: [buy('2026-10-05', 2000, 10), sell('2026-11-10', 2000, 15)],
    });
    expect(facts.isentometro.vendasAcoes).toBe(30000);
    expect(facts.isentometro.restante).toBe(0);
    expect(facts.isentometro.isento).toBe(false);
    expect(facts.isentometro.impostoEstimadoAcoes).toBe(1500);
  });

  it('FII: imposto estimado de 20% sem isenção', () => {
    const facts = buildMonthlyFacts({
      month: '2026-11',
      transactions: [
        buy('2026-10-05', 100, 100, { symbol: 'HGLG11' }),
        sell('2026-11-10', 100, 110, { symbol: 'HGLG11' }),
      ],
    });
    expect(facts.isentometro.impostoEstimadoFiis).toBe(200);
    expect(facts.isentometro.vendasAcoes).toBe(0);
  });

  it('day trade e venda sem custo viram flag + aviso', () => {
    const dt = buildMonthlyFacts({
      month: '2026-11',
      transactions: [buy('2026-11-10', 100, 10), sell('2026-11-10', 100, 12)],
    });
    expect(dt.isentometro.dayTradeDetectado).toBe(true);
    expect(dt.avisos.some((a) => a.includes('Day trade'))).toBe(true);

    const semCusto = buildMonthlyFacts({
      month: '2026-11',
      transactions: [sell('2026-11-10', 100, 10)],
    });
    expect(semCusto.isentometro.incompleto).toBe(true);
    expect(semCusto.avisos.some((a) => a.includes('sem custo'))).toBe(true);
  });
});

describe('factsToText', () => {
  const rich = buildMonthlyFacts({
    month: '2026-11',
    snapshots: [snap('2026-10-31', 10000), snap('2026-11-30', 11000)],
    dividends: [div('2026-11-05', 100), div('2026-11-15', 250, { type: 'RENDIMENTO', symbol: 'HGLG11' })],
    transactions: [buy('2026-10-05', 1000, 10), sell('2026-11-10', 1000, 15)],
    classValuesNow: { ACOES: 6000, FIIS: 3000, OUTROS: 1000 },
    targets: { ACOES: 50, FIIS: 40 },
  });

  it('texto legível com valores em R$, metas e disclaimer no fim', () => {
    const text = factsToText(rich);
    expect(text).toContain('Resumo de novembro de 2026');
    expect(text).toContain('10.000,00');
    expect(text).toContain('11.000,00');
    expect(text).toContain('350,00');
    expect(text).toContain('Ações');
    expect(text).toContain('acima da sua meta');
    expect(text).toContain('abaixo da sua meta');
    expect(text).toContain('15.000,00');
    expect(text.trimEnd().endsWith('não é recomendação de compra ou venda.')).toBe(true);
  });

  it('o próprio texto de fatos não dispara a trava CVM', () => {
    expect(detectRecommendation(factsToText(rich))).toBeNull();
  });

  it('sem patrimônio e sem metas: linha de aviso, omite metas', () => {
    const text = factsToText(buildMonthlyFacts({ month: '2026-11' }));
    expect(text).toContain('sem registros');
    expect(text).not.toContain('Suas metas');
    expect(text).toContain('nenhum pagamento registrado');
    expect(text).toContain('não é recomendação de compra ou venda.');
    expect(detectRecommendation(text)).toBeNull();
  });
});

describe('previousMonth / monthLabel', () => {
  it('mês anterior, inclusive virada de ano', () => {
    expect(previousMonth('2026-12-11')).toBe('2026-11');
    expect(previousMonth('2027-01-05')).toBe('2026-12');
    expect(previousMonth('2026-03-01')).toBe('2026-02');
  });

  it('rótulo em pt-BR', () => {
    expect(monthLabel('2026-11')).toBe('novembro de 2026');
    expect(monthLabel('2027-01')).toBe('janeiro de 2027');
    expect(monthLabel('2026-03')).toBe('março de 2026');
  });
});

describe('detectRecommendation — deve pegar', () => {
  const positives = [
    'Recomendo a compra de PETR4.',
    'Recomendamos vender suas cotas.',
    'Nossa recomendação de venda para o ativo.',
    'RECOMENDAÇÃO DE COMPRA para o papel.',
    'Compre PETR4 agora.',
    'Venda suas cotas de HGLG11.',
    'Você deve comprar mais ações.',
    'Você deveria vender parte da posição.',
    'Considere vender parte da posição.',
    'Vale a pena comprar FIIs agora.',
    'Comprar agora vale a pena.',
    'Sugiro vender o papel.',
    'Sugerimos a compra do fundo.',
    'Indicamos comprar mais cotas.',
    'É hora de vender.',
    'Momento de comprar ações.',
    'Preço-alvo de R$ 40 para PETR4.',
    'Uma oportunidade de compra surgiu no setor.',
    'Aumente sua posição em FIIs.',
    'Reduza a exposição a ações.',
    'Diminua a posição em PETR4.',
    'Invista em PETR4.',
    'Mantenha a posição atual.',
    'Compre mais cotas do fundo.',
    'Recomendo PETR4 para a carteira.',
  ];
  it.each(positives)('pega: %s', (text) => {
    expect(detectRecommendation(text)).not.toBeNull();
  });

  it('retorna o trecho do texto original', () => {
    expect(detectRecommendation('Compre PETR4 agora.')).toContain('Compre');
  });

  it('negação em outra oração não protege a recomendação', () => {
    expect(
      detectRecommendation('Não é recomendação de compra ou venda. Compre PETR4.'),
    ).not.toBeNull();
    expect(
      detectRecommendation('Não é recomendação, mas vale a pena comprar PETR4.'),
    ).not.toBeNull();
  });
});

describe('detectRecommendation — linguagem factual não pega', () => {
  const negatives = [
    'Vendas de ações no mês somaram R$ 15.000,00.',
    'Você comprou 100 ações e vendeu 50 no mês.',
    'Total vendido de R$ 20.000,00; você continua isento.',
    'Ações estão 5,00% acima da sua meta.',
    'Não é recomendação de compra ou venda.',
    'Este resumo não constitui recomendação de compra.',
    'A venda de ações ficou dentro do limite de isenção.',
    'Compras de R$ 1.005,00 em 1 operação; vendas de R$ 605,00.',
    'Proventos recebidos somaram R$ 350,00 no mês.',
    'O imposto estimado deve ser conferido com o informe da corretora.',
    'Mantenha seus registros atualizados.',
    'Seu investimento rendeu no mês e o patrimônio cresceu.',
    '',
  ];
  it.each(negatives)('não pega: %s', (text) => {
    expect(detectRecommendation(text)).toBeNull();
  });
});

describe('cache e cota do resumo', () => {
  const entry = (texto: string): CachedMonthlySummary => ({
    texto,
    fonte: 'ia',
    geradoEm: '2026-12-01T12:00:00.000Z',
  });

  it('canGenerateSummary: cota de 1 por mês', () => {
    expect(canGenerateSummary(null, '2026-11')).toBe(true);
    expect(canGenerateSummary(undefined, '2026-11')).toBe(true);
    expect(canGenerateSummary({}, '2026-11')).toBe(true);
    expect(canGenerateSummary({ '2026-11': entry('x') }, '2026-11')).toBe(false);
    expect(canGenerateSummary({ '2026-11': entry('x') }, '2026-12')).toBe(true);
  });

  it('pruneSummaryCache mantém os meses mais recentes, ordenados', () => {
    const cache: MonthlySummaryCache = {};
    for (let i = 0; i < 14; i++) {
      const year = 2025 + Math.floor(i / 12);
      const month = String((i % 12) + 1).padStart(2, '0');
      cache[`${year}-${month}`] = entry(`resumo ${i}`);
    }
    const pruned = pruneSummaryCache(cache);
    expect(Object.keys(pruned)).toHaveLength(12);
    expect(Object.keys(pruned)[0]).toBe('2025-03');
    expect(Object.keys(pruned).at(-1)).toBe('2026-02');
    expect(Object.keys(cache)).toHaveLength(14); // original intacto
    expect(pruneSummaryCache(cache, 2)).toEqual({
      '2026-01': entry('resumo 12'),
      '2026-02': entry('resumo 13'),
    });
    expect(pruneSummaryCache(cache, 0)).toEqual({});
  });
});

describe('ativação', () => {
  it('eventos na ordem do funil', () => {
    expect(ACTIVATION_EVENTS).toEqual([
      'importou',
      'conferiu',
      'viu_proventos',
      'recebeu_resumo',
    ]);
  });

  it('só registra com consentimento explícito e uma vez', () => {
    expect(shouldRecordActivation(null, 'importou', true)).toBe(true);
    expect(shouldRecordActivation({}, 'importou', true)).toBe(true);
    expect(shouldRecordActivation({}, 'importou', false)).toBe(false);
    expect(shouldRecordActivation({}, 'importou', null)).toBe(false);
    expect(shouldRecordActivation({}, 'importou', undefined)).toBe(false);
    expect(
      shouldRecordActivation({ importou: '2026-12-01T00:00:00Z' }, 'importou', true),
    ).toBe(false);
  });

  it('recordActivation não sobrescreve a 1ª vez nem muta o original', () => {
    const first = recordActivation(null, 'importou', '2026-12-01T10:00:00Z');
    expect(first).toEqual({ importou: '2026-12-01T10:00:00Z' });
    const again = recordActivation(first, 'importou', '2026-12-05T10:00:00Z');
    expect(again.importou).toBe('2026-12-01T10:00:00Z');
    const next = recordActivation(first, 'conferiu', '2026-12-02T10:00:00Z');
    expect(next).toEqual({
      importou: '2026-12-01T10:00:00Z',
      conferiu: '2026-12-02T10:00:00Z',
    });
    expect(first).toEqual({ importou: '2026-12-01T10:00:00Z' });
  });

  it('progresso: feitos, faltam e completo', () => {
    expect(activationProgress(null)).toEqual({
      feitos: [],
      faltam: [...ACTIVATION_EVENTS],
      completo: false,
    });
    const parcial = activationProgress({ conferiu: '2026-12-02', importou: '2026-12-01' });
    expect(parcial.feitos).toEqual(['importou', 'conferiu']); // ordem do funil
    expect(parcial.faltam).toEqual(['viu_proventos', 'recebeu_resumo']);
    expect(parcial.completo).toBe(false);
    const tudo = activationProgress({
      importou: 'a', conferiu: 'b', viu_proventos: 'c', recebeu_resumo: 'd',
    });
    expect(tudo.completo).toBe(true);
    expect(tudo.faltam).toEqual([]);
  });
});

describe('sanitizeFeedback', () => {
  it('válido: trim e tipo preservado', () => {
    expect(sanitizeFeedback({ tipo: 'duvida', mensagem: '  como importo?  ' })).toEqual({
      tipo: 'duvida',
      mensagem: 'como importo?',
    });
    expect(sanitizeFeedback({ tipo: 'problema', mensagem: 'abc' })?.tipo).toBe('problema');
  });

  it('tipo inválido ou ausente vira outro', () => {
    expect(sanitizeFeedback({ tipo: 'elogio', mensagem: 'muito bom o app' })?.tipo).toBe('outro');
    expect(sanitizeFeedback({ mensagem: 'muito bom o app' })?.tipo).toBe('outro');
    expect(sanitizeFeedback({ tipo: 42, mensagem: 'muito bom o app' })?.tipo).toBe('outro');
  });

  it('mensagem curta, vazia, gigante ou não-string: null', () => {
    expect(sanitizeFeedback({ tipo: 'duvida', mensagem: 'oi' })).toBeNull();
    expect(sanitizeFeedback({ tipo: 'duvida', mensagem: '   ' })).toBeNull();
    expect(sanitizeFeedback({ tipo: 'duvida', mensagem: 'x'.repeat(2001) })).toBeNull();
    expect(sanitizeFeedback({ tipo: 'duvida', mensagem: 123 })).toBeNull();
    expect(sanitizeFeedback({ tipo: 'duvida' })).toBeNull();
    expect(sanitizeFeedback({ tipo: 'sugestao', mensagem: 'x'.repeat(2000) })).not.toBeNull();
  });
});
