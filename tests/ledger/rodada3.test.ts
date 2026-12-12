import { describe, expect, it } from 'vitest';
import {
  allocationDeviation,
  classComposition,
  classValues,
  distributeContribution,
  incomeGoalPatrimony,
  manualAssetsToCsv,
  manualAssetsTotal,
  monthsToReachGoal,
  patrimonyTotal,
  portfolioToJson,
  sanitizeManualAssets,
  sanitizeTargets,
  simulateContributions,
  validateTargets,
  type ManualAsset,
} from '../../src/lib/ledger';

const manuais: ManualAsset[] = [
  { id: 'm1', nome: 'Tesouro Selic 2029', classe: 'TESOURO_RENDA_FIXA', saldo: 30000, atualizadoEm: '2026-12-01' },
  { id: 'm2', nome: 'CDB banco X', classe: 'CDB_LCI_LCA', saldo: 10000, atualizadoEm: '2026-11-15' },
  { id: 'm3', nome: 'Saldo negativo (erro)', classe: 'CAIXA', saldo: -500, atualizadoEm: '2026-12-01' },
];

describe('outros ativos manuais e patrimônio', () => {
  it('soma só saldos válidos (negativo conta 0)', () => {
    expect(manualAssetsTotal(manuais)).toBe(40000);
    expect(manualAssetsTotal(undefined)).toBe(0);
    expect(manualAssetsTotal([])).toBe(0);
  });

  it('patrimônio total inclui manuais nas classes', () => {
    const values = classValues({ stocksValue: 50000, fiisValue: 10000, manualAssets: manuais });
    expect(values).toEqual({ ACOES: 50000, FIIS: 10000, OUTROS: 40000 });
    expect(patrimonyTotal(values)).toBe(100000);
  });

  it('sanitiza p/ Firestore: sem undefined, saldo ≥ 0, classe válida, data válida', () => {
    const out = sanitizeManualAssets([
      { id: 'a', nome: '  Fundo Y  ', classe: 'FUNDOS', saldo: 1234.567, atualizadoEm: '2026-12-01T10:00:00Z' },
      { id: 'b', nome: '', classe: 'CRIPTO', saldo: 10, atualizadoEm: '2026-12-01' },
      // @ts-expect-error classe inválida vinda de dado antigo
      { id: 'c', nome: 'Estranho', classe: 'XYZ', saldo: -1, atualizadoEm: 'lixo' },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      id: 'a', nome: 'Fundo Y', classe: 'FUNDOS', saldo: 1234.57, atualizadoEm: '2026-12-01',
    });
    expect(out[1]!.classe).toBe('OUTRO');
    expect(out[1]!.saldo).toBe(0);
    expect(out[1]!.atualizadoEm).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(JSON.stringify(out)).not.toContain('undefined');
  });
});

describe('metas por faixas e desvio', () => {
  const values = { ACOES: 50000, FIIS: 10000, OUTROS: 40000 };

  it('valida soma das faixas', () => {
    expect(validateTargets({ ACOES: 50, FIIS: 30, OUTROS: 20 })).toEqual({
      soma: 100, definidas: ['ACOES', 'FIIS', 'OUTROS'], fecha100: true,
    });
    expect(validateTargets({ ACOES: 60, FIIS: 30 }).fecha100).toBe(false);
    expect(validateTargets(undefined).definidas).toEqual([]);
    expect(validateTargets({ ACOES: 0 }).definidas).toEqual(['ACOES']);
  });

  it('desvio em p.p. e R$ contra a meta do usuário', () => {
    const rows = allocationDeviation(values, { ACOES: 40, FIIS: 40, OUTROS: 20 });
    const acoes = rows.find((r) => r.classe === 'ACOES')!;
    expect(acoes.pctAtual).toBe(50);
    expect(acoes.desvioPp).toBe(10);
    expect(acoes.valorAlvo).toBe(40000);
    expect(acoes.desvioReais).toBe(10000);
    const fiis = rows.find((r) => r.classe === 'FIIS')!;
    expect(fiis.desvioPp).toBe(-30);
    expect(fiis.desvioReais).toBe(-30000);
  });

  it('classe sem meta: desvio null (sem inventar alvo); patrimônio zerado não quebra', () => {
    const rows = allocationDeviation(values, { ACOES: 100 });
    expect(rows.find((r) => r.classe === 'FIIS')!.desvioPp).toBeNull();
    const zero = allocationDeviation({ ACOES: 0, FIIS: 0, OUTROS: 0 }, { ACOES: 50 });
    expect(zero[0]!.pctAtual).toBe(0);
    expect(zero[0]!.desvioReais).toBe(0);
  });

  it('sanitiza faixas entre 0 e 100', () => {
    expect(sanitizeTargets({ ACOES: 150, FIIS: -5 })).toEqual({ ACOES: 100, FIIS: 0 });
    expect(sanitizeTargets(null)).toEqual({});
  });
});

