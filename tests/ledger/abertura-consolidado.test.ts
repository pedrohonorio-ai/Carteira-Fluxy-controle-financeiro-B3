/**
 * Correção frente 1/3 (12/12/2026): importação B3 + abertura de carteira
 * pelo consolidado. Dados SINTÉTICOS espelhando o layout/valores do
 * relatório consolidado de novembro/2026 auditado (26 linhas com ticker:
 * 23 ativos + 3 direitos RAIZ; patrimônio a fechamento R$ 50.124,68).
 */
import { describe, expect, it } from 'vitest';
import {
  buildOpeningPlan,
  extractTicker,
  filterNewTransactions,
  inferOpeningReferenceDate,
  isSubscriptionRight,
  parseNumberBR,
  parsePastedText,
  parseRows,
  parseWorkbook,
} from '../../src/lib/ledger';
import { computePositions } from '../../src/lib/ledger/positions';

const POS_HEADER = [
  'Produto', 'Instituição', 'Conta', 'Código de Negociação', 'CNPJ da Empresa',
  'Código ISIN / Distribuição', 'Tipo', 'Escriturador', 'Quantidade',
  'Quantidade Disponível', 'Quantidade Indisponível', 'Motivo',
  'Preço de Fechamento', 'Valor Atualizado',
];

function posRow(
  symbol: string, tipo: string, quantity: number, closing: number, valor?: number,
) {
  return [
    `${symbol} - EMPRESA S.A.`, 'CORRETORA X', '1', symbol, '00000000000100',
    'BRXXXXACNOR0 - 100', tipo, 'ESCRITURADOR', quantity, quantity, '-', '-',
    closing, valor ?? Math.round(quantity * closing * 100) / 100,
  ];
}

const ACOES = [
  posRow('ALOS3', 'ON', 128, 29.63),
  posRow('B3SA3', 'ON', 30, 17.25),
  posRow('BBAS3', 'ON', 179, 16.68),
  posRow('BBSE3', 'ON', 3, 38.16),
  posRow('CPLE3', 'ON', 13, 16.52),
  posRow('CXSE3', 'ON', 15, 20.58),
  posRow('GGBR4', 'PN', 26, 26.29),
  posRow('ITUB4', 'PN', 20, 43.82),
  posRow('KLBN11', 'UNIT', 101, 16.76),
  posRow('KLBN3', 'ON', 6, 3.48),
  posRow('PETR4', 'PN', 300, 41.83),
  posRow('RAIZ1', 'Direito', 29, 0.05, 0.02),
  posRow('RAIZ14', 'Direito', 29, 0.02, 0.01),
  // Coluna de fechamento em outra escala no arquivo real: o Valor
  // Atualizado (3,22 p/ 19) é quem manda.
  posRow('RAIZ55', 'PNA', 19, 16.94, 3.22),
  posRow('TAEE11', 'UNIT', 7, 41.53),
];

const FUNDOS = [
  posRow('DCRA11', 'Fundo', 1330, 5.95),
  posRow('FTCA11', 'Fundo', 408, 6.16),
  posRow('GARE11', 'Cotas', 226, 8.23),
  posRow('HGLG11', 'Cotas', 26, 147.1),
  posRow('MXRF11', 'Cotas', 300, 8.96),
  posRow('RAIZ16', 'Direito', 123, 0.03, 0.04),
  posRow('RURA11', 'Fundo', 322, 7.75),
  posRow('SNEL11', 'Cotas', 323, 7.33),
  posRow('VGIR11', 'Cotas', 145, 8.71),
  posRow('VINO11', 'Cotas', 259, 4.13),
  posRow('XPSF11', 'Cotas', 13, 6.1),
];

const EMPTY_ROW = Array(POS_HEADER.length).fill('');

