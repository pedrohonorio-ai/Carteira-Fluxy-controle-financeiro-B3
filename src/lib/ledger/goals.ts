/**
 * Metas por faixas, aporte guiado e "Outros ativos" manuais
 * (Onda A, rodada 3 — follow-up 5, item 6 e ordem 3).
 *
 * Trava CVM: toda comparação é contra a meta que o PRÓPRIO usuário
 * definiu. Nada aqui recomenda ativo, sugere venda ou promete retorno:
 * - o aporte guiado só distribui um valor informado pelo usuário entre
 *   as classes, para aproximar a carteira das faixas dele (só aportes);
 * - dentro da classe mostramos apenas a participação atual de cada ativo
 *   que ele já tem (fato), sem indicar qual comprar;
 * - a simulação usa taxa assumida e editável pelo usuário, rotulada
 *   como simulação — não é promessa nem projeção do Fluxy.
 *
 * "Outros ativos (manual)": o que o Fluxy ainda não cobre com cotação
 * automática (Tesouro/renda fixa, CDB/LCI/LCA, fundos, cripto, exterior,
 * caixa). O usuário digita nome, classe e saldo e atualiza quando
 * quiser; a data da última atualização fica visível. Entra no patrimônio
 * total e nas faixas como a classe OUTROS. Sem cotação automática e sem
 * promessa de rentabilidade.
 *
 * Persistência: campos do próprio usuário no doc users/{uid}
 * (`outrosAtivos`, `metasFaixas`), como meta/conferência da rodada 2 —
 * as regras atuais aceitam campos extras do dono; sem mudança de regras.
 */

/** Classes de alocação das faixas. OUTROS = outros ativos manuais. */
export type AllocationClass = 'ACOES' | 'FIIS' | 'OUTROS';

export const ALLOCATION_CLASSES: AllocationClass[] = ['ACOES', 'FIIS', 'OUTROS'];

export const ALLOCATION_CLASS_LABEL: Record<AllocationClass, string> = {
  ACOES: 'Ações',
  FIIS: 'FIIs',
  OUTROS: 'Outros ativos (manual)',
};

/** Subclasse do ativo manual — só organiza a lista; a faixa é OUTROS. */
export type ManualAssetClass =
  | 'TESOURO_RENDA_FIXA'
  | 'CDB_LCI_LCA'
  | 'FUNDOS'
  | 'CRIPTO'
  | 'EXTERIOR'
  | 'CAIXA'
  | 'OUTRO';

export const MANUAL_ASSET_CLASS_LABEL: Record<ManualAssetClass, string> = {
  TESOURO_RENDA_FIXA: 'Tesouro / renda fixa',
  CDB_LCI_LCA: 'CDB / LCI / LCA',
  FUNDOS: 'Fundos',
  CRIPTO: 'Cripto',
  EXTERIOR: 'Exterior',
  CAIXA: 'Caixa / conta',
  OUTRO: 'Outro',
};

export interface ManualAsset {
  id: string;
  nome: string;
  classe: ManualAssetClass;
  /** Saldo atual digitado pelo usuário (R$). Nunca negativo. */
  saldo: number;
  /** ISO (YYYY-MM-DD) da última atualização do saldo. */
  atualizadoEm: string;
}

/** % alvo por classe, definido pelo usuário (0–100 cada). */
export type AllocationTargets = Partial<Record<AllocationClass, number>>;

/** Valor atual por classe (R$). */
export type ClassValues = Record<AllocationClass, number>;

const finite = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) ? n : 0;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Total dos outros ativos manuais (saldos negativos contam como 0). */
export function manualAssetsTotal(assets: ManualAsset[] | undefined | null): number {
  if (!assets) return 0;
  return round2(assets.reduce((acc, a) => acc + Math.max(0, finite(a.saldo)), 0));
}

/**
 * Valor por classe a partir do que a tela já tem: ações e FIIs pela
 * cotação atual (quantidade × preço) e OUTROS pela soma dos saldos
 * manuais. Patrimônio total = soma das três classes.
 */
export function classValues(input: {
  stocksValue: number;
  fiisValue: number;
  manualAssets?: ManualAsset[] | null;
}): ClassValues {
  return {
    ACOES: round2(Math.max(0, finite(input.stocksValue))),
    FIIS: round2(Math.max(0, finite(input.fiisValue))),
    OUTROS: manualAssetsTotal(input.manualAssets),
  };
}

