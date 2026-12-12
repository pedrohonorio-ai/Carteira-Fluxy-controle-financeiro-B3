/**
 * Benchmark CDI/IPCA via séries públicas do Banco Central (SGS) —
 * Onda A, rodada 4. Funções puras de parsing/acumulação (o fetch com
 * cache fica no servidor, server/benchmark.ts).
 *
 * Séries:
 *  - CDI diário: SGS 12, % ao dia por dia útil. Acumulação exata no
 *    período: ∏(1 + taxa_dia/100) − 1 para from < dia ≤ to.
 *  - IPCA mensal: SGS 433, variação % do mês de referência (data
 *    01/MM/AAAA). Acumulação por meses de referência inteiros: entram
 *    os meses de `from` até `to` que já foram publicados. O mês
 *    corrente/último mês pode ainda não ter sido divulgado — a tela
 *    rotula o último mês incluído em vez de fingir cobertura total.
 *
 * IBOV fica fora de propósito (consumiria cota da brapi).
 */

import { daysBetween, isIsoDate, MIN_DAYS_TO_ANNUALIZE } from './performance';

export const SGS_CDI_DAILY = 12;
export const SGS_IPCA_MONTHLY = 433;

export interface SeriesPoint {
  date: string; // YYYY-MM-DD
  valuePct: number; // % no dia (CDI) ou % no mês (IPCA)
}

/** Converte a resposta crua do SGS ([{data:'dd/mm/aaaa', valor:'0.05'}]). */
export function parseSgsPoints(raw: unknown): SeriesPoint[] {
  if (!Array.isArray(raw)) return [];
  const points: SeriesPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { data, valor } = item as Record<string, unknown>;
    if (typeof data !== 'string') continue;
    const m = data.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!m) continue;
    const date = `${m[3]}-${m[2]}-${m[1]}`;
    const valuePct = typeof valor === 'string' ? Number(valor.replace(',', '.')) : Number(valor);
    if (!isIsoDate(date) || !Number.isFinite(valuePct)) continue;
    points.push({ date, valuePct });
  }
  return points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export interface AccumulatedBenchmark {
  accumulatedPct: number;
  pointsUsed: number;
  firstDate: string;
  lastDate: string;
}

/**
 * Acumula a série no período [from, to].
 *  - daily (CDI): dias úteis com from < dia ≤ to (o dia do aporte não
 *    rende; rende a partir do dia útil seguinte).
 *  - monthly (IPCA): meses de referência de from..to já publicados
 *    (data 01/MM entre o 1º do mês de `from` e `to`).
 * Null quando não há ponto no período (fonte sem dado ≠ 0%).
 */
export function accumulateBenchmark(
  points: SeriesPoint[],
  from: string,
  to: string,
  mode: 'daily' | 'monthly',
): AccumulatedBenchmark | null {
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) return null;
  const monthStart = `${from.slice(0, 7)}-01`;
  const used = points.filter((p) =>
    mode === 'daily' ? p.date > from && p.date <= to : p.date >= monthStart && p.date <= to,
  );
  if (used.length === 0) return null;
  const factor = used.reduce((acc, p) => acc * (1 + p.valuePct / 100), 1);
  return {
    accumulatedPct: (factor - 1) * 100,
    pointsUsed: used.length,
    firstDate: used[0].date,
    lastDate: used[used.length - 1].date,
  };
}

/**
 * Anualiza um acumulado do período p/ comparar com o XIRR (actual/365).
 * Período curto (< 30 dias) devolve null — mesma regra da carteira.
 */
export function annualizePct(accumulatedPct: number, from: string, to: string): number | null {
  const days = daysBetween(from, to);
  if (days < MIN_DAYS_TO_ANNUALIZE) return null;
  const factor = 1 + accumulatedPct / 100;
  if (factor <= 0) return null;
  return (Math.pow(factor, 365 / days) - 1) * 100;
}

/** Uma perna do benchmark como o servidor devolve e a tela mostra. */
export interface BenchmarkLeg {
  accumulatedPct: number;
  annualizedPct: number | null;
  firstDate: string;
  lastDate: string;
  pointsUsed: number;
  /** Origem rotulada, ex.: 'Banco Central (SGS 12)'. */
  source: string;
  /** Quando o servidor buscou na fonte (ISO). */
  updatedAt: string;
  /** true = fonte falhou e este é o último dado bom em cache. */
  stale: boolean;
}

export interface BenchmarkResponse {
  from: string;
  to: string;
  /** Preenchido se `from` foi cortado p/ a janela de 10 anos do SGS. */
  clampedFrom?: string;
  cdi: BenchmarkLeg | null;
  ipca: BenchmarkLeg | null;
}