function consolidadoSintetico() {
  return parseWorkbook([
    { name: 'Posição - Ações', rows: [POS_HEADER, ...ACOES, EMPTY_ROW] },
    { name: 'Posição - Fundos', rows: [POS_HEADER, ...FUNDOS, EMPTY_ROW] },
    {
      name: 'Proventos Recebidos',
      rows: [
        ['Produto', 'Pagamento', 'Tipo de Evento', 'Instituição', 'Quantidade', 'Preço unitário', 'Valor líquido'],
        // Quantidade ≥ 1000 vem como TEXTO com ponto de milhar.
        ['DCRA11 - FUNDO X', '16/11/2026', 'Rendimento', 'CORRETORA X', '1.330', 0.09, 119.7],
        ['MXRF11 - FUNDO Y', '16/11/2026', 'Rendimento', 'CORRETORA X', '300', 0.1, 28.5],
        ['', '', '', '', '', '', ''],
        ['', '', '', '', '', 'Total', 148.2],
      ],
    },
    {
      name: 'Negociações',
      rows: [
        ['Código de Negociação', 'Período (Inicial)', 'Período (Final)', 'Instituição', 'Quantidade (Compra)', 'Quantidade (Venda)', 'Quantidade (Líquida)', 'Preço Médio (Compra)', 'Preço Médio (Venda)'],
        ['ALOS3F', '05/11/2026', '-', 'CORRETORA X', 16, 0, 16, 24.99, 0],
        ['BBAS3F', '24/11/2026', '-', 'CORRETORA X', 30, 0, 30, 14.58, 0],
        ['FTCA11', '09/11/2026', '-', 'CORRETORA X', 8, 0, 8, 6.18, 0],
      ],
    },
  ]);
}

describe('ticker com dígito na raiz (B3SA3)', () => {
  it('aceita B3SA3 e fracionário, rejeita lixo', () => {
    expect(extractTicker('B3SA3 - B3 S.A. - BRASIL, BOLSA, BALCÃO')).toBe('B3SA3');
    expect(extractTicker('B3SA3F')).toBe('B3SA3');
    expect(extractTicker('PETR4')).toBe('PETR4');
    expect(extractTicker('KLBN11')).toBe('KLBN11');
    expect(extractTicker('RAIZ55')).toBe('RAIZ55');
    expect(extractTicker('A1234')).toBeNull();
    expect(extractTicker('AB123')).toBeNull();
    expect(extractTicker('PETR')).toBeNull();
    expect(extractTicker('Tesouro Selic 2029')).toBeNull();
  });

  it('direitos RAIZ1/14/16 pelo padrão, ativo de verdade não', () => {
    expect(isSubscriptionRight('RAIZ1')).toBe(true);
    expect(isSubscriptionRight('RAIZ14')).toBe(true);
    expect(isSubscriptionRight('RAIZ16')).toBe(true);
    expect(isSubscriptionRight('KNRI12')).toBe(true);
    expect(isSubscriptionRight('RAIZ55')).toBe(false);
    expect(isSubscriptionRight('B3SA3')).toBe(false);
    expect(isSubscriptionRight('PETR4')).toBe(false);
    expect(isSubscriptionRight('MXRF11')).toBe(false);
  });

  it('texto colado também aceita B3SA3', () => {
    const result = parsePastedText('B3SA3 30 15,00', '2026-11-30');
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ symbol: 'B3SA3', quantity: 30, price: 15 });
  });
});

describe('parseNumberBR — milhar em texto × preço unitário', () => {
  it('heurística documentada', () => {
    expect(parseNumberBR('1.330')).toBe(1330); // quantidade DCRA11
    expect(parseNumberBR('1.234.567')).toBe(1234567);
    expect(parseNumberBR('12.345')).toBe(12345);
    expect(parseNumberBR('1.330,50')).toBe(1330.5);
    expect(parseNumberBR('6,18')).toBe(6.18);
    expect(parseNumberBR('0.067')).toBe(0.067); // preço unitário, 3 casas
    expect(parseNumberBR('0.330')).toBe(0.33);
    expect(parseNumberBR('38.50')).toBe(38.5);
    expect(parseNumberBR('1234.567')).toBe(1234.567);
    expect(parseNumberBR('-1.330')).toBe(-1330);
    expect(parseNumberBR('-')).toBeNull();
  });
});

