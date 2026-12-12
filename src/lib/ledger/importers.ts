/**
 * Parsers determinísticos dos extratos oficiais da Área do Investidor da
 * B3 (XLSX/CSV) + CSV genérico documentado. Nenhuma IA aqui: mesmo
 * arquivo → mesmo resultado, sempre.
 *
 * Formatos (colunas conferidas em fontes públicas em 11/12/2026; a B3 não
 * publica um layout versionado, então o parser casa por NOME de coluna,
 * tolera colunas extras/ordem diferente e isola as suposições aqui):
 *
 * 1. Movimentação — Entrada/Saída | Data | Movimentação | Produto |
 *    Instituição | Quantidade | Preço unitário | Valor da Operação.
 *    Compra/venda aparece como "Transferência - Liquidação" (Entrada =
 *    compra, Saída = venda) com data de LIQUIDAÇÃO. Proventos (Dividendo,
 *    Juros Sobre Capital Próprio, Rendimento), bonificação,
 *    desdobramento, grupamento, subscrição e transferências também vêm
 *    aqui. Produto no formato "PETR4 - NOME DA EMPRESA".
 * 2. Negociação — Data do Negócio | Tipo de Movimentação (Compra/Venda) |
 *    Mercado | Prazo/Vencimento | Instituição | Código de Negociação |
 *    Quantidade | Preço | Valor. Data do NEGÓCIO (preferida p/ IR).
 * 3. Posição — Produto | Instituição | Código de Negociação | … |
 *    Quantidade | Preço de Fechamento | Valor Atualizado (varia por
 *    classe; NÃO traz preço médio — custo médio oficial só se a fonte
 *    tiver coluna de preço/custo médio, aceita aqui).
 * 4. Proventos recebidos — suposição documentada: Produto | Data
 *    Pagamento | Tipo de Provento | Instituição | Quantidade | Preço
 *    unitário | Valor líquido. (A movimentação já traz os proventos;
 *    este parser existe para o relatório específico.)
 * 5. CSV genérico do Fluxy — data;ticker;tipo;quantidade;preco;taxas
 *    (tipo: compra/venda; separador ; ou ,; decimal com vírgula ou ponto;
 *    data dd/mm/aaaa ou aaaa-mm-dd; taxas opcional). É o mesmo formato da
 *    exportação de transações (ida e volta sem perda).
 *
 * Fora do escopo nesta rodada (vão para `ignored`, nunca somem em
 * silêncio): Tesouro/renda fixa/fundos (produto sem ticker), opções,
 * termo, futuros, empréstimo de ativos (aluguel), direitos de subscrição
 * como ativo (o exercício entra; o direito em si, não).
 */

import { assignImportKeys } from './dedup';
import {
  computePositions,
  OPENING_IMPORT_KEY_PREFIX,
  type LedgerTransactionLike,
} from './positions';
import {
  cell,
  extractTicker,
  isSubscriptionRight,
  normalizeText,
  parseDateBR,
  parseNumberBR,
  splitCsv,
  tableFromRows,
} from './parseUtils';
import {
  emptyImportResult,
  type ImportResult,
  type ImportedDividend,
  type ImportedTransaction,
  type OfficialPosition,
} from './types';

// ---------------------------------------------------------------------------
// Entrada pública
// ---------------------------------------------------------------------------

/** Parseia texto CSV (qualquer um dos formatos acima, detectado pelo cabeçalho). */
export function parseCsvText(text: string): ImportResult {
  return parseRows(splitCsv(text));
}

