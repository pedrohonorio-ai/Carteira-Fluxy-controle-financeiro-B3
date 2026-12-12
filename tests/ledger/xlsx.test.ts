import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import readXlsxFile from 'read-excel-file/node';
import { parseRows } from '../../src/lib/ledger';

/**
 * Fixture XLSX sintética (tests/fixtures/movimentacao-b3-sintetica.xlsx),
 * gerada com openpyxl imitando o layout da movimentação da B3: datas como
 * células de data e números como células numéricas — o caminho real do
 * arquivo que o usuário baixa da Área do Investidor.
 */
describe('XLSX de movimentação B3 (fixture sintética)', () => {
  it('lê datas/números tipados e converte para o livro-razão', async () => {
    const file = path.join(__dirname, '..', 'fixtures', 'movimentacao-b3-sintetica.xlsx');
    const buffer = await readFile(file);
    const rows = (await readXlsxFile(buffer)) as unknown[][];
    const result = parseRows(rows);

    expect(result.kind).toBe('b3-movimentacao');
    expect(result.errors).toHaveLength(0);
    expect(result.transactions).toHaveLength(3);
    expect(result.transactions[0]).toMatchObject({
      symbol: 'PETR4', type: 'BUY', quantity: 100, price: 38.5, date: '2025-01-15',
    });
    expect(result.dividends).toHaveLength(1);
    expect(result.dividends[0]).toMatchObject({ symbol: 'PETR4', amount: 75, type: 'DIVIDEND' });
  });
});

describe('Movimentação B3 real (layout conferido 12/12/2026, dados sintéticos)', () => {
  it('direito não exercido/cessão/empréstimo com quantidade zero são ignorados, não erro', () => {
    const rows = [
      ['Entrada/Saída', 'Data', 'Movimentação', 'Produto', 'Instituição', 'Quantidade', 'Preço unitário', 'Valor da Operação'],
      ['Debito', '10/11/2026', 'Direitos de Subscrição - Não Exercido', 'ABCD12 - EMPRESA EXEMPLO', 'CORRETORA X', 0, '-', '-'],
      ['Debito', '10/11/2026', 'Cessão de Direitos - Solicitada', 'ABCD12 - EMPRESA EXEMPLO', 'CORRETORA X', 5, '-', '-'],
      ['Credito', '11/11/2026', 'Cessão de Direitos', 'ABCD12 - EMPRESA EXEMPLO', 'CORRETORA X', 5, 0.1, 0.5],
      ['Credito', '12/11/2026', 'Empréstimo', 'ABCD11 - FUNDO EXEMPLO', 'CORRETORA X', 0, '-', '-'],
      ['Credito', '13/11/2026', 'Transferência - Liquidação', 'ABCD11 - FUNDO EXEMPLO', 'CORRETORA X', 10, 100, 1000],
      ['Credito', '14/11/2026', 'Rendimento', 'ABCD11 - FUNDO EXEMPLO', 'CORRETORA X', 10, 1, 10],
    ];
    const result = parseRows(rows);
    expect(result.kind).toBe('b3-movimentacao');
    expect(result.errors).toHaveLength(0);
    expect(result.transactions).toHaveLength(1);
    expect(result.dividends).toHaveLength(1);
    expect(result.ignored).toHaveLength(4);
  });
});

import { fixSheetDimension } from '../../src/lib/ledger/xlsxFix';

describe('Dimensão errada do XLSX da B3 (conferido no arquivo real 12/12/2026)', () => {
  it('reescreve ref="A1" a partir das células existentes', () => {
    const xml = '<worksheet><dimension ref="A1"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="H1" t="s"><v>1</v></c></row><row r="36"><c r="H36"><v>2</v></c></row></sheetData></worksheet>';
    expect(fixSheetDimension(xml)).toContain('<dimension ref="A1:H36"/>');
  });
  it('não mexe em dimensão já correta', () => {
    const xml = '<worksheet><dimension ref="A1:H36"/><sheetData><row r="36"><c r="H36"><v>2</v></c></row></sheetData></worksheet>';
    expect(fixSheetDimension(xml)).toBeNull();
  });
});

import { parseWorkbook } from '../../src/lib/ledger/importers';

describe('Relatório consolidado mensal (layout conferido 12/12/2026, dados sintéticos)', () => {
  it('combina posição, proventos e negociações resumidas das abas', () => {
    const posHeader = ['Produto', 'Instituição', 'Conta', 'Código de Negociação', 'Quantidade', 'Quantidade Disponível', 'Preço de Fechamento', 'Valor Atualizado'];
    const result = parseWorkbook([
      { name: 'Posição - Ações', rows: [posHeader, ['ABCD3 - EMPRESA', 'CORRETORA X', '1', 'ABCD3', '100', '100', '10', '1000']] },
      { name: 'Posição - Fundos', rows: [posHeader, ['EFGH11 - FUNDO', 'CORRETORA X', '1', 'EFGH11', '50', '50', '100', '5000']] },
      { name: 'Posição - Empréstimos', rows: [['Produto', 'Quantidade'], ['ABCD3 - EMPRESA', '10']] },
      {
        name: 'Proventos Recebidos',
        rows: [
          ['Produto', 'Pagamento', 'Tipo de Evento', 'Instituição', 'Quantidade', 'Preço unitário', 'Valor líquido'],
          ['EFGH11 - FUNDO', '15/11/2026', 'Rendimento', 'CORRETORA X', '50', 0.5, 25],
        ],
      },
      {
        name: 'Negociações',
        rows: [
          ['Código de Negociação', 'Período (Inicial)', 'Período (Final)', 'Instituição', 'Quantidade (Compra)', 'Quantidade (Venda)', 'Quantidade (Líquida)', 'Preço Médio (Compra)', 'Preço Médio (Venda)'],
          ['ABCD3F', '05/11/2026', '-', 'CORRETORA X', '16', '0', '16', '9.5', '0'],
        ],
      },
    ]);
    expect(result.kind).toBe('b3-consolidado');
    expect(result.positions).toHaveLength(2);
    expect(result.dividends).toHaveLength(1);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ symbol: 'ABCD3', type: 'BUY', quantity: 16, price: 9.5 });
    expect(result.errors).toHaveLength(0);
  });
});