describe('consolidado sintético (espelho de nov/2026)', () => {
  const result = consolidadoSintetico();

  it('23 ativos: B3SA3 dentro, 3 direitos fora com aviso, vazias sem contar', () => {
    expect(result.errors).toHaveLength(0);
    expect(result.positions).toHaveLength(23);
    const symbols = result.positions.map((p) => p.symbol);
    expect(symbols).toContain('B3SA3');
    expect(symbols).not.toContain('RAIZ1');
    expect(symbols).not.toContain('RAIZ14');
    expect(symbols).not.toContain('RAIZ16');
    expect(result.positions.find((p) => p.symbol === 'B3SA3')!.quantity).toBe(30);
    // Só os 3 direitos são ignorados — linha vazia/total não infla o aviso.
    expect(result.ignored).toHaveLength(3);
    expect(result.ignored.every((i) => i.message.includes('Direito de subscrição'))).toBe(true);
  });

  it('patrimônio a fechamento bate com o Valor Atualizado (R$ 50.124,68)', () => {
    const total = result.positions.reduce(
      (acc, p) => acc + p.quantity * (p.closingPrice ?? 0),
      0,
    );
    expect(total).toBeCloseTo(50124.68, 2);
    // RAIZ55: fechamento derivado do valor, não a coluna em outra escala.
    expect(result.positions.find((p) => p.symbol === 'RAIZ55')!.closingPrice).toBeCloseTo(
      3.22 / 19,
      6,
    );
  });

  it('provento DCRA11 com quantidade texto "1.330" = 1330', () => {
    const dcra = result.dividends.find((d) => d.symbol === 'DCRA11')!;
    expect(dcra.quantity).toBe(1330);
    expect(dcra.amount).toBe(119.7);
  });

  it('data de referência inferida = fim do mês do arquivo', () => {
    expect(inferOpeningReferenceDate(result)).toBe('2026-11-30');
  });

  it('direito fora mesmo sem coluna Tipo (padrão do ticker)', () => {
    const header = ['Produto', 'Código de Negociação', 'Quantidade', 'Preço de Fechamento', 'Valor Atualizado'];
    const parsed = parseRows([
      header,
      ['RAIZ16 - RAIZEN S.A.', 'RAIZ16', 123, 0.03, 0.04],
      ['B3SA3 - B3 S.A.', 'B3SA3', 30, 17.25, 517.5],
    ]);
    expect(parsed.positions.map((p) => p.symbol)).toEqual(['B3SA3']);
    expect(parsed.ignored).toHaveLength(1);
  });
});