export function patrimonyTotal(values: ClassValues): number {
  return round2(ALLOCATION_CLASSES.reduce((acc, c) => acc + Math.max(0, finite(values[c])), 0));
}

export interface TargetValidation {
  /** Soma dos % definidos. */
  soma: number;
  /** Todas as classes com meta definida (inclusive 0%). */
  definidas: AllocationClass[];
  /** Soma fecha 100% (tolerância de 0,5 p.p. p/ arredondamento). */
  fecha100: boolean;
}

export function validateTargets(targets: AllocationTargets | undefined | null): TargetValidation {
  const definidas = ALLOCATION_CLASSES.filter(
    (c) => targets != null && typeof targets[c] === 'number' && Number.isFinite(targets[c]),
  );
  const soma = round2(definidas.reduce((acc, c) => acc + Math.max(0, targets![c]!), 0));
  return { soma, definidas, fecha100: Math.abs(soma - 100) <= 0.5 };
}

export interface AllocationDeviation {
  classe: AllocationClass;
  valor: number;
  /** Participação atual no patrimônio (%). 0 se patrimônio zerado. */
  pctAtual: number;
  /** % alvo do usuário; null se ele não definiu meta p/ a classe. */
  pctAlvo: number | null;
  /** Valor que a classe teria se estivesse exatamente na meta (R$). */
  valorAlvo: number | null;
  /** pctAtual − pctAlvo, em pontos percentuais. null sem meta. */
  desvioPp: number | null;
  /** valor − valorAlvo (R$; positivo = acima da meta dele). null sem meta. */
  desvioReais: number | null;
}

/**
 * Atual × alvo por classe, sempre contra a meta do próprio usuário.
 * Desvio é descrição, não recomendação: acima/abaixo da faixa que ele
 * mesmo escolheu.
 */
export function allocationDeviation(
  values: ClassValues,
  targets: AllocationTargets | undefined | null,
): AllocationDeviation[] {
  const total = patrimonyTotal(values);
  return ALLOCATION_CLASSES.map((classe) => {
    const valor = round2(Math.max(0, finite(values[classe])));
    const pctAtual = total > 0 ? round2((valor / total) * 100) : 0;
    const raw = targets?.[classe];
    const pctAlvo =
      typeof raw === 'number' && Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : null;
    const valorAlvo = pctAlvo != null ? round2((pctAlvo / 100) * total) : null;
    return {
      classe,
      valor,
      pctAtual,
      pctAlvo,
      valorAlvo,
      desvioPp: pctAlvo != null ? round2(pctAtual - pctAlvo) : null,
      desvioReais: valorAlvo != null ? round2(valor - valorAlvo) : null,
    };
  });
}

export interface ContributionSlice {
  classe: AllocationClass;
  /** Quanto do aporte vai p/ a classe (R$, nunca negativo). */
  aporte: number;
  valorFinal: number;
  pctFinal: number;
  pctAlvo: number;
  desvioFinalPp: number;
}

export interface ContributionPlan {
  totalAporte: number;
  patrimonioAntes: number;
  patrimonioDepois: number;
  /** true quando as faixas não somavam 100% e foram normalizadas. */
  normalizado: boolean;
  somaFaixas: number;
  fatias: ContributionSlice[];
}

/**
 * Distribuição do aporte do mês que mais aproxima a carteira das faixas
 * do usuário — determinística, só aportes (nunca sugere venda nem ativo
 * específico; a divisão é por classe).
 *
 * Algoritmo: com o patrimônio final (antes + aporte), o valor ideal de
 * cada classe é meta% × final. Classes abaixo do ideal têm "déficit".
 * Se a soma dos déficits cobre o aporte inteiro, ele é repartido em
 * proporção aos déficits (quem está mais longe da meta recebe mais).
 * Se sobra (todas já na meta ou acima), o restante segue os pesos das
 * metas, mantendo as proporções. Arredondamento em centavos pelo maior
 * resto: a soma das fatias é exatamente o aporte informado.
 *
 * Faixas que não somam 100% são normalizadas proporcionalmente e o fato
 * é sinalizado (`normalizado`) para a tela rotular — nunca em silêncio.
 * Sem nenhuma meta definida ou aporte ≤ 0: retorna null.
 */
