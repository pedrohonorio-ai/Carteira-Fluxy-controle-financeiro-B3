import { describe, expect, it } from 'vitest';
import {
  computePositions,
  diffPositions,
  extractTicker,
  filterNewDividends,
  filterNewTransactions,
  parseCsvText,
  parseDateBR,
  parseNumberBR,
  portfolioToJson,
  positionsToCsv,
  transactionsToCsv,
} from '../../src/lib/ledger';

// Fixtures 100% sintéticas — nenhum dado real.

const MOVIMENTACAO_CSV = [
  'Entrada/Saída;Data;Movimentação;Produto;Instituição;Quantidade;Preço unitário;Valor da Operação',
  'Entrada;15/01/2025;Transferência - Liquidação;PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS;Corretora Exemplo;100;38,50;3.850,00',
  'Entrada;10/02/2025;Transferência - Liquidação;KNRI11 - KINEA RENDA IMOBILIARIA FII;Corretora Exemplo;50;160,00;8.000,00',
  'Entrada;20/03/2025;Dividendo;PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS;Corretora Exemplo;100;0,75;75,00',
  'Entrada;20/03/2025;Juros Sobre Capital Próprio;BBAS3 - BANCO DO BRASIL S.A.;Corretora Exemplo;200;0,30;60,00',
  'Entrada;15/04/2025;Rendimento;KNRI11 - KINEA RENDA IMOBILIARIA FII;Corretora Exemplo;50;1,00;50,00',
  'Saída;05/05/2025;Transferência - Liquidação;PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS;Corretora Exemplo;40;42,00;1.680,00',
  'Entrada;01/06/2025;Bonificação em Ativos;PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS;Corretora Exemplo;6;-;-',
  'Saída;01/07/2025;Desdobramento;BBAS3 - BANCO DO BRASIL S.A.;Corretora Exemplo;200;-;-',
  'Entrada;01/07/2025;Desdobramento;BBAS3 - BANCO DO BRASIL S.A.;Corretora Exemplo;400;-;-',
  'Entrada;10/08/2025;Compra;Tesouro Selic 2029;Corretora Exemplo;1,5;15.000,00;22.500,00',
  'Entrada;10/08/2025;Direito de Subscrição;PETR12 - DIREITO PETROBRAS;Corretora Exemplo;60;-;-',
].join('\n');

const NEGOCIACAO_CSV = [
  'Data do Negócio,Tipo de Movimentação,Mercado,Prazo/Vencimento,Instituição,Código de Negociação,Quantidade,Preço,Valor',
  '13/01/2025,Compra,Mercado à Vista,-,Corretora Exemplo,PETR4,100,38.50,3850.00',
  '14/01/2025,Compra,Fracionário,-,Corretora Exemplo,PETR4F,10,38.60,386.00',
  '03/05/2025,Venda,Mercado à Vista,-,Corretora Exemplo,PETR4,40,42.00,1680.00',
  '03/05/2025,Compra,Mercado de Opções,16/05/2025,Corretora Exemplo,PETRE425,100,0.50,50.00',
].join('\n');

const POSICAO_CSV = [
  'Produto;Instituição;Código de Negociação;Quantidade;Quantidade Disponível;Preço de Fechamento;Valor Atualizado',
  'PETR4 - PETROLEO BRASILEIRO S.A. PETROBRAS;Corretora Exemplo;PETR4;66;66;41,00;2.706,00',
  'KNRI11 - KINEA RENDA IMOBILIARIA FII;Corretora Exemplo;KNRI11;50;50;165,00;8.250,00',
  'KNRI11 - KINEA RENDA IMOBILIARIA FII;Outra Corretora;KNRI11;10;10;165,00;1.650,00',
  'Tesouro Selic 2029;Corretora Exemplo;-;1,5;1,5;15.100,00;22.650,00',
].join('\n');