/** Parseia linhas já lidas de uma planilha (XLSX via read-excel-file). */
export function parseRows(rows: unknown[][]): ImportResult {
  const detectors: Array<{
    test: (h: string[]) => boolean;
    parse: (rows: unknown[][]) => ImportResult;
  }> = [
    {
      test: (h) => h.includes('entrada/saida') && h.includes('movimentacao') && h.includes('produto'),
      parse: parseB3Movimentacao,
    },
    {
      test: (h) => h.includes('data do negocio') && h.includes('codigo de negociacao'),
      parse: parseB3Negociacao,
    },
    {
      test: (h) =>
        (h.includes('tipo de provento') || h.includes('tipo de evento') || h.includes('provento')) &&
        (h.includes('data pagamento') || h.includes('data de pagamento') || h.includes('pagamento')),
      parse: parseB3Proventos,
    },
    {
      test: (h) =>
        (h.includes('codigo de negociacao') || h.includes('produto')) &&
        h.includes('quantidade') &&
        (h.includes('valor atualizado') || h.includes('preco de fechamento') || h.includes('quantidade disponivel')),
      parse: parseB3Posicao,
    },
    {
      test: (h) =>
        h.includes('quantidade (compra)') && h.includes('preco medio (compra)'),
      parse: parseB3NegociacoesResumo,
    },
    {
      test: (h) =>
        (h.includes('data') || h.includes('date')) &&
        (h.includes('ticker') || h.includes('ativo') || h.includes('simbolo') || h.includes('codigo')) &&
        (h.includes('tipo') || h.includes('operacao')) &&
        h.includes('quantidade'),
      parse: parseGenericCsv,
    },
  ];

  for (const detector of detectors) {
    const table = tableFromRows(rows, detector.test);
    if (table) return detector.parse(rows);
  }

  const result = emptyImportResult('desconhecido');
  result.errors.push({
    line: 1,
    message:
      'Formato não reconhecido. Envie o extrato da Área do Investidor da B3 (movimentação, negociação ou posição, em Excel/CSV) ou um CSV no modelo do Fluxy: data;ticker;tipo;quantidade;preco;taxas.',
  });
  return result;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isInflow(entradaSaida: unknown): boolean | null {
  const v = normalizeText(entradaSaida);
  if (v.startsWith('entrada') || v.startsWith('credito') || v === 'c') return true;
  if (v.startsWith('saida') || v.startsWith('debito') || v === 'd') return false;
  return null;
}

function dividendTypeFromLabel(label: string): ImportedDividend['type'] | null {
  if (label.includes('juros sobre capital') || label === 'jcp' || label.includes(' jcp')) return 'JCP';
  if (label.includes('dividendo')) return 'DIVIDEND';
  if (label.includes('rendimento')) return 'RENDIMENTO';
  return null;
}

const NO_TICKER_MESSAGE =
  'Produto sem ticker de bolsa (Tesouro, renda fixa ou fundo) — classe ainda não coberta pelo Fluxy.';

// ---------------------------------------------------------------------------
// 1. Movimentação
// ---------------------------------------------------------------------------

export function parseB3Movimentacao(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('b3-movimentacao');
  const table = tableFromRows(
    rows,
    (h) => h.includes('entrada/saida') && h.includes('movimentacao') && h.includes('produto'),
  );
  if (!table) return result;
  const { headers, data } = table;

  result.warnings.push(
    'A data da movimentação é a de liquidação. Se você também importar o extrato de negociação (data do negócio), as compras/vendas duplicam — importe só um dos dois para operações.',
  );

  for (const { line, cells } of data) {
    const movementRaw = String(cell(headers, cells, 'Movimentação') ?? '').trim();
    const movement = normalizeText(movementRaw);
    const product = cell(headers, cells, 'Produto');
    if (!movementRaw && !String(product ?? '').trim()) continue; // linha vazia
    const symbol = extractTicker(product);
    const date = parseDateBR(cell(headers, cells, 'Data'));
    const quantityRaw = parseNumberBR(cell(headers, cells, 'Quantidade'));
    const quantity = quantityRaw == null ? null : Math.abs(quantityRaw);
    const unitPrice = parseNumberBR(cell(headers, cells, 'Preço unitário', 'Preço Unitário'));
    const totalValue = parseNumberBR(cell(headers, cells, 'Valor da Operação', 'Valor'));
    const inflow = isInflow(cell(headers, cells, 'Entrada/Saída'));
    const institution = String(cell(headers, cells, 'Instituição') ?? '').trim() || undefined;

    if (!symbol) {
      result.ignored.push({ line, message: `${NO_TICKER_MESSAGE} (${String(product ?? '').trim()})` });
      continue;
    }
    if (!date) {
      result.errors.push({ line, message: `Data inválida na movimentação de ${symbol}.` });
      continue;
    }
    if (inflow == null) {
      result.errors.push({ line, message: `Entrada/Saída não reconhecida ("${String(cell(headers, cells, 'Entrada/Saída') ?? '')}") em ${symbol}.` });
      continue;
    }

    const pushTx = (
      type: 'BUY' | 'SELL',
      eventType: ImportedTransaction['eventType'],
      price: number,
      qty: number,
    ) => {
      result.transactions.push({
        symbol,
        type,
        quantity: qty,
        price,
        fees: 0, // a movimentação da B3 não informa taxas
        date,
        source: 'b3-movimentacao',
        eventType,
        importKey: '',
        institution,
        rawMovement: movementRaw,
      });
    };

    // Proventos em dinheiro.
    const divType = dividendTypeFromLabel(movement);
    const isAmortization = movement.includes('amortizacao');
    if (divType || isAmortization) {
      const amount = totalValue ?? (unitPrice != null && quantity != null ? unitPrice * quantity : null);
      if (amount == null || amount <= 0) {
        result.errors.push({ line, message: `Provento de ${symbol} sem valor.` });
        continue;
      }
      const qty = quantity ?? 0;
      result.dividends.push({
        symbol,
        amount: Math.abs(amount),
        amountPerShare: unitPrice ?? (qty > 0 ? Math.abs(amount) / qty : Math.abs(amount)),
        quantity: qty,
        date,
        type: divType ?? 'RENDIMENTO',
        status: 'PAID',
        source: 'b3-movimentacao',
        importKey: '',
        institution,
      });
      if (isAmortization) {
        result.warnings.push(
          `Amortização de ${symbol} em ${date} registrada como rendimento — confira: amortização reduz o custo de aquisição para fins fiscais.`,
        );
      }
      continue;
    }

    // Direitos de subscrição não são o ativo; o exercício entra abaixo.
    // (antes da validação de quantidade: direito não exercido e cessão
    // vêm com quantidade zero no extrato real da B3 — são ignorados com
    // aviso na prévia, não erro.)
    if (isSubscriptionRight(symbol) || movement.includes('direito') || movement.includes('cessao')) {
      result.ignored.push({
        line,
        message: movement.includes('nao exercido')
          ? `Direito de subscrição não exercido (${symbol}) ignorado — nada entrou na carteira.`
          : `Direito de subscrição (${symbol}, ${movementRaw}) não entra como ativo — o exercício da subscrição é que entra.`,
      });
      continue;
    }

    if (movement.includes('emprestimo') || movement.includes('aluguel')) {
      result.ignored.push({ line, message: `Empréstimo de ativos (${symbol}) fora do escopo nesta rodada.` });
      continue;
    }

    if (quantity == null || quantity <= 0) {
      result.errors.push({ line, message: `Quantidade inválida na movimentação de ${symbol} (${movementRaw}).` });
      continue;
    }

    if (movement.includes('bonificacao')) {
      // Preço unitário, quando informado, é o custo atribuído pela empresa.
      pushTx('BUY', 'BONUS', unitPrice ?? 0, quantity);
    } else if (movement.includes('desdobramento')) {
      // Pode vir como par saída(qtd antiga)+entrada(qtd nova) ou só o delta:
      // nos dois casos o efeito líquido fica certo.
      pushTx(inflow ? 'BUY' : 'SELL', 'SPLIT', 0, quantity);
    } else if (movement.includes('grupamento')) {
      pushTx(inflow ? 'BUY' : 'SELL', 'REVERSE_SPLIT', 0, quantity);
    } else if (movement.includes('subscricao')) {
      if (!inflow) {
        result.ignored.push({ line, message: `Saída de subscrição (${symbol}) ignorada.` });
        continue;
      }
      const price = unitPrice ?? (totalValue != null ? Math.abs(totalValue) / quantity : null);
      if (price == null) {
        result.errors.push({ line, message: `Subscrição de ${symbol} sem preço.` });
        continue;
      }
      pushTx('BUY', 'SUBSCRIPTION', price, quantity);
    } else if (
      movement.includes('liquidacao') ||
      movement === 'compra' ||
      movement === 'venda' ||
      movement.includes('compra/venda')
    ) {
      const price = unitPrice ?? (totalValue != null ? Math.abs(totalValue) / quantity : null);
      if (price == null) {
        result.errors.push({ line, message: `Operação de ${symbol} sem preço unitário nem valor.` });
        continue;
      }
      pushTx(inflow ? 'BUY' : 'SELL', 'TRADE', price, quantity);
    } else if (movement.includes('transferencia')) {
      const price = unitPrice ?? 0;
      pushTx(inflow ? 'BUY' : 'SELL', inflow ? 'TRANSFER_IN' : 'TRANSFER_OUT', price, quantity);
      if (price === 0) {
        result.warnings.push(
          `Transferência de ${symbol} em ${date} sem custo informado — preço médio pode ficar distorcido até você ajustar o custo de origem.`,
        );
      }
    } else if (
      movement.includes('vencimento') ||
      movement.includes('resgate') ||
      movement.includes('aplicacao') ||
      movement.includes('juros') ||
      movement.includes('taxa') ||
      movement.includes('custodia')
    ) {
      result.ignored.push({ line, message: `Movimentação fora do escopo: ${movementRaw} (${symbol}).` });
    } else {
      result.ignored.push({ line, message: `Movimentação não reconhecida: "${movementRaw}" (${symbol}).` });
    }
  }

  assignImportKeys(result.transactions);
  assignImportKeys(result.dividends);
  return result;
}

// ---------------------------------------------------------------------------
// 2. Negociação
// ---------------------------------------------------------------------------

export function parseB3Negociacao(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('b3-negociacao');
  const table = tableFromRows(
    rows,
    (h) => h.includes('data do negocio') && h.includes('codigo de negociacao'),
  );
  if (!table) return result;
  const { headers, data } = table;

  for (const { line, cells } of data) {
    const market = normalizeText(cell(headers, cells, 'Mercado'));
    const symbol = extractTicker(cell(headers, cells, 'Código de Negociação'));
    const date = parseDateBR(cell(headers, cells, 'Data do Negócio'));
    const kind = normalizeText(cell(headers, cells, 'Tipo de Movimentação', 'Tipo'));
    const quantityRaw = parseNumberBR(cell(headers, cells, 'Quantidade'));
    const quantity = quantityRaw == null ? null : Math.abs(quantityRaw);
    const price = parseNumberBR(cell(headers, cells, 'Preço', 'Preço unitário'));
    const institution = String(cell(headers, cells, 'Instituição') ?? '').trim() || undefined;

    if (market.includes('opco') || market.includes('termo') || market.includes('futuro')) {
      result.ignored.push({
        line,
        message: `Mercado fora do escopo nesta rodada (${String(cell(headers, cells, 'Mercado') ?? '')}, ${symbol ?? 'sem ticker'}).`,
      });
      continue;
    }
    if (!symbol) {
      result.ignored.push({ line, message: NO_TICKER_MESSAGE });
      continue;
    }
    if (!date || quantity == null || quantity <= 0 || price == null) {
      result.errors.push({ line, message: `Linha de negociação inválida para ${symbol} (data/quantidade/preço).` });
      continue;
    }
    const type = kind.includes('compra') ? 'BUY' : kind.includes('venda') ? 'SELL' : null;
    if (!type) {
      result.errors.push({ line, message: `Tipo de movimentação não reconhecido ("${kind}") em ${symbol}.` });
      continue;
    }
    result.transactions.push({
      symbol,
      type,
      quantity,
      price,
      fees: 0, // o extrato de negociação não traz taxas (nota de corretagem traz)
      date,
      source: 'b3-negociacao',
      eventType: 'TRADE',
      importKey: '',
      institution,
      rawMovement: kind.includes('compra') ? 'Compra' : 'Venda',
    });
  }

  assignImportKeys(result.transactions);
  return result;
}

// ---------------------------------------------------------------------------
// 3. Posição oficial
// ---------------------------------------------------------------------------

export function parseB3Posicao(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('b3-posicao');
  const table = tableFromRows(
    rows,
    (h) =>
      (h.includes('codigo de negociacao') || h.includes('produto')) &&
      h.includes('quantidade') &&
      (h.includes('valor atualizado') || h.includes('preco de fechamento') || h.includes('quantidade disponivel')),
  );
  if (!table) return result;
  const { headers, data } = table;

  const bySymbol = new Map<string, OfficialPosition & { costTotal: number }>();
  for (const { line, cells } of data) {
    const product = cell(headers, cells, 'Produto');
    const code = cell(headers, cells, 'Código de Negociação');
    // Linha vazia (rodapé/separador das abas da B3): pula em silêncio,
    // sem inflar o aviso de ignoradas.
    if (!String(product ?? '').trim() && !String(code ?? '').trim()) continue;
    const symbol = extractTicker(code) ?? extractTicker(product);
    const quantity = parseNumberBR(cell(headers, cells, 'Quantidade'));
    if (!symbol) {
      result.ignored.push({
        line,
        message: `${NO_TICKER_MESSAGE} (${String(product ?? '').trim()})`,
      });
      continue;
    }
    // Direito de subscrição não é posição/ativo: a coluna Tipo manda
    // quando existe ("Direito"); o padrão do ticker é a rede de
    // segurança (RAIZ1/14/16). Fica fora com aviso na prévia.
    const tipo = normalizeText(cell(headers, cells, 'Tipo'));
    if (tipo.includes('direito') || isSubscriptionRight(symbol)) {
      result.ignored.push({
        line,
        message: `Direito de subscrição (${symbol}${quantity != null ? `, ${quantity}` : ''}) fora da posição — direito não é ativo; o exercício da subscrição é que entra na carteira.`,
      });
      continue;
    }
    if (quantity == null) {
      result.errors.push({ line, message: `Posição de ${symbol} sem quantidade.` });
      continue;
    }
    if (quantity === 0) continue;
    const closingColumn = parseNumberBR(
      cell(headers, cells, 'Preço de Fechamento', 'Preço Fechamento', 'Preço Atual'),
    );
    const updatedValue = parseNumberBR(cell(headers, cells, 'Valor Atualizado'));
    // Valor Atualizado ÷ quantidade é o fechamento com mais precisão que
    // a coluna arredondada — e corrige linhas em que a coluna vem em
    // outra escala (RAIZ55: coluna 16,94 × valor 3,22 p/ 19 = 0,169).
    const closingPrice =
      updatedValue != null && quantity > 0 ? updatedValue / quantity : closingColumn;
    const averagePrice = parseNumberBR(
      cell(headers, cells, 'Preço Médio', 'Custo Médio', 'Preço médio de aquisição'),
    );
    const institution = String(cell(headers, cells, 'Instituição') ?? '').trim() || undefined;
    const name =
      typeof product === 'string' && product.includes(' - ')
        ? product.split(' - ').slice(1).join(' - ').trim()
        : undefined;

    const existing = bySymbol.get(symbol);
    if (existing) {
      // Mesma posição em mais de uma instituição: soma (carteira consolidada).
      existing.quantity += quantity;
      if (averagePrice != null) existing.costTotal += averagePrice * quantity;
      if (closingPrice != null) existing.closingPrice = closingPrice;
    } else {
      bySymbol.set(symbol, {
        symbol,
        quantity,
        closingPrice: closingPrice ?? undefined,
        name,
        institution,
        costTotal: averagePrice != null ? averagePrice * quantity : 0,
      });
    }
  }

  result.positions = [...bySymbol.values()].map(({ costTotal, ...pos }) => ({
    ...pos,
    averagePrice: costTotal > 0 && pos.quantity > 0 ? costTotal / pos.quantity : undefined,
  }));
  result.warnings.push(
    'A posição oficial da B3 não traz preço médio: na abertura da carteira o preço de fechamento é só o ponto de partida editável — não é o seu custo real.',
  );
  return result;
}

// ---------------------------------------------------------------------------
// 4. Proventos recebidos (relatório específico)
// ---------------------------------------------------------------------------

export function parseB3Proventos(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('b3-proventos');
  const table = tableFromRows(
    rows,
    (h) =>
      (h.includes('tipo de provento') || h.includes('tipo de evento') || h.includes('provento')) &&
      (h.includes('data pagamento') || h.includes('data de pagamento') || h.includes('pagamento')),
  );
  if (!table) return result;
  const { headers, data } = table;

  for (const { line, cells } of data) {
    const product = cell(headers, cells, 'Produto');
    // Linha vazia ou de total do relatório (sem produto): pula em silêncio.
    if (!String(product ?? '').trim() && !String(cell(headers, cells, 'Código de Negociação') ?? '').trim()) continue;
    const symbol = extractTicker(product) ?? extractTicker(cell(headers, cells, 'Código de Negociação'));
    const date = parseDateBR(cell(headers, cells, 'Data Pagamento', 'Data de Pagamento', 'Pagamento'));
    const label = normalizeText(cell(headers, cells, 'Tipo de Provento', 'Tipo de Evento', 'Provento'));
    const type = dividendTypeFromLabel(label);
    const quantity = parseNumberBR(cell(headers, cells, 'Quantidade')) ?? 0;
    const unitPrice = parseNumberBR(cell(headers, cells, 'Preço unitário', 'Valor unitário'));
    const amount = parseNumberBR(
      cell(headers, cells, 'Valor líquido', 'Valor Líquido', 'Valor', 'Valor da Operação'),
    );
    const institution = String(cell(headers, cells, 'Instituição') ?? '').trim() || undefined;

    if (!symbol) {
      result.ignored.push({ line, message: `${NO_TICKER_MESSAGE} (${String(product ?? '').trim()})` });
      continue;
    }
    if (!date || !type || amount == null) {
      result.errors.push({ line, message: `Provento inválido para ${symbol} (data/tipo/valor).` });
      continue;
    }
    result.dividends.push({
      symbol,
      amount: Math.abs(amount),
      amountPerShare: unitPrice ?? (quantity > 0 ? Math.abs(amount) / quantity : Math.abs(amount)),
      quantity,
      date,
      type,
      status: 'PAID',
      source: 'b3-proventos',
      importKey: '',
      institution,
    });
  }

  assignImportKeys(result.dividends);
  return result;
}

// ---------------------------------------------------------------------------
// 5. CSV genérico (modelo Fluxy)
// ---------------------------------------------------------------------------

/**
 * Modelo: data;ticker;tipo;quantidade;preco;taxas
 * - tipo: compra | venda (aceita buy/sell, c/v)
 * - data: dd/mm/aaaa ou aaaa-mm-dd; números com vírgula ou ponto decimal
 * - taxas: opcional (corretagem + emolumentos da operação)
 * Colunas extras (evento, origem da exportação) são ignoradas na leitura,
 * exceto `evento`, que é respeitado para a ida e volta da exportação.
 */
export function parseGenericCsv(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('csv-generico');
  const table = tableFromRows(
    rows,
    (h) =>
      (h.includes('data') || h.includes('date')) &&
      (h.includes('ticker') || h.includes('ativo') || h.includes('simbolo') || h.includes('codigo')) &&
      (h.includes('tipo') || h.includes('operacao')) &&
      h.includes('quantidade'),
  );
  if (!table) return result;
  const { headers, data } = table;

  const EVENT_TYPES = ['TRADE', 'BONUS', 'SPLIT', 'REVERSE_SPLIT', 'SUBSCRIPTION', 'TRANSFER_IN', 'TRANSFER_OUT'];

  for (const { line, cells } of data) {
    const symbol = extractTicker(cell(headers, cells, 'ticker', 'ativo', 'simbolo', 'codigo'));
    const date = parseDateBR(cell(headers, cells, 'data', 'date'));
    const kind = normalizeText(cell(headers, cells, 'tipo', 'operacao'));
    const quantityRaw = parseNumberBR(cell(headers, cells, 'quantidade', 'qtd'));
    const quantity = quantityRaw == null ? null : Math.abs(quantityRaw);
    const price = parseNumberBR(cell(headers, cells, 'preco', 'preço', 'preco unitario', 'valor unitario'));
    const fees = parseNumberBR(cell(headers, cells, 'taxas', 'taxa', 'custos', 'corretagem')) ?? 0;
    const eventRaw = String(cell(headers, cells, 'evento') ?? '').trim().toUpperCase();

    if (!symbol) {
      result.errors.push({ line, message: 'Ticker inválido ou ausente.' });
      continue;
    }
    if (!date || quantity == null || quantity <= 0 || price == null || price < 0) {
      result.errors.push({ line, message: `Linha inválida para ${symbol} (data/quantidade/preço).` });
      continue;
    }
    const type =
      kind === 'compra' || kind === 'buy' || kind === 'c'
        ? 'BUY'
        : kind === 'venda' || kind === 'sell' || kind === 'v'
          ? 'SELL'
          : null;
    if (!type) {
      result.errors.push({ line, message: `Tipo não reconhecido ("${kind}") em ${symbol} — use compra ou venda.` });
      continue;
    }
    result.transactions.push({
      symbol,
      type,
      quantity,
      price,
      fees: Math.abs(fees),
      date,
      source: 'csv-generico',
      eventType: (EVENT_TYPES.includes(eventRaw) ? eventRaw : 'TRADE') as ImportedTransaction['eventType'],
      importKey: '',
    });
  }

  assignImportKeys(result.transactions);
  return result;
}

/**
 * Texto colado pelo usuário (zero custo, sem IA): aceita uma tabela
 * copiada da B3/planilha nos formatos já conhecidos e, como fallback,
 * posições simples uma por linha — "PETR4 100 38,50" (ticker,
 * quantidade e preço médio; separadores espaço, tab, ; ou |).
 * Posição simples vira saldo inicial manual (TRANSFER_IN), não compra:
 * não finge histórico nem entra como operação de venda/compra no IR.
 */
export function parsePastedText(text: string, openingDate: string): ImportResult {
  const parsed = parseCsvText(text);
  if (parsed.kind !== 'desconhecido') return parsed;

  const result = emptyImportResult('csv-generico');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) {
    result.errors.push({ line: 1, message: 'Informe a data do saldo inicial.' });
    return result;
  }

  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return;
    const normalized = normalizeText(line);
    if (
      normalized.includes('ticker') &&
      (normalized.includes('quantidade') || normalized.includes('qtd'))
    ) {
      return; // cabeçalho de planilha
    }
    const match = line.match(
      /^((?:[A-Za-z]{4}|[A-Za-z]\d[A-Za-z]{2})\d{1,2})\s*(?:[;|\t ]\s*)+([\d.]+(?:,\d+)?)\s*(?:[;|\t ]\s*)+(?:R\$\s*)?([\d.]+(?:,\d+)?)$/i,
    );
    if (!match) {
      result.errors.push({
        line: index + 1,
        message: 'Não reconheci esta linha. Use: TICKER quantidade preço médio (ex.: PETR4 100 38,50).',
      });
      return;
    }
    const symbol = extractTicker(match[1]);
    const quantity = parseNumberBR(match[2]);
    const price = parseNumberBR(match[3]);
    if (!symbol || quantity == null || quantity <= 0 || price == null || price < 0) {
      result.errors.push({ line: index + 1, message: 'Quantidade ou preço médio inválido.' });
      return;
    }
    result.transactions.push({
      symbol,
      type: 'BUY',
      quantity,
      price,
      fees: 0,
      date: openingDate,
      source: 'manual',
      eventType: 'TRANSFER_IN',
      importKey: '',
      rawMovement: 'Saldo inicial manual (texto colado)',
    });
  });

  if (result.transactions.length > 0) {
    result.warnings.push(
      'Saldo inicial manual: serve para começar a acompanhar a carteira, mas não substitui o histórico oficial da B3 para custo médio e imposto de renda.',
    );
    assignImportKeys(result.transactions);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 6. Negociações resumidas (aba "Negociações" do relatório consolidado)
// ---------------------------------------------------------------------------

/**
 * Resumo mensal por ativo: quantidade comprada/vendida e preço médio do
 * período (sem cada operação). Vira uma compra e/ou venda agregada na data
 * inicial do período — preço médio parcial, útil para montar custo, mas
 * não substitui o extrato de negociação/movimentação para IR.
 */
export function parseB3NegociacoesResumo(rows: unknown[][]): ImportResult {
  const result = emptyImportResult('b3-negociacao');
  const table = tableFromRows(
    rows,
    (h) => h.includes('quantidade (compra)') && h.includes('preco medio (compra)'),
  );
  if (!table) return result;
  const { headers, data } = table;

  for (const { line, cells } of data) {
    if (!String(cell(headers, cells, 'Código de Negociação') ?? '').trim()) continue; // linha vazia
    const symbol = extractTicker(cell(headers, cells, 'Código de Negociação'));
    const date = parseDateBR(cell(headers, cells, 'Período (Inicial)', 'Periodo (Inicial)'));
    const institution = String(cell(headers, cells, 'Instituição') ?? '').trim() || undefined;
    if (!symbol) {
      result.ignored.push({ line, message: NO_TICKER_MESSAGE });
      continue;
    }
    if (isSubscriptionRight(symbol)) {
      result.ignored.push({
        line,
        message: `Direito de subscrição (${symbol}) fora das negociações — direito não é ativo.`,
      });
      continue;
    }
    if (!date) {
      result.errors.push({ line, message: `Negociação resumida de ${symbol} sem data inicial.` });
      continue;
    }
    const sides: Array<['BUY' | 'SELL', string, string]> = [
      ['BUY', 'Quantidade (Compra)', 'Preço Médio (Compra)'],
      ['SELL', 'Quantidade (Venda)', 'Preço Médio (Venda)'],
    ];
    for (const [type, qtyCol, priceCol] of sides) {
      const quantity = parseNumberBR(cell(headers, cells, qtyCol));
      const price = parseNumberBR(cell(headers, cells, priceCol));
      if (quantity == null || quantity <= 0) continue;
      if (price == null || price <= 0) {
        result.errors.push({ line, message: `Negociação resumida de ${symbol} sem preço médio.` });
        continue;
      }
      result.transactions.push({
        symbol,
        type,
        quantity: Math.abs(quantity),
        price,
        fees: 0,
        date,
        source: 'b3-negociacao',
        eventType: 'TRADE',
        importKey: '',
        institution,
        rawMovement: 'Negociações do mês (resumo B3)',
      });
    }
  }
  if (result.transactions.length > 0) {
    result.warnings.push(
      'Negociações do relatório consolidado são um resumo do mês (quantidade e preço médio por ativo), não cada operação. Para o histórico completo e o IR, importe também a Movimentação — mas não os dois para as mesmas operações, senão duplica.',
    );
  }
  assignImportKeys(result.transactions);
  return result;
}

// ---------------------------------------------------------------------------
// 7. Relatório consolidado mensal (várias abas num arquivo só)
// ---------------------------------------------------------------------------

/**
 * Relatório consolidado da B3: abas Posição-Ações, Posição-Fundos,
 * Posição-Empréstimos, Proventos Recebidos e Negociações. Cada aba é
 * parseada pelo formato dela e os resultados são combinados: posição
 * monta a abertura da carteira (buildOpeningPlan) e a conferência,
 * proventos entram como proventos e
 * negociações resumidas como operações agregadas.
 */
export function parseWorkbook(sheets: Array<{ name: string; rows: unknown[][] }>): ImportResult {
  if (sheets.length === 1) return parseRows(sheets[0]!.rows);
  const result = emptyImportResult('b3-consolidado');
  const positionBySymbol = new Map<string, OfficialPosition>();

  for (const sheet of sheets) {
    const name = normalizeText(sheet.name);
    if (name.includes('emprestimo')) {
      result.warnings.push(
        'Aba de empréstimos não importada: ativo emprestado continua seu e já consta na posição; o aluguel recebido entra pelo extrato de movimentação.',
      );
      continue;
    }
    const parsed = parseRows(sheet.rows);
    if (parsed.kind === 'desconhecido') {
      result.warnings.push(`Aba "${sheet.name}" não reconhecida e ignorada.`);
      continue;
    }
    result.transactions.push(...parsed.transactions);
    result.dividends.push(...parsed.dividends);
    result.ignored.push(...parsed.ignored);
    result.errors.push(...parsed.errors);
    result.warnings.push(...parsed.warnings);
    for (const pos of parsed.positions) {
      const existing = positionBySymbol.get(pos.symbol);
      if (existing) existing.quantity += pos.quantity;
      else positionBySymbol.set(pos.symbol, { ...pos });
    }
  }
  result.positions = [...positionBySymbol.values()];
  assignImportKeys(result.transactions);
  assignImportKeys(result.dividends);
  return result;
}

// ---------------------------------------------------------------------------
// 8. Abertura de carteira a partir da posição oficial (consolidado)
// ---------------------------------------------------------------------------

/**
 * A posição do consolidado vira carteira de verdade: cada ativo ganha um
 * lançamento de ABERTURA (TRANSFER_IN, origem 'b3-consolidado') com a
 * DIFERENÇA entre a posição do arquivo e o que já está registrado até a
 * data de referência do consolidado. Assim:
 * - compra já importada não soma de novo (BBAS3: arquivo 179, já
 *   registrado 50 → abertura de 129; total 179);
 * - compra POSTERIOR à data de referência continua por cima (não entra
 *   na conta da diferença);
 * - reimportar o mesmo consolidado não duplica: a abertura anterior já
 *   conta como registrada (diferença zera) e a importKey determinística
 *   `b3-abertura:<ticker>:<data>` barra uma segunda abertura na mesma
 *   data de referência mesmo se a prévia estiver desatualizada.
 *   Correção do mesmo mês é pela conferência guiada, não reabertura.
 * - diferença ≤ 0 não lança nada e vira aviso de divergência.
 *
 * Preço da abertura: preço médio informado/editado pelo usuário; o
 * padrão é o preço médio do arquivo quando a fonte traz, senão o preço
 * de fechamento — que NÃO é custo real (a tela avisa e deixa editar).
 * Sem preço válido (> 0) não lança: as regras do Firestore exigem preço
 * positivo e custo zero distorceria preço médio/IR em silêncio.
 */
export type OpeningRowStatus = 'abertura' | 'ja-confere' | 'divergencia' | 'sem-preco';

export interface OpeningPlanRow {
  symbol: string;
  /** Quantidade na posição do arquivo. */
  fileQuantity: number;
  /** Quantidade já derivada das operações até a data de referência. */
  registeredQuantity: number;
  /** Diferença a lançar (arquivo − já registrado); ≤ 0 = nada a lançar. */
  openingQuantity: number;
  closingPrice?: number;
  /** Preço médio que a abertura usaria (editado > arquivo > fechamento). */
  averagePrice: number | null;
  /**
   * true só quando o preço médio veio do usuário/arquivo (custo real);
   * false quando caiu no fechamento — abertura sem custo real, que
   * torna XIRR/YoC/DY/IR "base incompleta" até informar o PM real.
   */
  costBasisKnown: boolean;
  status: OpeningRowStatus;
  /** Já existe abertura anterior deste ativo no histórico. */
  hasPreviousOpening: boolean;
  message: string;
}

export interface OpeningPlan {
  referenceDate: string;
  rows: OpeningPlanRow[];
  transactions: ImportedTransaction[];
  warnings: string[];
}

export interface ExistingOpeningRef extends LedgerTransactionLike {
  source?: string;
  importKey?: string;
}

export function buildOpeningPlan(
  positions: OfficialPosition[],
  existingTransactions: ExistingOpeningRef[],
  referenceDate: string,
  averagePriceOverrides: Record<string, number | null | undefined> = {},
): OpeningPlan {
  const warnings: string[] = [];
  const rows: OpeningPlanRow[] = [];
  const transactions: ImportedTransaction[] = [];

  if (!/^\d{4}-\d{2}-\d{2}$/.test(referenceDate)) {
    return {
      referenceDate,
      rows,
      transactions,
      warnings: ['Informe a data da posição do consolidado para montar a abertura da carteira.'],
    };
  }

  const registered = new Map(
    computePositions(
      existingTransactions.filter((t) => t.date.slice(0, 10) <= referenceDate),
    ).map((p) => [p.symbol, p.quantity]),
  );
  const previousOpenings = new Set(
    existingTransactions
      .filter(
        (t) =>
          t.importKey?.startsWith(OPENING_IMPORT_KEY_PREFIX) ||
          (t.source === 'b3-consolidado' && t.eventType === 'TRANSFER_IN'),
      )
      .map((t) => t.symbol.toUpperCase()),
  );

  const EPS = 1e-6;
  for (const pos of [...positions].sort((a, b) => a.symbol.localeCompare(b.symbol))) {
    const symbol = pos.symbol.toUpperCase();
    const registeredQuantity = registered.get(symbol) ?? 0;
    const openingQuantity = pos.quantity - registeredQuantity;
    const override = averagePriceOverrides[symbol];
    const hasRealAveragePrice =
      (override != null && override > 0) ||
      (pos.averagePrice != null && pos.averagePrice > 0);
    const averagePrice =
      override != null && override > 0
        ? override
        : (pos.averagePrice ?? pos.closingPrice ?? null);
    // Só é custo real se veio do usuário/arquivo; fechamento é referência.
    const costBasisKnown = hasRealAveragePrice;
    const hasPreviousOpening = previousOpenings.has(symbol);

    let status: OpeningRowStatus;
    let message: string;
    if (openingQuantity < -EPS) {
      status = 'divergencia';
      message = `Seu histórico até ${referenceDate} tem ${registeredQuantity}, mais que os ${pos.quantity} do arquivo — nenhuma abertura lançada. Confira venda/transferência faltando na conferência.`;
    } else if (openingQuantity <= EPS) {
      status = 'ja-confere';
      message = hasPreviousOpening
        ? 'Abertura já lançada de importação anterior — reimportar não duplica.'
        : 'Quantidade já registrada confere com o arquivo — nada a lançar.';
    } else if (averagePrice == null || averagePrice <= 0) {
      status = 'sem-preco';
      message = 'Sem preço de fechamento no arquivo: informe o preço médio para lançar a abertura.';
    } else {
      status = 'abertura';
      message =
        (registeredQuantity > EPS
          ? `Abertura só da diferença (${pos.quantity} − ${registeredQuantity} já registrado) — o que você já lançou não soma de novo.`
          : 'Abertura da posição completa do arquivo.') +
        (costBasisKnown
          ? ''
          : ' Preço de fechamento, sem custo real: rentabilidade/YoC/DY/IR ficam como base incompleta até você informar o preço médio.');
      transactions.push({
        symbol,
        type: 'BUY',
        quantity: openingQuantity,
        price: averagePrice,
        fees: 0,
        date: referenceDate,
        source: 'b3-consolidado',
        eventType: 'TRANSFER_IN',
        importKey: `${OPENING_IMPORT_KEY_PREFIX}${symbol}:${referenceDate}`,
        costBasisKnown,
        institution: pos.institution,
        rawMovement: 'Abertura de carteira (posição consolidada B3)',
      });
    }

    rows.push({
      symbol,
      fileQuantity: pos.quantity,
      registeredQuantity,
      openingQuantity,
      closingPrice: pos.closingPrice,
      averagePrice,
      costBasisKnown,
      status,
      hasPreviousOpening,
      message,
    });
  }

  if (transactions.some((t) => t.costBasisKnown === false)) {
    warnings.push(
      'O preço de fechamento não é seu custo real — ajuste o preço médio de cada ativo se souber o da corretora. Sem ajuste, a abertura fica marcada sem custo real e rentabilidade/YoC/DY/IR aparecem como base incompleta, sem número enganoso.',
    );
  }
  return { referenceDate, rows, transactions, warnings };
}

/**
 * Data de referência provável do consolidado: o arquivo não traz a data
 * da posição, então usa o fim do mês do evento mais recente dele
 * (proventos/negociações de novembro → 30/11). A tela deixa corrigir —
 * a data decide quais operações já contam na reconciliação.
 */
export function inferOpeningReferenceDate(result: ImportResult): string | null {
  const dates = [
    ...result.transactions.map((t) => t.date),
    ...result.dividends.map((d) => d.date),
  ]
    .map((d) => d.slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const last = dates[dates.length - 1];
  if (!last) return null;
  const [y, m] = last.split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}