describe('aporte guiado por faixas', () => {
  const values = { ACOES: 50000, FIIS: 10000, OUTROS: 40000 };
  const metas = { ACOES: 40, FIIS: 40, OUTROS: 20 };

  it('distribui só p/ quem está abaixo da meta, proporcional ao déficit', () => {
    // Depois: 110 mil. Ideais: 44/44/22 mil. Déficits: FIIS 34 mil,
    // OUTROS 0 (40 > 22), ACOES 0. Aporte de 10 mil vai todo p/ FIIs.
    const plan = distributeContribution(values, metas, 10000)!;
    expect(plan.normalizado).toBe(false);
    expect(plan.fatias.find((f) => f.classe === 'FIIS')!.aporte).toBe(10000);
    expect(plan.fatias.find((f) => f.classe === 'ACOES')!.aporte).toBe(0);
    expect(plan.fatias.find((f) => f.classe === 'OUTROS')!.aporte).toBe(0);
    expect(plan.patrimonioDepois).toBe(110000);
  });

  it('reparte entre déficits e soma exatamente o aporte (centavos)', () => {
    const plan = distributeContribution(
      { ACOES: 0, FIIS: 0, OUTROS: 0 },
      { ACOES: 50, FIIS: 30, OUTROS: 20 },
      1000.01,
    )!;
    const soma = plan.fatias.reduce((a, f) => a + f.aporte, 0);
    expect(Math.round(soma * 100)).toBe(100001);
    expect(plan.fatias.find((f) => f.classe === 'ACOES')!.aporte).toBeCloseTo(500, 0);
    expect(plan.fatias.every((f) => f.aporte >= 0)).toBe(true);
  });

  it('carteira já nas faixas: aporte mantém as proporções das metas', () => {
    const plan = distributeContribution(
      { ACOES: 40000, FIIS: 40000, OUTROS: 20000 },
      metas,
      10000,
    )!;
    expect(plan.fatias.map((f) => f.aporte)).toEqual([4000, 4000, 2000]);
    expect(plan.fatias.every((f) => Math.abs(f.desvioFinalPp) < 0.01)).toBe(true);
  });

  it('faixas que não somam 100% são normalizadas e sinalizadas', () => {
    const plan = distributeContribution(values, { ACOES: 60, FIIS: 30 }, 9000)!;
    expect(plan.normalizado).toBe(true);
    expect(plan.somaFaixas).toBe(90);
    // Classe sem meta não recebe aporte.
    expect(plan.fatias.find((f) => f.classe === 'OUTROS')!.aporte).toBe(0);
    expect(plan.fatias.reduce((a, f) => a + f.aporte, 0)).toBe(9000);
  });

  it('sem meta ou aporte inválido retorna null (nunca sugere venda)', () => {
    expect(distributeContribution(values, undefined, 1000)).toBeNull();
    expect(distributeContribution(values, metas, 0)).toBeNull();
    expect(distributeContribution(values, metas, -500)).toBeNull();
  });

  it('composição da classe é só a foto atual, maior p/ menor', () => {
    const comp = classComposition(
      [
        { symbol: 'PETR4', valor: 30000 },
        { symbol: 'VALE3', valor: 20000 },
        { symbol: 'ZERADA', valor: 0 },
      ],
      100000,
    );
    expect(comp).toEqual([
      { symbol: 'PETR4', valor: 30000, pctClasse: 60, pctCarteira: 30 },
      { symbol: 'VALE3', valor: 20000, pctClasse: 40, pctCarteira: 20 },
    ]);
  });
});

