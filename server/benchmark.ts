import type { Request, Response } from "express";
import {
  accumulateBenchmark,
  annualizePct,
  parseSgsPoints,
  SGS_CDI_DAILY,
  SGS_IPCA_MONTHLY,
  type BenchmarkLeg,
  type BenchmarkResponse,
  type SeriesPoint,
} from "../src/lib/ledger/benchmark";
import { daysBetween, isIsoDate } from "../src/lib/ledger/performance";

/**
 * Benchmark CDI/IPCA (Onda A, rodada 4) — séries públicas gratuitas do
 * Banco Central (SGS), buscadas no servidor com cache longo:
 *  - CDI diário (SGS 12) e IPCA mensal (SGS 433) mudam 1×/dia útil e
 *    1×/mês: TTL de 24 h por (série, período) é folgado e educado.
 *  - Se a fonte falhar, serve o último dado bom do cache com
 *    stale: true (a tela rotula "desatualizado"); sem cache, a perna
 *    volta null e a tela mostra aviso — NUNCA inventa número.
 *  - O SGS aceita no máximo 10 anos por consulta em série diária:
 *    `from` mais antigo é cortado e o corte é declarado na resposta.
 *
 * Rota: GET /api/market/benchmarks?from=YYYY-MM-DD&to=YYYY-MM-DD
 * (login + rate limit, como o resto de /api/market/*).
 */

const SGS_BASE = "https://api.bcb.gov.br/dados/serie/bcdata.sgs";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_RANGE_DAYS = 3652; // ~10 anos, janela máxima do SGS p/ série diária

interface CacheEntry {
  points: SeriesPoint[];
  fetchedAt: number;
}

export type BenchmarkFetch = (url: string) => Promise<unknown>;

async function defaultFetch(url: string): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`SGS respondeu HTTP ${res.status}`);
  return res.json();
}

function toSgsDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Início da janela BUSCADA no SGS (≠ início do período acumulado).
 * IPCA mensal é datado no dia 1º do mês de referência: buscar desde
 * `from` (ex.: 15/11) excluía o ponto 01/11 e o 1º mês do período
 * sumia da acumulação. Por isso a série mensal é buscada desde o
 * dia 1º do mês de `from`; quem filtra o período é
 * accumulateBenchmark (mês de `from` em diante, nada antes).
 * CDI diário busca desde `from` (acumulação usa from < dia ≤ to).
 */
export function benchmarkFetchFrom(from: string, mode: "daily" | "monthly"): string {
  return mode === "monthly" ? `${from.slice(0, 7)}-01` : from;
}

export class BenchmarkService {
  private cache = new Map<string, CacheEntry>();
  private fetchJson: BenchmarkFetch;
  private now: () => number;

  constructor(deps: { fetchJson?: BenchmarkFetch; now?: () => number } = {}) {
    this.fetchJson = deps.fetchJson ?? defaultFetch;
    this.now = deps.now ?? Date.now;
  }

  private async seriesPoints(
    code: number,
    from: string,
    to: string,
  ): Promise<{ points: SeriesPoint[]; updatedAt: string; stale: boolean }> {
    const key = `${code}:${from}:${to}`;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return {
        points: cached.points,
        updatedAt: new Date(cached.fetchedAt).toISOString(),
        stale: false,
      };
    }
    const urlFor = (start: string) =>
      `${SGS_BASE}.${code}/dados?formato=json` +
      `&dataInicial=${toSgsDate(start)}&dataFinal=${toSgsDate(to)}`;
    try {
      let raw: unknown;
      try {
        raw = await this.fetchJson(urlFor(from));
      } catch {
        // A fonte (ou um proxy no caminho) às vezes responde 304 p/ um
        // URL exato já visto; repetir com dataInicial −1 dia contorna
        // sem mudar o resultado (a acumulação filtra o período).
        const dayBefore = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000)
          .toISOString()
          .slice(0, 10);
        raw = await this.fetchJson(urlFor(dayBefore));
      }
      const points = parseSgsPoints(raw);
      if (points.length === 0) throw new Error("SGS devolveu série vazia");
      const fetchedAt = this.now();
      this.cache.set(key, { points, fetchedAt });
      return { points, updatedAt: new Date(fetchedAt).toISOString(), stale: false };
    } catch (e) {
      if (cached) {
        console.warn(`benchmark SGS ${code}: fonte falhou, servindo cache vencido:`, e);
        return {
          points: cached.points,
          updatedAt: new Date(cached.fetchedAt).toISOString(),
          stale: true,
        };
      }
      throw e;
    }
  }

  private async leg(
    code: number,
    mode: "daily" | "monthly",
    source: string,
    from: string,
    to: string,
  ): Promise<BenchmarkLeg | null> {
    try {
      const { points, updatedAt, stale } = await this.seriesPoints(
        code,
        benchmarkFetchFrom(from, mode),
        to,
      );
      const acc = accumulateBenchmark(points, from, to, mode);
      if (!acc) return null;
      // IPCA: anualiza sobre os meses efetivamente publicados (o último
      // mês de referência pode estar 1–2 meses atrás de `to`); CDI é
      // diário e anualiza sobre o período inteiro.
      const annualizeTo =
        mode === "monthly"
          ? new Date(
              Date.UTC(
                Number(acc.lastDate.slice(0, 4)),
                Number(acc.lastDate.slice(5, 7)),
                1,
              ),
            )
              .toISOString()
              .slice(0, 10)
          : to;
      const annualizeFrom = mode === "monthly" ? acc.firstDate : from;
      return {
        accumulatedPct: acc.accumulatedPct,
        annualizedPct: annualizePct(acc.accumulatedPct, annualizeFrom, annualizeTo),
        firstDate: acc.firstDate,
        lastDate: acc.lastDate,
        pointsUsed: acc.pointsUsed,
        source,
        updatedAt,
        stale,
      };
    } catch (e) {
      console.warn(`benchmark SGS ${code} indisponível:`, e);
      return null;
    }
  }

  async benchmarks(from: string, to: string): Promise<BenchmarkResponse> {
    let effectiveFrom = from;
    let clampedFrom: string | undefined;
    if (daysBetween(from, to) > MAX_RANGE_DAYS) {
      const cut = new Date(Date.parse(`${to}T00:00:00Z`) - MAX_RANGE_DAYS * 86_400_000);
      effectiveFrom = cut.toISOString().slice(0, 10);
      clampedFrom = effectiveFrom;
    }
    const [cdi, ipca] = await Promise.all([
      this.leg(SGS_CDI_DAILY, "daily", "Banco Central (SGS 12 · CDI diário)", effectiveFrom, to),
      this.leg(SGS_IPCA_MONTHLY, "monthly", "Banco Central (SGS 433 · IPCA mensal)", effectiveFrom, to),
    ]);
    return {
      from: effectiveFrom,
      to,
      ...(clampedFrom ? { clampedFrom } : {}),
      cdi,
      ipca,
    };
  }
}

const service = new BenchmarkService();

export async function benchmarksHandler(req: Request, res: Response) {
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
    return res
      .status(400)
      .json({ error: "Informe from e to em YYYY-MM-DD, com from ≤ to." });
  }
  const result = await service.benchmarks(from, to);
  if (!result.cdi && !result.ipca) {
    // Fonte fora do ar e sem cache: erro claro p/ a tela degradar com
    // aviso, em vez de mostrar 0% como se fosse dado.
    return res.status(502).json({
      error: "Não foi possível consultar o Banco Central (CDI/IPCA) agora.",
    });
  }
  return res.json(result);
}