const GENERICO_CSV = [
  'data;ticker;tipo;quantidade;preco;taxas',
  '15/01/2025;PETR4;compra;100;38,50;5,00',
  '2025-05-03;PETR4;venda;40;42.00;3,50',
  '10/02/2025;knri11;compra;50;160,00;',
].join('\n');

describe('parseUtils', () => {
  it('número brasileiro com milhar e vírgula decimal', () => {
    expect(parseNumberBR('1.234,56')).toBe(1234.56);
    expect(parseNumberBR('38,50')).toBe(38.5);
    expect(parseNumberBR('38.50')).toBe(38.5);
    expect(parseNumberBR('R$ 1.000,00')).toBe(1000);
    expect(parseNumberBR('-')).toBeNull();
    expect(parseNumberBR(42)).toBe(42);
  });

  it('datas dd/mm/aaaa, ISO e serial Excel', () => {
    expect(parseDateBR('05/03/2025')).toBe('2025-03-05');
    expect(parseDateBR('2025-03-05T00:00:00.000Z')).toBe('2025-03-05');
    expect(parseDateBR(new Date(2025, 2, 5))).toBe('2025-03-05');
  });

  it('ticker com sufixo fracionário e produto sem ticker', () => {
    expect(extractTicker('PETR4 - PETROLEO BRASILEIRO')).toBe('PETR4');
    expect(extractTicker('PETR4F')).toBe('PETR4');
    expect(extractTicker('KNRI11')).toBe('KNRI11');
    expect(extractTicker('Tesouro Selic 2029')).toBeNull();
  });
});

describe('parser movimentação B3', () => {
  const result = parseCsvText(MOVIMENTACAO_CSV);

  it('detecta o formato e separa operações, proventos e ignorados', () => {
    expect(result.kind).toBe('b3-movimentacao');
    // 2 compras + 1 venda + bonificação + par do desdobramento
    expect(result.transactions).toHaveLength(6);
    expect(result.dividends).toHaveLength(3);
    expect(result.errors).toHaveLength(0);
    // Tesouro + direito de subscrição
    expect(result.ignored).toHaveLength(2);
  });

  it('liquidação vira compra/venda com preço e data certos', () => {
    const buy = result.transactions[0]!;
    expect(buy).toMatchObject({
      symbol: 'PETR4', type: 'BUY', quantity: 100, price: 38.5,
      date: '2025-01-15', eventType: 'TRADE', source: 'b3-movimentacao',
    });
    const sell = result.transactions.find((t) => t.type === 'SELL' && t.eventType === 'TRADE')!;
    expect(sell).toMatchObject({ symbol: 'PETR4', quantity: 40, price: 42 });
  });

  it('proventos dividendo/JCP/rendimento com valor por ação', () => {
    expect(result.dividends.map((d) => d.type)).toEqual(['DIVIDEND', 'JCP', 'RENDIMENTO']);
    expect(result.dividends[0]).toMatchObject({ symbol: 'PETR4', amount: 75, amountPerShare: 0.75 });
  });

  it('bonificação e desdobramento viram evento com preço 0', () => {
    const bonus = result.transactions.find((t) => t.eventType === 'BONUS')!;
    expect(bonus).toMatchObject({ type: 'BUY', quantity: 6, price: 0 });
    const split = result.transactions.filter((t) => t.eventType === 'SPLIT');
    expect(split.map((t) => [t.type, t.quantity])).toEqual([['SELL', 200], ['BUY', 400]]);
  });
});

describe('parser negociação B3', () => {
  const result = parseCsvText(NEGOCIACAO_CSV);

  it('compra/venda, fracionário normalizado, opções ignoradas', () => {
    expect(result.kind).toBe('b3-negociacao');
    expect(result.transactions).toHaveLength(3);
    expect(result.transactions[1]!.symbol).toBe('PETR4');
    expect(result.ignored).toHaveLength(1);
    expect(result.transactions[0]!.date).toBe('2025-01-13');
  });
});

