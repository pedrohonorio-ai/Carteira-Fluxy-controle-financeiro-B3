import { describe, expect, it } from 'vitest';
import {
  classifySymbol,
  filterNewDividends,
  filterNewTransactions,
  inferAssetType,
  type ImportedDividend,
  type ImportedTransaction,
} from '../../src/lib/ledger';

describe('inferAssetType (BBAS3 não é FII)', () => {
  it('sufixo de um dígito = ação, mesmo com 5 caracteres', () => {
    expect(inferAssetType('BBAS3')).toBe('STOCK');
    expect(inferAssetType('PETR4')).toBe('STOCK');
    expect(inferAssetType('ITUB4')).toBe('STOCK');
    expect(inferAssetType('ALOS3')).toBe('STOCK');
    expect(inferAssetType('CXSE3')).toBe('STOCK');
    expect(inferAssetType('KLBN3')).toBe('STOCK');
    expect(inferAssetType('BBAS3F')).toBe('STOCK'); // fracionário
  });

  it('units terminadas em 11 = ação; FII/FIAGRO 11 = fundo', () => {
    expect(inferAssetType('TAEE11')).toBe('STOCK');
    expect(inferAssetType('KLBN11')).toBe('STOCK');
    expect(inferAssetType('SANB11')).toBe('STOCK');
    expect(inferAssetType('MXRF11')).toBe('FII');
    expect(inferAssetType('HGLG11')).toBe('FII');
    expect(inferAssetType('FTCA11')).toBe('FII');
    expect(inferAssetType('DCRA11')).toBe('FII');
  });

  it('nome do produto da B3 manda', () => {
    expect(inferAssetType('BBAS3', 'BBAS3 - BANCO DO BRASIL S/A')).toBe('STOCK');
    expect(
      inferAssetType('FTCA11', 'FTCA11 - FYTO RECEBIVEIS DO AGRONEGOCIO FIAGRO IMOBILIARIO'),
    ).toBe('FII');
    expect(
      inferAssetType('GARE11', 'GARE11 - FUND. DE INVEST. IMOBILIÁRIO GUARDIAN'),
    ).toBe('FII');
    expect(inferAssetType('TAEE11', 'TAEE11 - TRANSMISSORA ALIANCA DE ENERGIA ELETRICA S/A')).toBe(
      'STOCK',
    );
  });

  it('classificação fiscal corrige cadastro errado', () => {
    expect(classifySymbol('BBAS3', 'FII').assetClass).toBe('ACAO');
    expect(classifySymbol('TAEE11', 'FII').assetClass).toBe('ACAO');
    expect(classifySymbol('MXRF11').assetClass).toBe('FII');
    // Raiz com dígito (E2E parte A, 12/12/2026): B3SA3 também corrige.
    expect(classifySymbol('B3SA3', 'FII').assetClass).toBe('ACAO');
    expect(classifySymbol('AAPL34').assetClass).toBe('NAO_SUPORTADO');
  });
});

const tx = (extra: Partial<ImportedTransaction>): ImportedTransaction => ({
  symbol: 'BBAS3',
  type: 'BUY',
  quantity: 30,
  price: 14.58,
  fees: 0,
  date: '2026-11-26',
  source: 'b3-movimentacao',
  eventType: 'TRADE',
  importKey: 'k1',
  ...extra,
});

