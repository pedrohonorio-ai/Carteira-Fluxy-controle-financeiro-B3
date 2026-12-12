import { describe, expect, it } from 'vitest';
import {
  easterSunday,
  isB3Holiday,
  isTradingDay,
  lastTradingDayOnOrBefore,
  marketStatus,
  snapshotDateFor,
} from '../../src/lib/marketHours';

// America/Sao_Paulo = UTC-3 (sem horário de verão desde 2019).
const sp = (isoLocal: string) => new Date(`${isoLocal}-03:00`);

describe('marketHours — feriados B3', () => {
  it('Páscoa 2026/2027 pelo Computus', () => {
    expect(easterSunday(2026)).toBe('2026-04-05');
    expect(easterSunday(2027)).toBe('2027-03-28');
  });

  it('feriados fixos e móveis fecham a B3', () => {
    expect(isB3Holiday('2026-12-25')).toBe(true); // Natal (sexta)
    expect(isB3Holiday('2026-02-17')).toBe(true); // terça de Carnaval
    expect(isB3Holiday('2026-04-03')).toBe(true); // Sexta-feira Santa
    expect(isB3Holiday('2026-06-04')).toBe(true); // Corpus Christi
    expect(isB3Holiday('2026-12-11')).toBe(false); // sexta comum
  });

  it('dia de pregão: seg–sex não feriado', () => {
    expect(isTradingDay('2026-12-11')).toBe(true); // sexta
    expect(isTradingDay('2026-12-12')).toBe(false); // sábado
    expect(isTradingDay('2026-12-25')).toBe(false); // feriado
  });

  it('último pregão recua fim de semana e feriado', () => {
    expect(lastTradingDayOnOrBefore('2026-12-13')).toBe('2026-12-11'); // dom→sex
    expect(lastTradingDayOnOrBefore('2026-12-25')).toBe('2026-12-24'); // Natal→véspera
  });
});

describe('marketHours — status do pregão', () => {
  it('sexta 13h: aberto, cotações com atraso', () => {
    const s = marketStatus(sp('2026-12-11T13:00:00'));
    expect(s.isOpen).toBe(true);
    expect(s.reason).toBe('pregao');
    expect(s.lastTradingDay).toBe('2026-12-11');
  });

  it('sexta 9h: antes da abertura, último fechamento é quinta', () => {
    const s = marketStatus(sp('2026-12-11T09:00:00'));
    expect(s.isOpen).toBe(false);
    expect(s.reason).toBe('antes-da-abertura');
    expect(s.lastTradingDay).toBe('2026-12-10');
  });

  it('sexta 19h: após fechamento, fechamento de hoje', () => {
    const s = marketStatus(sp('2026-12-11T19:00:00'));
    expect(s.reason).toBe('apos-fechamento');
    expect(s.lastTradingDay).toBe('2026-12-11');
  });

  it('sábado: fim de semana, último pregão sexta', () => {
    const s = marketStatus(sp('2026-12-12T11:00:00'));
    expect(s.reason).toBe('fim-de-semana');
    expect(s.lastTradingDay).toBe('2026-12-11');
  });

  it('Natal em dia útil: feriado', () => {
    const s = marketStatus(sp('2026-12-25T11:00:00'));
    expect(s.reason).toBe('feriado');
    expect(s.lastTradingDay).toBe('2026-12-24');
  });
});

describe('marketHours — data do snapshot diário', () => {
  it('durante/após pregão em dia útil: hoje', () => {
    expect(snapshotDateFor(sp('2026-12-11T13:00:00'))).toBe('2026-12-11');
    expect(snapshotDateFor(sp('2026-12-11T20:00:00'))).toBe('2026-12-11');
  });

  it('antes da abertura: fechamento do pregão anterior', () => {
    expect(snapshotDateFor(sp('2026-12-11T08:00:00'))).toBe('2026-12-10');
  });

  it('fim de semana/feriado: último pregão, nunca sábado/domingo', () => {
    expect(snapshotDateFor(sp('2026-12-12T11:00:00'))).toBe('2026-12-11');
    expect(snapshotDateFor(sp('2026-12-13T11:00:00'))).toBe('2026-12-11');
    expect(snapshotDateFor(sp('2026-12-25T11:00:00'))).toBe('2026-12-24');
  });
});