describe('parser posição B3', () => {
  it('soma instituições e ignora renda fixa', () => {
    const result = parseCsvText(POSICAO_CSV);
    expect(result.kind).toBe('b3-posicao');
    expect(result.positions).toEqual([
      expect.objectContaining({ symbol: 'PETR4', quantity: 66, closingPrice: 41 }),
      expect.objectContaining({ symbol: 'KNRI11', quantity: 60, closingPrice: 165 }),
    ]);
    expect(result.ignored).toHaveLength(1);
  });
});

describe('CSV genérico', () => {
  it('modelo documentado com taxas e datas mistas', () => {
    const result = parseCsvText(GENERICO_CSV);
    expect(result.kind).toBe('csv-generico');
    expect(result.transactions).toHaveLength(3);
    expect(result.transactions[0]).toMatchObject({ fees: 5, price: 38.5 });
    expect(result.transactions[2]!.symbol).toBe('KNRI11');
  });

  it('formato desconhecido devolve erro explicativo', () => {
    const result = parseCsvText('foo;bar\n1;2');
    expect(result.kind).toBe('desconhecido');
    expect(result.errors).toHaveLength(1);
  });
});

describe('deduplicação idempotente', () => {
  it('reimportar o mesmo arquivo não duplica nada', () => {
    const first = parseCsvText(MOVIMENTACAO_CSV);
    const second = parseCsvText(MOVIMENTACAO_CSV);
    // Chaves determinísticas: mesmo arquivo → mesmas chaves.
    expect(second.transactions.map((t) => t.importKey)).toEqual(
      first.transactions.map((t) => t.importKey),
    );
    const { fresh, duplicates } = filterNewTransactions(second.transactions, first.transactions);
    expect(fresh).toHaveLength(0);
    expect(duplicates).toHaveLength(first.transactions.length);

    const divs = filterNewDividends(second.dividends, first.dividends);
    expect(divs.fresh).toHaveLength(0);
  });

  it('período sobreposto importa só o que é novo', () => {
    const first = parseCsvText(GENERICO_CSV);
    const overlap = parseCsvText(
      [
        'data;ticker;tipo;quantidade;preco;taxas',
        '15/01/2025;PETR4;compra;100;38,50;5,00',
        '20/06/2025;PETR4;compra;10;40,00;1,00',
      ].join('\n'),
    );
    const { fresh, duplicates } = filterNewTransactions(overlap.transactions, first.transactions);
    expect(duplicates).toHaveLength(1);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.quantity).toBe(10);
  });

  it('duas compras idênticas no mesmo dia coexistem e reimportam sem duplicar', () => {
    const csv = [
      'data;ticker;tipo;quantidade;preco;taxas',
      '15/01/2025;PETR4;compra;100;38,50;0',
      '15/01/2025;PETR4;compra;100;38,50;0',
    ].join('\n');
    const parsed = parseCsvText(csv);
    expect(parsed.transactions).toHaveLength(2);
    expect(parsed.transactions[0]!.importKey).not.toBe(parsed.transactions[1]!.importKey);
    const { fresh } = filterNewTransactions(parseCsvText(csv).transactions, parsed.transactions);
    expect(fresh).toHaveLength(0);
  });

  it('não duplica o que já foi lançado à mão com mesma data/valor', () => {
    const parsed = parseCsvText(GENERICO_CSV);
    const manual = [
      { symbol: 'PETR4', type: 'BUY', date: '2025-01-15', quantity: 100, price: 38.5 },
    ];
    const { fresh, duplicates } = filterNewTransactions(parsed.transactions, manual);
    expect(duplicates).toHaveLength(1);
    expect(fresh).toHaveLength(2);
  });
});

