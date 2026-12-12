import { describe, expect, it } from 'vitest';
import { parsePastedText } from '../../src/lib/ledger/importers';

describe('parsePastedText (colar dados, zero custo)', () => {
  it('aceita posições simples uma por linha como saldo inicial manual', () => {
    const r = parsePastedText('PETR4 100 38,50\nMXRF11;200;10,25', '2026-12-11');
    expect(r.errors).toEqual([]);
    expect(r.transactions).toHaveLength(2);
    expect(r.transactions[0]).toMatchObject({
      symbol: 'PETR4', quantity: 100, price: 38.5,
      source: 'manual', eventType: 'TRANSFER_IN', date: '2026-12-11',
    });
    expect(r.warnings.join(' ')).toMatch(/não substitui o histórico oficial/);
  });

  it('aceita tabela copiada com tabulações no modelo genérico', () => {
    const r = parsePastedText(
      'data\tticker\ttipo\tquantidade\tpreco\n15/01/2026\tPETR4\tcompra\t100\t38,50',
      '2026-12-11',
    );
    expect(r.kind).toBe('csv-generico');
    expect(r.transactions[0]).toMatchObject({ symbol: 'PETR4', type: 'BUY', eventType: 'TRADE' });
  });

  it('rejeita linha fora do formato sem inventar dado', () => {
    const r = parsePastedText('minha carteira está ótima', '2026-12-11');
    expect(r.transactions).toEqual([]);
    expect(r.errors).toHaveLength(1);
  });
});
