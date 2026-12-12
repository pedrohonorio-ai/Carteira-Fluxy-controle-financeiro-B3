/**
 * Horário de pregão da B3 e dias úteis — funções puras, sem relógio
 * implícito (recebem `now`), para testar sem mock.
 *
 * Por que existe: a atualização de cotações precisa saber quando a bolsa
 * está aberta para (a) revalidar preços durante o pregão sem gastar a
 * cota gratuita da brapi fora de hora, (b) avisar "mercado fechado —
 * último fechamento" em vez de fingir dado fresco e (c) gravar o
 * snapshot diário só em dia de pregão (fim de semana/feriado repetiria o
 * fechamento anterior com data errada).
 *
 * Pregão regular B3: seg–sex, 10h–18h (America/Sao_Paulo). Feriados:
 * datas fixas nacionais em que a B3 fecha + móveis derivados da Páscoa
 * (Carnaval seg/ter, Sexta-feira Santa, Corpus Christi). Não cobre
 * fechamentos extraordinários nem horário estendido de verão americano
 * (after-market) — nesses dias o pior caso é uma revalidação a mais ou
 * a menos, nunca dado inventado: o carimbo "atualizado em" do servidor
 * continua sendo a verdade exibida.
 */

export interface MarketStatus {
  isOpen: boolean;
  /** 'pregao' | 'antes' | 'depois' | 'fim-de-semana' | 'feriado' */
  reason: 'pregao' | 'antes-da-abertura' | 'apos-fechamento' | 'fim-de-semana' | 'feriado';
  message: string;
  /** Data (YYYY-MM-DD, SP) do último pregão encerrado ou em curso. */
  lastTradingDay: string;
}

const SP_TZ = 'America/Sao_Paulo';

interface SpParts {
  date: string; // YYYY-MM-DD
  weekday: number; // 0=dom … 6=sáb
  hour: number;
  minute: number;
}

export function spParts(now: Date): SpParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: SP_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: weekdayMap[parts.weekday] ?? 0,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Domingo de Páscoa (algoritmo de Computus gregoriano), YYYY-MM-DD. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

function iso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addDays(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function weekdayOf(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Feriados em que a B3 não abre (fixos nacionais + móveis da Páscoa). */
export function isB3Holiday(dateIso: string): boolean {
  const [year, month, day] = dateIso.split('-').map(Number);
  const fixed = new Set([
    '01-01', // Confraternização Universal
    '04-21', // Tiradentes
    '05-01', // Dia do Trabalho
    '09-07', // Independência
    '10-12', // Nossa Senhora Aparecida
    '11-02', // Finados
    '11-15', // Proclamação da República
    '11-20', // Consciência Negra (feriado nacional desde 2024)
    '12-25', // Natal
  ]);
  if (fixed.has(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)) {
    return true;
  }
  const easter = easterSunday(year);
  const movable = new Set([
    addDays(easter, -48), // segunda de Carnaval
    addDays(easter, -47), // terça de Carnaval
    addDays(easter, -2), // Sexta-feira Santa
    addDays(easter, 60), // Corpus Christi
  ]);
  return movable.has(dateIso);
}

/** Dia de pregão: seg–sex e não feriado B3. */
export function isTradingDay(dateIso: string): boolean {
  const wd = weekdayOf(dateIso);
  return wd >= 1 && wd <= 5 && !isB3Holiday(dateIso);
}

/** Último dia de pregão até `dateIso` (inclusive), recuando no máximo 10 dias. */
export function lastTradingDayOnOrBefore(dateIso: string): string {
  let d = dateIso;
  for (let i = 0; i < 10; i++) {
    if (isTradingDay(d)) return d;
    d = addDays(d, -1);
  }
  return d;
}

export function marketStatus(now: Date = new Date()): MarketStatus {
  const sp = spParts(now);
  const minutes = sp.hour * 60 + sp.minute;
  const openMin = 10 * 60;
  const closeMin = 18 * 60;

  if (sp.weekday === 0 || sp.weekday === 6) {
    return {
      isOpen: false,
      reason: 'fim-de-semana',
      message: 'Mercado fechado (fim de semana) — cotações do último fechamento',
      lastTradingDay: lastTradingDayOnOrBefore(sp.date),
    };
  }
  if (isB3Holiday(sp.date)) {
    return {
      isOpen: false,
      reason: 'feriado',
      message: 'Mercado fechado (feriado) — cotações do último fechamento',
      lastTradingDay: lastTradingDayOnOrBefore(addDays(sp.date, -1)),
    };
  }
  if (minutes < openMin) {
    return {
      isOpen: false,
      reason: 'antes-da-abertura',
      message: 'Mercado fechado — abre às 10h; cotações do último fechamento',
      lastTradingDay: lastTradingDayOnOrBefore(addDays(sp.date, -1)),
    };
  }
  if (minutes >= closeMin) {
    return {
      isOpen: false,
      reason: 'apos-fechamento',
      message: 'Mercado fechado — cotações do fechamento de hoje',
      lastTradingDay: sp.date,
    };
  }
  return {
    isOpen: true,
    reason: 'pregao',
    message: 'Mercado aberto (B3) — cotações com atraso',
    lastTradingDay: sp.date,
  };
}

/**
 * Data do snapshot diário a gravar agora: hoje se for dia de pregão;
 * senão o último pregão (o preço salvo é o fechamento dele). Null nunca:
 * sempre há um pregão anterior em ≤10 dias.
 */
export function snapshotDateFor(now: Date = new Date()): string {
  const sp = spParts(now);
  // Antes da abertura em dia de pregão, o preço salvo ainda é o
  // fechamento do pregão anterior — snapshot de hoje só depois das 10h.
  const minutes = sp.hour * 60 + sp.minute;
  if (isTradingDay(sp.date) && minutes >= 10 * 60) return sp.date;
  return lastTradingDayOnOrBefore(addDays(sp.date, -1));
}