describe('posição calculada e diff × oficial', () => {
  it('preço médio com taxas na compra e venda parcial', () => {
    const positions = computePositions(parseCsvText(GENERICO_CSV).transactions);
    const petr = positions.find((p) => p.symbol === 'PETR4')!;
    // Custo: 100×38,50+5 = 3855; vende 40 → restam 60 ao mesmo médio.
    expect(petr.quantity).toBe(60);
    expect(petr.averagePrice).toBeCloseTo(38.55, 6);
    expect(petr.totalCost).toBeCloseTo(2313, 6);
  });

  it('bonificação dilui o preço médio sem mudar o custo total', () => {
    const { transactions } = parseCsvText(MOVIMENTACAO_CSV);
    const petr = computePositions(transactions).find((p) => p.symbol === 'PETR4')!;
    // 100 compradas, 40 vendidas, +6 de bonificação = 66.
    expect(petr.quantity).toBe(66);
    expect(petr.totalCost).toBeCloseTo(60 * 38.5, 6);
    expect(petr.averagePrice).toBeCloseTo((60 * 38.5) / 66, 6);
  });

  it('diff aponta divergência, só-oficial e causa provável de split', () => {
    const computed = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 66, price: 35, date: '2025-01-15' },
      { symbol: 'BBAS3', type: 'BUY', quantity: 100, price: 25, date: '2025-01-15' },
      { symbol: 'VALE3', type: 'BUY', quantity: 10, price: 60, date: '2025-01-15' },
    ]);
    const diffs = diffPositions(computed, [
      { symbol: 'PETR4', quantity: 66 },
      { symbol: 'BBAS3', quantity: 200 },
      { symbol: 'KNRI11', quantity: 50 },
    ]);
    const bySymbol = Object.fromEntries(diffs.map((d) => [d.symbol, d]));
    expect(bySymbol.PETR4!.status).toBe('ok');
    expect(bySymbol.BBAS3!.status).toBe('divergente');
    expect(bySymbol.BBAS3!.probableCause).toContain('desdobramento');
    expect(bySymbol.KNRI11!.status).toBe('so-oficial');
    expect(bySymbol.VALE3!.status).toBe('so-calculada');
    expect(diffPositions(computed, [{ symbol: 'PETR4', quantity: 66 }], { onlyDivergences: true }))
      .toHaveLength(2);
  });

  it('diff de custo médio quando a oficial informa', () => {
    const computed = computePositions([
      { symbol: 'PETR4', type: 'BUY', quantity: 100, price: 38.5, date: '2025-01-15' },
    ]);
    const [diff] = diffPositions(computed, [
      { symbol: 'PETR4', quantity: 100, averagePrice: 39.2 },
    ]);
    expect(diff!.status).toBe('divergente');
    expect(diff!.averagePriceDelta).toBeCloseTo(0.7, 6);
    expect(diff!.probableCause).toContain('custo médio');
  });
});

describe('exportação total', () => {
  it('CSV de transações faz ida e volta sem perda nem duplicação', () => {
    const original = parseCsvText(MOVIMENTACAO_CSV).transactions;
    const csv = transactionsToCsv(original);
    const reimported = parseCsvText(csv);
    expect(reimported.kind).toBe('csv-generico');
    expect(reimported.transactions).toHaveLength(original.length);
    const bonus = reimported.transactions.find((t) => t.eventType === 'BONUS')!;
    expect(bonus.quantity).toBe(6);
    // Reimportar a exportação sobre o original: assinatura casa, nada duplica.
    const { fresh } = filterNewTransactions(reimported.transactions, original);
    expect(fresh).toHaveLength(0);
  });

  it('CSV de posições e JSON completo', () => {
    const positions = computePositions(parseCsvText(GENERICO_CSV).transactions);
    const csv = positionsToCsv(positions, { PETR4: 41 });
    expect(csv).toContain('ticker;quantidade;preco_medio');
    expect(csv).toContain('PETR4;60;38,55;2313;41;2460');

    const json = JSON.parse(
      portfolioToJson(parseCsvText(GENERICO_CSV).transactions, positions, [], new Date('2026-12-11T00:00:00Z')),
    );
    expect(json.versao).toBe(2); // rodada 3: metas/conferência/outros ativos no JSON
    expect(json.transacoes).toHaveLength(3);
    expect(json.posicoes).toHaveLength(2);
  });
});