export function distributeContribution(
  values: ClassValues,
  targets: AllocationTargets | undefined | null,
  amount: number,
): ContributionPlan | null {
  const aporte = round2(finite(amount));
  if (aporte <= 0) return null;
  const validation = validateTargets(targets);
  if (validation.definidas.length === 0 || validation.soma <= 0) return null;

  const antes = patrimonyTotal(values);
  const depois = round2(antes + aporte);
  const normalizado = !validation.fecha100;
  // Peso de cada classe: meta normalizada p/ somar 100%. Classe sem meta
  // definida tem peso 0 (não recebe aporte — o usuário não pediu faixa).
  const peso = (c: AllocationClass): number => {
    const raw = targets?.[c];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
    return (raw / validation.soma) * 100;
  };

  const deficits = ALLOCATION_CLASSES.map((c) => {
    const ideal = (peso(c) / 100) * depois;
    return Math.max(0, ideal - Math.max(0, finite(values[c])));
  });
  const somaDeficits = deficits.reduce((a, b) => a + b, 0);

  let raw: number[];
  if (somaDeficits >= aporte) {
    raw = deficits.map((d) => (aporte * d) / somaDeficits);
  } else {
    const resto = aporte - somaDeficits;
    raw = ALLOCATION_CLASSES.map(
      (c, i) => deficits[i]! + (resto * peso(c)) / 100,
    );
  }

  // Centavos exatos pelo maior resto.
  const cents = raw.map((v) => Math.floor(v * 100));
  let faltam = Math.round(aporte * 100) - cents.reduce((a, b) => a + b, 0);
  const ordem = raw
    .map((v, i) => ({ i, resto: v * 100 - Math.floor(v * 100) }))
    .sort((a, b) => b.resto - a.resto);
  for (const { i } of ordem) {
    if (faltam <= 0) break;
    cents[i]! += 1;
    faltam -= 1;
  }

  const fatias = ALLOCATION_CLASSES.map((classe, i) => {
    const fatia = cents[i]! / 100;
    const valorFinal = round2(Math.max(0, finite(values[classe])) + fatia);
    const pctFinal = depois > 0 ? round2((valorFinal / depois) * 100) : 0;
    const pctAlvo = round2(peso(classe));
    return {
      classe,
      aporte: fatia,
      valorFinal,
      pctFinal,
      pctAlvo,
      desvioFinalPp: round2(pctFinal - pctAlvo),
    };
  });

  return {
    totalAporte: aporte,
    patrimonioAntes: antes,
    patrimonioDepois: depois,
    normalizado,
    somaFaixas: validation.soma,
    fatias,
  };
}

export interface ClassCompositionItem {
  symbol: string;
  valor: number;
  /** Participação dentro da classe (%). */
  pctClasse: number;
  /** Participação no patrimônio total (%). */
  pctCarteira: number;
}

/**
 * Composição atual de uma classe (fato): quanto cada ativo que o usuário
 * já tem representa na classe e na carteira. Sem meta por ativo e sem
 * indicação de compra — só a foto atual, da maior p/ a menor posição.
 */
export function classComposition(
  items: { symbol: string; valor: number }[],
  patrimony: number,
): ClassCompositionItem[] {
  const valid = items
    .map((i) => ({ symbol: i.symbol, valor: round2(Math.max(0, finite(i.valor))) }))
    .filter((i) => i.valor > 0);
  const classTotal = valid.reduce((acc, i) => acc + i.valor, 0);
  return valid
    .map((i) => ({
      symbol: i.symbol,
      valor: i.valor,
      pctClasse: classTotal > 0 ? round2((i.valor / classTotal) * 100) : 0,
      pctCarteira: patrimony > 0 ? round2((i.valor / patrimony) * 100) : 0,
    }))
    .sort((a, b) => b.valor - a.valor);
}

/** Premissa padrão da simulação: conservadora e sempre rotulada na tela. */
export const SIMULATION_DEFAULT_ANNUAL_RATE_PCT = 6;
/** Premissa padrão de rendimento p/ converter meta de renda em patrimônio. */
export const SIMULATION_DEFAULT_YIELD_PCT = 6;

