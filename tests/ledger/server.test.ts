import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrapiUsageCounter } from '../../server/brapiUsage';
import { validateWaitlist } from '../../server/waitlist';

describe('contador mensal brapi', () => {
  it('alerta aos 60% e degrada aos 80% de 1.000', () => {
    const counter = new BrapiUsageCounter({ file: null, limit: 1000 });
    for (let i = 0; i < 599; i++) counter.record();
    expect(counter.usage().alert).toBe(false);
    counter.record(); // 600
    expect(counter.usage()).toMatchObject({ count: 600, alert: true, degraded: false });
    for (let i = 0; i < 200; i++) counter.record(); // 800
    expect(counter.usage()).toMatchObject({ count: 800, alert: true, degraded: true });
  });

  it('persiste em arquivo e sobrevive a restart do processo', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fluxy-brapi-'));
    const file = path.join(dir, 'usage.json');
    const first = new BrapiUsageCounter({ file, limit: 1000 });
    first.record();
    first.record();
    first.record();
    const restarted = new BrapiUsageCounter({ file, limit: 1000 });
    expect(restarted.usage().count).toBe(3);
    expect(JSON.parse(readFileSync(file, 'utf8')).count).toBe(3);
  });

  it('zera na virada do mês', () => {
    let now = new Date('2026-12-15T12:00:00-03:00');
    const counter = new BrapiUsageCounter({ file: null, limit: 1000, now: () => now });
    counter.record();
    expect(counter.usage()).toMatchObject({ month: '2026-12', count: 1 });
    now = new Date('2027-01-02T12:00:00-03:00');
    expect(counter.usage()).toMatchObject({ month: '2027-01', count: 0, alert: false });
  });
});

describe('lista de espera: ativos não cobertos', () => {
  const base = {
    email: 'Pessoa@Exemplo.com',
    interesse: 'dividendos',
    oferta: 'vitalicio',
    consentimento: true,
  };

  it('aceita múltipla escolha válida e deduplica', () => {
    const result = validateWaitlist({
      ...base,
      ativosNaoCobertos: ['cripto', 'tesouro-renda-fixa', 'cripto'],
    });
    expect('input' in result && result.input.ativosNaoCobertos).toEqual([
      'cripto',
      'tesouro-renda-fixa',
    ]);
  });

  it('ausente vira lista vazia (pergunta opcional)', () => {
    const result = validateWaitlist(base);
    expect('input' in result && result.input.ativosNaoCobertos).toEqual([]);
  });

  it('valor fora do enum ou texto livre é recusado', () => {
    expect('error' in validateWaitlist({ ...base, ativosNaoCobertos: ['imoveis'] })).toBe(true);
    expect('error' in validateWaitlist({ ...base, ativosNaoCobertos: 'cripto' })).toBe(true);
    expect(
      'error' in
        validateWaitlist({
          ...base,
          ativosNaoCobertos: ['cripto', 'fundos', 'exterior', 'outros', 'tesouro-renda-fixa', 'cripto'],
        }),
    ).toBe(true);
  });
});