describe('dedup cruzado movimentação × consolidado', () => {
  it('operação negócio × liquidação (D+2) não duplica', () => {
    const existing = [tx({})]; // liquidação 26/11, movimentação
    const fromConsolidado = [
      tx({ date: '2026-11-24', source: 'b3-consolidado', importKey: 'k2' }),
    ];
    const { fresh, duplicates } = filterNewTransactions(fromConsolidado, existing);
    expect(fresh).toHaveLength(0);
    expect(duplicates).toHaveLength(1);
  });

  it('mesma origem em datas diferentes NÃO é fundida', () => {
    const existing = [tx({})];
    const again = [tx({ date: '2026-11-24', importKey: 'k3' })];
    expect(filterNewTransactions(again, existing).fresh).toHaveLength(1);
  });

  it('quantidade/preço diferentes não casam no cruzamento', () => {
    const existing = [tx({})];
    const other = [
      tx({ date: '2026-11-24', quantity: 20, source: 'b3-consolidado', importKey: 'k4' }),
    ];
    expect(filterNewTransactions(other, existing).fresh).toHaveLength(1);
  });

  it('provento com preço por cota arredondado diferente não duplica', () => {
    const existing: ImportedDividend[] = [
      {
        symbol: 'FTCA11',
        amount: 27.33,
        amountPerShare: 0.067, // movimentação: 3 casas
        quantity: 408,
        date: '2026-11-26',
        type: 'RENDIMENTO',
        status: 'PAID',
        source: 'b3-movimentacao',
        importKey: 'd1',
      },
    ];
    const fromConsolidado: ImportedDividend[] = [
      { ...existing[0]!, amountPerShare: 0.07, source: 'b3-consolidado', importKey: 'd2' },
    ];
    const { fresh, duplicates } = filterNewDividends(fromConsolidado, existing);
    expect(fresh).toHaveLength(0);
    expect(duplicates).toHaveLength(1);
  });

  it('provento de outro mês entra normalmente', () => {
    const existing: ImportedDividend[] = [
      {
        symbol: 'FTCA11',
        amount: 27.33,
        amountPerShare: 0.067,
        quantity: 408,
        date: '2026-11-26',
        type: 'RENDIMENTO',
        status: 'PAID',
        source: 'b3-movimentacao',
        importKey: 'd1',
      },
    ];
    const next: ImportedDividend[] = [
      { ...existing[0]!, date: '2026-12-26', importKey: 'd3' },
    ];
    expect(filterNewDividends(next, existing).fresh).toHaveLength(1);
  });
});

import { classifyAssetType } from '../../src/lib/ledger';

describe('cascata de classificação (tabela validada)', () => {
  const table: Array<[string, string | undefined, string]> = [
    ['BBAS3', 'BBAS3 - BANCO DO BRASIL S/A', 'ACAO'],
    ['PETR4', undefined, 'ACAO'],
    ['TAEE11', 'TAEE11 - TRANSMISSORA ALIANCA DE ENERGIA ELETRICA S/A', 'ACAO'],
    ['BOVA11', 'BOVA11 - ISHARES IBOVESPA FUNDO DE INDICE', 'ETF'],
    ['HGLG11', undefined, 'FII'],
    ['RZAG11', 'RZAG11 - RAIZEN FIAGRO IMOBILIARIO', 'FIAGRO'],
    ['AAPL34', undefined, 'BDR'],
    ['XXXX11', undefined, 'A_CLASSIFICAR'],
    ['SANB11', undefined, 'ACAO'],
    ['KLBN11', undefined, 'ACAO'],
    // E2E parte A (12/12/2026), nomes reais do consolidado de nov/2026:
    // raiz com dígito não pode cair em A_CLASSIFICAR…
    ['B3SA3', 'B3SA3 - B3 S.A. - BRASIL, BOLSA, BALCÃO', 'ACAO'],
    ['B3SA3F', undefined, 'ACAO'],
    // …e FIAGRO sem escrever FIAGRO (fundo + agronegócio) é FIAGRO.
    ['DCRA11', 'DCRA11 - DEVANT FDO INV NAS CAD PROD AGRONEGOCIO', 'FIAGRO'],
    ['FTCA11', 'FTCA11 - FYTO RECEBÍVEIS DO AGRO - FIAGRO IMOB RESP LIM', 'FIAGRO'],
    ['RURA11', 'RURA11 - ITAU ASSET RURAL FIAGRO – IMOBILIÁRIO RESP LIM', 'FIAGRO'],
  ];
  it.each(table)('%s -> %s', (ticker, name, expected) => {
    expect(classifyAssetType(ticker, name)).toBe(expected);
  });
});