describe('simulador de aportes (premissas do usuário)', () => {
  it('taxa 0: saldo = inicial + aportes, sem rendimento inventado', () => {
    const serie = simulateContributions({ initial: 10000, monthly: 1000, annualRatePct: 0, months: 12 });
    expect(serie[12]).toEqual({ month: 12, aportado: 22000, saldo: 22000 });
  });

  it('taxa anual vira mensal equivalente; aporte no fim do mês', () => {
    const serie = simulateContributions({ initial: 0, monthly: 1000, annualRatePct: 12, months: 12 });
    // 12 aportes de 1.000 a ~0,949% a.m. ≈ 12.641 (último aporte sem render).
    expect(serie[12]!.aportado).toBe(12000);
    expect(serie[12]!.saldo).toBeGreaterThan(12600);
    expect(serie[12]!.saldo).toBeLessThan(12700);
    expect(serie[1]!.saldo).toBe(1000);
  });

  it('meses p/ meta: já atingida = 0; inalcançável = null', () => {
    expect(monthsToReachGoal({ initial: 100000, monthly: 0, annualRatePct: 6, goal: 50000 })).toBe(0);
    expect(monthsToReachGoal({ initial: 0, monthly: 0, annualRatePct: 0, goal: 1000 })).toBeNull();
    const meses = monthsToReachGoal({ initial: 0, monthly: 1000, annualRatePct: 0, goal: 12000 });
    expect(meses).toBe(12);
  });

  it('meta de renda vira patrimônio pela premissa de rendimento', () => {
    expect(incomeGoalPatrimony(1000, 6)).toBe(200000);
    expect(incomeGoalPatrimony(1000, 0)).toBeNull();
    expect(incomeGoalPatrimony(0, 6)).toBeNull();
  });
});

describe('exportação total com metas/conferência/outros ativos', () => {
  it('JSON v2 inclui metas, outros ativos e conferência', () => {
    const json = JSON.parse(
      portfolioToJson([], [], [], new Date('2026-12-11T00:00:00Z'), {
        metaRendaMensal: 3000,
        metasFaixas: { ACOES: 50, FIIS: 30, OUTROS: 20 },
        outrosAtivos: manuais.slice(0, 2),
        conferencia: { conferredAt: '2026-12-11' },
      }),
    );
    expect(json.versao).toBe(2);
    expect(json.metaRendaMensal).toBe(3000);
    expect(json.metasFaixas).toEqual({ ACOES: 50, FIIS: 30, OUTROS: 20 });
    expect(json.outrosAtivos).toHaveLength(2);
    expect(json.conferencia).toEqual({ conferredAt: '2026-12-11' });
  });

  it('sem extras, campos novos não aparecem (compatível)', () => {
    const json = JSON.parse(portfolioToJson([], [], [], new Date('2026-12-11T00:00:00Z')));
    expect(json.metaRendaMensal).toBeUndefined();
    expect(json.outrosAtivos).toBeUndefined();
  });

  it('CSV de outros ativos no modelo brasileiro', () => {
    const csv = manualAssetsToCsv(manuais.slice(0, 1));
    expect(csv).toBe(
      'nome;classe;saldo;atualizado_em\nTesouro Selic 2029;Tesouro / renda fixa;30000;2026-12-01\n',
    );
  });
});
