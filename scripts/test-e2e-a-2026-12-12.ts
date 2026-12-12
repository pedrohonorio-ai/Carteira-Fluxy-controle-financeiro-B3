/**
 * E2E local — Fluxy teste 100% (12/12/2026), parte A: importação B3.
 *
 * Roda contra os arquivos REAIS baixados pelo Pedro (movimentação +
 * relatório consolidado de novembro/2026), replicando em memória o
 * fluxo da tela (B3ImportPanel: prévia → abertura reconciliada) e o
 * dedup da gravação (portfolioService.importLedger). NÃO toca no
 * Firestore nem na conta real: o "estado gravado" é um objeto local.
 *
 * Uso: npx tsx scripts/test-e2e-a-2026-12-12.ts
 * Caminhos sobrescrevíveis: FLUXY_E2E_MOV / FLUXY_E2E_CONS.
 * Sai com código 1 se qualquer esperado × obtido divergir.
 */
import { readFileSync } from 'node:fs';
import readXlsxFile, { readSheetNames } from 'read-excel-file/node';
import {
  buildOpeningPlan,
  classifyAssetType,
  classifySymbol,
  filterNewDividends,
  filterNewTransactions,
  inferAssetType,
  inferOpeningReferenceDate,
  isSubscriptionRight,
  parseWorkbook,
  type ImportResult,
  type ImportedDividend,
  type ImportedTransaction,
} from '../src/lib/ledger';
import { computePositions } from '../src/lib/ledger/positions';
import { fixXlsxDimensions } from '../src/lib/ledger/xlsxFix';

const MOV_PATH =
  process.env.FLUXY_E2E_MOV ??
  '/home/hatch/workspace/user/files/movimentacao-2026-12-12-09-16-37_0_5krq.xlsx';
const CONS_PATH =
  process.env.FLUXY_E2E_CONS ??
  '/home/hatch/workspace/user/files/relatorio-consolidado-mensal-2026-novembro_1_f53w.xlsx';

// ---------------------------------------------------------------------------
// Tabela esperado × obtido
// ---------------------------------------------------------------------------
let failures = 0;
let checks = 0;
function check(label: string, expected: unknown, obtained: unknown) {
  checks++;
  const ok =
    typeof expected === 'number' && typeof obtained === 'number'
      ? Math.abs(expected - obtained) < 0.005
      : JSON.stringify(expected) === JSON.stringify(obtained);
  if (!ok) failures++;
  const fmt = (v: unknown) =>
    typeof v === 'number' ? String(Math.round(v * 100) / 100) : JSON.stringify(v);
  console.log(`| ${ok ? 'OK ' : 'FALHA'} | ${label} | ${fmt(expected)} | ${fmt(obtained)} |`);
}
const money = (xs: Array<{ amount: number }>) =>
  Math.round(xs.reduce((a, x) => a + x.amount, 0) * 100) / 100;

// ---------------------------------------------------------------------------
// Leitura igual à tela: corrige dimensão do XLSX da B3, lê todas as abas
// ---------------------------------------------------------------------------
async function loadWorkbook(path: string): Promise<ImportResult> {
  const bytes = fixXlsxDimensions(new Uint8Array(readFileSync(path)));
  const buf = Buffer.from(bytes);
  const names = await readSheetNames(buf as never);
  const sheets = [];
  for (const name of names) {
    sheets.push({
      name,
      rows: (await readXlsxFile(buf as never, { sheet: name })) as unknown[][],
    });
  }
  return parseWorkbook(sheets);
}

// ---------------------------------------------------------------------------
// Estado local + importação (prévia do painel + dedup do importLedger)
// ---------------------------------------------------------------------------
interface LocalState {
  transactions: ImportedTransaction[];
  dividends: ImportedDividend[];
}

function importInto(
  state: LocalState,
  result: ImportResult,
  averagePriceOverrides: Record<string, number | null> = {},
) {
  // Prévia (B3ImportPanel): frescas do arquivo + plano de abertura
  // reconciliado contra o já gravado E as frescas deste arquivo.
  const { fresh, duplicates } = filterNewTransactions(result.transactions, state.transactions);
  const referenceDate = inferOpeningReferenceDate(result);
  const openingPlan =
    result.positions.length > 0 && referenceDate
      ? buildOpeningPlan(
          result.positions,
          [...state.transactions, ...fresh],
          referenceDate,
          averagePriceOverrides,
        )
      : null;
  // Gravação (importLedger): filtra de novo contra o estado gravado.
  const txFilter = filterNewTransactions(
    [...result.transactions, ...(openingPlan?.transactions ?? [])],
    state.transactions,
  );
  const divFilter = filterNewDividends(result.dividends, state.dividends);
  state.transactions.push(...txFilter.fresh);
  state.dividends.push(...divFilter.fresh);
  return {
    referenceDate,
    openingPlan,
    previewFresh: fresh.length,
    previewDuplicates: duplicates.length,
    addedTransactions: txFilter.fresh.length,
    addedOpening: txFilter.fresh.filter((t) => t.importKey.startsWith('b3-abertura:')).length,
    duplicateTransactions: txFilter.duplicates.length,
    addedDividends: divFilter.fresh.length,
    duplicateDividends: divFilter.duplicates.length,
  };
}