describe('abertura de carteira reconciliada', () => {
  const result = consolidadoSintetico();
  const ref = '2026-11-30';

  it('sem histórico, desconta as negociações do próprio arquivo', () => {
    const plan = buildOpeningPlan(result.positions, result.transactions, ref);
    const row = (s: string) => plan.rows.find((r) => r.symbol === s)!;
    expect(row('BBAS3')).toMatchObject({ fileQuantity: 179, registeredQuantity: 30, openingQuantity: 149 });
    expect(row('ALOS3')).toMatchObject({ fileQuantity: 128, registeredQuantity: 16, openingQuantity: 112 });
    expect(row('FTCA11')).toMatchObject({ fileQuantity: 408, registeredQuantity: 8, openingQuantity: 400 });
    expect(row('B3SA3')).toMatchObject({ fileQuantity: 30, registeredQuantity: 0, openingQuantity: 30 });
    expect(plan.transactions).toHaveLength(23);
    // Carteira derivada fecha com a posição do arquivo, ativo a ativo.
    const computed = computePositions([...result.transactions, ...plan.transactions]);
    for (const pos of result.positions) {
      expect(computed.find((c) => c.symbol === pos.symbol)!.quantity).toBe(pos.quantity);
    }
    // Origem/evento/importKey da abertura.
    const bbas = plan.transactions.find((t) => t.symbol === 'BBAS3')!;
    expect(bbas).toMatchObject({
      type: 'BUY',
      eventType: 'TRANSFER_IN',
      source: 'b3-consolidado',
      date: ref,
      importKey: 'b3-abertura:BBAS3:2026-11-30',
    });
    expect(bbas.price).toBeCloseTo(16.68, 2); // padrão = fechamento
  });

  it('BBAS3 179 − 50 já registrado = abertura de 129; compra posterior fica por cima', () => {
    const existing = [
      { symbol: 'BBAS3', type: 'BUY' as const, quantity: 30, price: 14.58, date: '2026-11-24' },
      { symbol: 'BBAS3', type: 'BUY' as const, quantity: 20, price: 16.9, date: '2026-11-26' },
      // Posterior à data do consolidado: não entra na diferença.
      { symbol: 'BBAS3', type: 'BUY' as const, quantity: 20, price: 17.1, date: '2026-12-04' },
    ];
    const plan = buildOpeningPlan(result.positions, existing, ref, { BBAS3: 12.5 });
    const row = plan.rows.find((r) => r.symbol === 'BBAS3')!;
    expect(row).toMatchObject({ fileQuantity: 179, registeredQuantity: 50, openingQuantity: 129 });
    // Preço médio editado vence o fechamento.
    expect(plan.transactions.find((t) => t.symbol === 'BBAS3')!.price).toBe(12.5);
    const computed = computePositions([...existing, ...plan.transactions]);
    expect(computed.find((c) => c.symbol === 'BBAS3')!.quantity).toBe(199);
  });

  it('reimportar o mesmo consolidado não duplica abertura', () => {
    const plan1 = buildOpeningPlan(result.positions, result.transactions, ref);
    const afterImport = [...result.transactions, ...plan1.transactions];
    const plan2 = buildOpeningPlan(result.positions, afterImport, ref);
    expect(plan2.transactions).toHaveLength(0);
    expect(plan2.rows.every((r) => r.status === 'ja-confere')).toBe(true);
    expect(plan2.rows.find((r) => r.symbol === 'BBAS3')!.hasPreviousOpening).toBe(true);
    // E mesmo uma prévia desatualizada é barrada pela importKey no dedup.
    const { fresh, duplicates } = filterNewTransactions(plan1.transactions, afterImport);
    expect(fresh).toHaveLength(0);
    expect(duplicates).toHaveLength(plan1.transactions.length);
  });

  it('diferença ≤ 0 não lança: divergência avisa, igualdade confere', () => {
    const existing = [
      { symbol: 'PETR4', type: 'BUY' as const, quantity: 350, price: 40, date: '2026-11-10' },
      { symbol: 'MXRF11', type: 'BUY' as const, quantity: 300, price: 10, date: '2026-11-10' },
    ];
    const plan = buildOpeningPlan(result.positions, existing, ref);
    const petr = plan.rows.find((r) => r.symbol === 'PETR4')!;
    expect(petr.status).toBe('divergencia');
    expect(petr.openingQuantity).toBe(-50);
    expect(plan.transactions.some((t) => t.symbol === 'PETR4')).toBe(false);
    expect(plan.rows.find((r) => r.symbol === 'MXRF11')!.status).toBe('ja-confere');
  });

  it('sem preço válido não lança até informar o preço médio', () => {
    const positions = [{ symbol: 'ABCD3', quantity: 10 }];
    const semPreco = buildOpeningPlan(positions, [], ref);
    expect(semPreco.rows[0]!.status).toBe('sem-preco');
    expect(semPreco.transactions).toHaveLength(0);
    const comPreco = buildOpeningPlan(positions, [], ref, { ABCD3: 9.5 });
    expect(comPreco.transactions).toHaveLength(1);
    expect(comPreco.transactions[0]!.price).toBe(9.5);
  });
});