export interface SimulationInput {
  /** Patrimônio inicial (R$). */
  initial: number;
  /** Aporte mensal recorrente (R$). */
  monthly: number;
  /** Taxa anual ASSUMIDA pelo usuário (% a.a.). Pode ser 0 ou negativa. */
  annualRatePct: number;
  months: number;
}

export interface SimulationPoint {
  month: number;
  /** Total aportado até aqui (inicial + aportes), sem rendimento. */
  aportado: number;
  /** Saldo simulado com a taxa assumida. */
  saldo: number;
}

/**
 * Simulação de aportes mensais recorrentes. Premissas explícitas:
 * aporte no fim de cada mês; taxa mensal equivalente à anual assumida
 * ((1+anual)^(1/12) − 1); sem impostos, taxas ou inflação. É matemática
 * sobre a premissa do usuário — não promessa de retorno.
 */
export function simulateContributions(input: SimulationInput): SimulationPoint[] {
  const months = Math.max(0, Math.min(1200, Math.floor(finite(input.months))));
  const initial = Math.max(0, finite(input.initial));
  const monthly = Math.max(0, finite(input.monthly));
  const annual = finite(input.annualRatePct) / 100;
  const monthlyRate = annual <= -1 ? -1 : Math.pow(1 + annual, 1 / 12) - 1;

  const points: SimulationPoint[] = [
    { month: 0, aportado: round2(initial), saldo: round2(initial) },
  ];
  let saldo = initial;
  for (let m = 1; m <= months; m++) {
    saldo = saldo * (1 + monthlyRate) + monthly;
    points.push({
      month: m,
      aportado: round2(initial + monthly * m),
      saldo: round2(Math.max(0, saldo)),
    });
  }
  return points;
}

/**
 * Em quantos meses a simulação atinge a meta de patrimônio (null se não
 * atinge em até 50 anos com as premissas dadas). Meta já atingida = 0.
 */
export function monthsToReachGoal(
  input: Omit<SimulationInput, 'months'> & { goal: number },
): number | null {
  const goal = finite(input.goal);
  if (goal <= 0) return null;
  if (Math.max(0, finite(input.initial)) >= goal) return 0;
  const points = simulateContributions({ ...input, months: 600 });
  const hit = points.find((p) => p.saldo >= goal);
  return hit ? hit.month : null;
}

/**
 * Patrimônio que, à taxa de rendimento ASSUMIDA pelo usuário, geraria a
 * meta de renda mensal: meta × 12 ÷ rendimento. Premissa dele, rotulada
 * — rendimento real varia e não é garantido.
 */
export function incomeGoalPatrimony(
  monthlyIncomeGoal: number,
  assumedYieldPct: number,
): number | null {
  const goal = finite(monthlyIncomeGoal);
  const y = finite(assumedYieldPct);
  if (goal <= 0 || y <= 0) return null;
  return round2((goal * 12) / (y / 100));
}

/** Sanitiza p/ o Firestore: sem undefined, saldo ≥ 0, nome cortado. */
export function sanitizeManualAssets(assets: ManualAsset[]): ManualAsset[] {
  return assets
    .filter((a) => a && typeof a.nome === 'string' && a.nome.trim().length > 0)
    .map((a) => ({
      id: String(a.id || ''),
      nome: a.nome.trim().slice(0, 80),
      classe: (Object.keys(MANUAL_ASSET_CLASS_LABEL) as ManualAssetClass[]).includes(a.classe)
        ? a.classe
        : 'OUTRO',
      saldo: round2(Math.max(0, finite(a.saldo))),
      atualizadoEm:
        typeof a.atualizadoEm === 'string' && /^\d{4}-\d{2}-\d{2}/.test(a.atualizadoEm)
          ? a.atualizadoEm.slice(0, 10)
          : new Date().toISOString().slice(0, 10),
    }));
}

/** Sanitiza as faixas: só classes conhecidas, % entre 0 e 100. */
export function sanitizeTargets(
  targets: AllocationTargets | undefined | null,
): AllocationTargets {
  const out: AllocationTargets = {};
  for (const c of ALLOCATION_CLASSES) {
    const raw = targets?.[c];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      out[c] = round2(Math.min(100, Math.max(0, raw)));
    }
  }
  return out;
}