const qtyOf = (state: LocalState, symbol: string) =>
  computePositions(state.transactions).find((p) => p.symbol === symbol)?.quantity ?? 0;
const openPositions = (state: LocalState) =>
  computePositions(state.transactions).filter((p) => Math.abs(p.quantity) > 1e-9);

async function main() {
  console.log('| resultado | verificação | esperado | obtido |');
  console.log('|---|---|---|---|');

  const mov = await loadWorkbook(MOV_PATH);
  const cons = await loadWorkbook(CONS_PATH);

  // --- 1. Parse da movimentação -------------------------------------------
  check('movimentação: tipo detectado', 'b3-movimentacao', mov.kind);
  check('movimentação: compras', 3, mov.transactions.length);
  check(
    'movimentação: compras (ativo qtd preço data)',
    [
      'BBAS3 20 16.73 2026-12-04',
      'BBAS3 30 14.58 2026-11-26',
      'FTCA11 8 6.18 2026-11-11',
    ],
    mov.transactions.map((t) => `${t.symbol} ${t.quantity} ${t.price} ${t.date}`),
  );
  check('movimentação: proventos', 18, mov.dividends.length);
  check('movimentação: total de proventos (R$)', 552.35, money(mov.dividends));
  check('movimentação: erros', 0, mov.errors.length);
  check(
    'movimentação: direitos RAIZ ignorados com aviso',
    12,
    mov.ignored.filter((i) => i.message.includes('Direito de subscrição')).length,
  );

  // --- 2. Parse do consolidado --------------------------------------------
  check('consolidado: tipo detectado', 'b3-consolidado', cons.kind);
  check('consolidado: posição (ativos)', 23, cons.positions.length);
  check(
    'consolidado: B3SA3 dentro, qtd',
    30,
    cons.positions.find((p) => p.symbol === 'B3SA3')?.quantity,
  );
  check(
    'consolidado: direitos RAIZ1/14/16 fora da posição',
    [],
    cons.positions
      .map((p) => p.symbol)
      .filter((s) => ['RAIZ1', 'RAIZ14', 'RAIZ16'].includes(s)),
  );
  check(
    'consolidado: direitos fora com aviso',
    3,
    cons.ignored.filter((i) => i.message.includes('Direito de subscrição')).length,
  );
  check(
    'consolidado: DCRA11 qtd (texto "1.330" = milhar)',
    1330,
    cons.positions.find((p) => p.symbol === 'DCRA11')?.quantity,
  );
  check(
    'consolidado: patrimônio a fechamento (R$)',
    50124.68,
    Math.round(
      cons.positions.reduce((a, p) => a + p.quantity * (p.closingPrice ?? 0), 0) * 100,
    ) / 100,
  );
  check('consolidado: negociações do mês', 3, cons.transactions.length);
  check('consolidado: proventos', 18, cons.dividends.length);
  check('consolidado: total de proventos (R$)', 547.68, money(cons.dividends));
  check('consolidado: erros', 0, cons.errors.length);
  check('consolidado: data de referência inferida', '2026-11-30', inferOpeningReferenceDate(cons));

  // --- 3. Classificação de tickers -----------------------------------------
  const expectedClass: Record<string, string> = {
    ALOS3: 'ACAO', B3SA3: 'ACAO', BBAS3: 'ACAO', BBSE3: 'ACAO', CPLE3: 'ACAO',
    CXSE3: 'ACAO', GGBR4: 'ACAO', ITUB4: 'ACAO', KLBN11: 'ACAO', KLBN3: 'ACAO',
    PETR4: 'ACAO', RAIZ55: 'ACAO', TAEE11: 'ACAO',
    DCRA11: 'FIAGRO', FTCA11: 'FIAGRO', RURA11: 'FIAGRO',
    GARE11: 'FII', HGLG11: 'FII', MXRF11: 'FII', SNEL11: 'FII', VGIR11: 'FII',
    VINO11: 'FII', XPSF11: 'FII',
  };
  for (const pos of cons.positions) {
    check(
      `classificação ${pos.symbol} (nome do arquivo)`,
      expectedClass[pos.symbol],
      classifyAssetType(pos.symbol, pos.name),
    );
  }
  check('BBAS3 não é FII (inferAssetType)', 'STOCK', inferAssetType('BBAS3'));
  check('B3SA3 fracionário é ação', 'ACAO', classifyAssetType('B3SA3F'));
  check('unit SANB11/BPAC11 = ação', ['ACAO', 'ACAO'], [
    classifyAssetType('SANB11'),
    classifyAssetType('BPAC11'),
  ]);
  check('ETF BOVA11 pelo nome', 'ETF', classifyAssetType('BOVA11', 'BOVA11 - ISHARES IBOVESPA FUNDO DE INDICE'));
  check('ETF IVVB11 pela lista', 'ETF', classifyAssetType('IVVB11'));
  check('BDR 32–35', ['BDR', 'BDR', 'BDR', 'BDR'], [32, 33, 34, 35].map((n) => classifyAssetType(`AAPL${n}`)));
  check('11 desconhecido não chuta FII', 'A_CLASSIFICAR', classifyAssetType('XXXX11'));
  check('direitos RAIZ1/14/16 detectados', [true, true, true], ['RAIZ1', 'RAIZ14', 'RAIZ16'].map(isSubscriptionRight));
  check(
    'IR: B3SA3 gravado como FII é corrigido p/ ação',
    'ACAO',
    classifySymbol('B3SA3', 'FII').assetClass,
  );
  check('IR: BDR fora do cálculo', 'NAO_SUPORTADO', classifySymbol('AAPL34').assetClass);

  // --- 4. Dedup cruzado movimentação × consolidado -------------------------
  check(
    'dedup tx consolidado×movimentação: novas/duplicadas',
    [1, 2], // só ALOS3 é nova; BBAS3/FTCA11 casam negócio×liquidação
    (() => {
      const f = filterNewTransactions(cons.transactions, mov.transactions);
      return [f.fresh.length, f.duplicates.length];
    })(),
  );
  check(
    'dedup tx movimentação×consolidado: novas/duplicadas',
    [1, 2], // só BBAS3 20 de dezembro é nova
    (() => {
      const f = filterNewTransactions(mov.transactions, cons.transactions);
      return [f.fresh.length, f.duplicates.length];
    })(),
  );
  check(
    'dedup proventos consolidado×movimentação: novos/duplicados',
    [4, 14],
    (() => {
      const f = filterNewDividends(cons.dividends, mov.dividends);
      return [f.fresh.length, f.duplicates.length];
    })(),
  );
  check(
    'dedup proventos movimentação×consolidado: novos/duplicados',
    [4, 14],
    (() => {
      const f = filterNewDividends(mov.dividends, cons.dividends);
      return [f.fresh.length, f.duplicates.length];
    })(),
  );

  // --- 5. Abertura a partir do estado gravado conhecido --------------------
  // Conta hoje: compras da movimentação + ALOS3 16 do consolidado;
  // proventos da movimentação. Posição: ALOS3 16, BBAS3 50, FTCA11 8.
  const state: LocalState = {
    transactions: [
      ...mov.transactions,
      ...cons.transactions.filter((t) => t.symbol === 'ALOS3'),
    ],
    dividends: [...mov.dividends],
  };
  check('estado gravado: ALOS3/BBAS3/FTCA11', [16, 50, 8], [
    qtyOf(state, 'ALOS3'),
    qtyOf(state, 'BBAS3'),
    qtyOf(state, 'FTCA11'),
  ]);

  const first = importInto(state, cons);
  const plan = first.openingPlan!;
  const row = (s: string) => plan.rows.find((r) => r.symbol === s)!;
  check('abertura: operações novas do arquivo (prévia)', 0, first.previewFresh);
  check('abertura: lançamentos de abertura', 23, first.addedOpening);
  check('abertura ALOS3 (arquivo/registrado/abertura)', [128, 16, 112], [
    row('ALOS3').fileQuantity, row('ALOS3').registeredQuantity, row('ALOS3').openingQuantity,
  ]);
  // BBAS3: 50 gravados, mas 20 são de 04/12 (depois da posição de 30/11):
  // abertura = 179 − 30 = 149 e a compra de dezembro fica por cima (199).
  check('abertura BBAS3 (arquivo/registrado até 30-11/abertura)', [179, 30, 149], [
    row('BBAS3').fileQuantity, row('BBAS3').registeredQuantity, row('BBAS3').openingQuantity,
  ]);
  check('abertura FTCA11 (arquivo/registrado/abertura)', [408, 8, 400], [
    row('FTCA11').fileQuantity, row('FTCA11').registeredQuantity, row('FTCA11').openingQuantity,
  ]);
  check('abertura: todas as linhas em abertura', 23, plan.rows.filter((r) => r.status === 'abertura').length);
  check(
    'abertura: PM padrão = fechamento (PETR4/BBAS3)',
    [41.83, 16.68],
    [
      plan.transactions.find((t) => t.symbol === 'PETR4')!.price,
      plan.transactions.find((t) => t.symbol === 'BBAS3')!.price,
    ],
  );
  check(
    'abertura: aviso de que fechamento não é custo real',
    true,
    plan.warnings.some((w) => w.includes('não é seu custo real')) &&
      cons.warnings.some((w) => w.includes('não é o seu custo real')),
  );
  check(
    'abertura: origem/evento/data/importKey',
    ['b3-consolidado', 'TRANSFER_IN', '2026-11-30', 'b3-abertura:BBAS3:2026-11-30'],
    (() => {
      const t = plan.transactions.find((x) => x.symbol === 'BBAS3')!;
      return [t.source, t.eventType, t.date, t.importKey];
    })(),
  );
  check('após abertura: ativos na carteira', 23, openPositions(state).length);
  check(
    'após abertura: quantidades = arquivo (BBAS3 199 c/ compra de dez)',
    cons.positions
      .map((p) => `${p.symbol}:${p.symbol === 'BBAS3' ? 199 : p.quantity}`)
      .sort(),
    openPositions(state).map((p) => `${p.symbol}:${p.quantity}`).sort(),
  );
  check('proventos novos do consolidado', 4, first.addedDividends);
  check('proventos duplicados ignorados', 14, first.duplicateDividends);
  check('dividendos total sem dupla contagem (R$)', 636.29, money(state.dividends));
  check('dividendos: quantidade de lançamentos', 22, state.dividends.length);

  // PM editável: override vence o fechamento, resto mantém o padrão.
  const editedPlan = buildOpeningPlan(cons.positions, [], '2026-11-30', { PETR4: 30 });
  check('PM editável: PETR4 editado / BBAS3 padrão', [30, 16.68], [
    editedPlan.transactions.find((t) => t.symbol === 'PETR4')!.price,
    editedPlan.transactions.find((t) => t.symbol === 'BBAS3')!.price,
  ]);

  // --- 6. Idempotência: importar tudo de novo não duplica ------------------
  const txBefore = state.transactions.length;
  const againCons = importInto(state, cons);
  check('reimportar consolidado: operações/proventos novos', [0, 0], [
    againCons.addedTransactions,
    againCons.addedDividends,
  ]);
  check(
    'reimportar consolidado: abertura já confere nas 23 linhas',
    23,
    againCons.openingPlan!.rows.filter((r) => r.status === 'ja-confere').length,
  );
  const againMov = importInto(state, mov);
  check('reimportar movimentação: operações/proventos novos', [0, 0], [
    againMov.addedTransactions,
    againMov.addedDividends,
  ]);
  check('idempotência: total de operações não mudou', txBefore, state.transactions.length);
  check('idempotência: dividendos seguem R$ 636,29', 636.29, money(state.dividends));
  check('idempotência: carteira segue com 23 ativos', 23, openPositions(state).length);

  // --- 7. Ordem inversa converge (consolidado primeiro, depois movimentação)
  const reverse: LocalState = { transactions: [], dividends: [] };
  const revCons = importInto(reverse, cons);
  check('ordem inversa: consolidado entra 3 operações + 23 aberturas', [26, 23], [
    revCons.addedTransactions,
    revCons.addedOpening,
  ]);
  const revMov = importInto(reverse, mov);
  check('ordem inversa: movimentação só traz BBAS3 20 de dez + 4 proventos', [1, 4], [
    revMov.addedTransactions,
    revMov.addedDividends,
  ]);
  check('ordem inversa: 23 ativos, BBAS3 199', [23, 199], [
    openPositions(reverse).length,
    qtyOf(reverse, 'BBAS3'),
  ]);
  check('ordem inversa: dividendos R$ 636,29', 636.29, money(reverse.dividends));
  const revAgain = importInto(reverse, cons);
  const revAgainMov = importInto(reverse, mov);
  check('ordem inversa: reimportar os dois não duplica', [0, 0, 0, 0], [
    revAgain.addedTransactions,
    revAgain.addedDividends,
    revAgainMov.addedTransactions,
    revAgainMov.addedDividends,
  ]);

  console.log(
    `\n${checks - failures}/${checks} verificações OK` +
      (failures ? ` — ${failures} FALHA(S)` : ' — E2E parte A verde'),
  );
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
