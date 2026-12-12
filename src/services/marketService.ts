import { auth } from "../firebase";
import { Asset, Dividend } from "../types";
import type { BenchmarkResponse } from "../lib/ledger/benchmark";

/**
 * marketService — dados reais de mercado via brapi.dev, através do proxy
 * no servidor (/api/market/*). Substitui os preços, dividendos e indicadores
 * que antes vinham do Gemini (que "adivinhava" os valores) e da raspagem do
 * Yahoo Finance.
 *
 * Login obrigatório: os endpoints do proxy exigem o ID token do Firebase
 * (requireAuth) e têm rate limit por usuário — sem ele, qualquer anônimo
 * esgotaria a cota da brapi. Sem usuário logado, as funções devolvem []
 * e a tela mantém os últimos dados salvos.
 *
 * O Gemini continua responsável só por: insights, relatórios, análise de
 * dividendos, importação de extrato B3, busca de ativos e verificação de
 * transações — agora via endpoint do servidor /api/ai (ver geminiService.ts).
 *
 * Sem BRAPI_API_KEY no servidor, só PETR4, MGLU3, VALE3 e ITUB4 respondem
 * (sandbox da brapi) e dividendos/indicadores v2 não respondem: as funções
 * abaixo devolvem [] nesses casos e a tela mantém os últimos dados salvos.
 */

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return {};
  try {
    const token = await user.getIdToken();
    return { Authorization: `Bearer ${token}` };
  } catch (e) {
    console.warn('Não foi possível obter o ID token para /api/market:', e);
    return {};
  }
}

interface QuoteResponse {
  symbol: string;
  price: number | null;
  longName?: string;
  /** Carimbo do servidor: quando a cotação foi buscada na brapi (ISO). */
  updatedAt?: string | null;
  /** true = cache vencido servido por degradação de cota/falha da fonte. */
  stale?: boolean;
  indicators: {
    pl: number | null;
    plOutlier: boolean;
    fundamentalsAsOf: string | null;
    pvp: number | null;
    dy: number | null;
    roe: number | null;
    ceilingPrice: number | null;
    vacancy: number | null;
  };
  checklist: {
    isProfitable: boolean | null;
    isLiquid: boolean | null;
    isLowDebt: boolean | null;
    isGrowing: boolean | null;
  };
}

// Preços e indicadores pediam as MESMAS cotações em duas chamadas
// seguidas (2×23 tickers) — cache curto por conjunto de símbolos.
const quotesCache = new Map<string, { at: number; data: QuoteResponse[] }>();
const QUOTES_CLIENT_TTL_MS = 60_000;

async function fetchQuotes(assets: Asset[], force = false): Promise<QuoteResponse[]> {
  if (assets.length === 0) return [];
  const symbols = [...new Set(assets.map((a) => a.symbol.toUpperCase()))].join(",");
  const cached = quotesCache.get(symbols);
  if (!force && cached && Date.now() - cached.at < QUOTES_CLIENT_TTL_MS) return cached.data;
  try {
    const res = await fetch(`/api/market/quotes?symbols=${encodeURIComponent(symbols)}`, {
      headers: await authHeaders(),
    });
    if (!res.ok) {
      console.warn(`market/quotes falhou (HTTP ${res.status}) — mantendo dados salvos.`);
      return [];
    }
    const data = (await res.json()) as QuoteResponse[];
    if (data.length > 0) quotesCache.set(symbols, { at: Date.now(), data });
    return data;
  } catch (error) {
    console.error("Erro ao buscar cotações:", error);
    return [];
  }
}

export const marketService = {
  /** Preço atual de cada ativo (brapi.dev). */
  async fetchCurrentPrices(assets: Asset[]): Promise<{ symbol: string; price: number; updatedAt?: string | null }[]> {
    return (await this.fetchPricesWithMeta(assets)).prices;
  },

  /**
   * Preços + carimbo de atualização do servidor. O `updatedAt` é o
   * instante em que a cotação foi buscada na brapi (cache de 20 min no
   * servidor) — é ele que a tela mostra como "atualizado às HH:MM",
   * nunca o relógio local fingindo dado fresco. `stale` = algum preço
   * veio de cache vencido (cota no fim ou fonte fora do ar).
   */
  async fetchPricesWithMeta(assets: Asset[]): Promise<{
    prices: { symbol: string; price: number; updatedAt?: string | null }[];
    /** Pedidos que a fonte não cotou (só quando a chamada respondeu). */
    missingSymbols: string[];
    updatedAt: string | null;
    stale: boolean;
  }> {
    let quotes = await fetchQuotes(assets);
    // Retry dos que faltaram (MXRF11/DCRA11 voltavam sem preço em lote
    // por 429/timeout da fonte): 1 nova tentativa só deles, após pausa,
    // furando o cache do cliente. Quem continuar faltando fica
    // quoteMissing com a última cotação salva rotulada.
    const pricedOnce = new Set(
      quotes.filter((q) => typeof q.price === "number" && (q.price as number) > 0)
        .map((q) => q.symbol.toUpperCase()),
    );
    const missingAssets = assets.filter((a) => !pricedOnce.has(a.symbol.toUpperCase()));
    if (quotes.length > 0 && missingAssets.length > 0 && missingAssets.length < assets.length) {
      await new Promise((r) => setTimeout(r, 1200));
      const retry = await fetchQuotes(missingAssets, true).catch(() => [] as QuoteResponse[]);
      const bySymbol = new Map(quotes.map((q) => [q.symbol.toUpperCase(), q]));
      for (const q of retry) {
        const prev = bySymbol.get(q.symbol.toUpperCase());
        if (!prev || (typeof q.price === "number" && (q.price as number) > 0)) {
          bySymbol.set(q.symbol.toUpperCase(), q);
        }
      }
      quotes = [...bySymbol.values()];
    }
    const prices = quotes
      .filter((q) => typeof q.price === "number" && (q.price as number) > 0)
      .map((q) => ({ symbol: q.symbol, price: q.price as number, updatedAt: q.updatedAt ?? null }));
    const priced = new Set(prices.map((p) => p.symbol.toUpperCase()));
    const missingSymbols =
      quotes.length === 0
        ? []
        : [...new Set(assets.map((a) => a.symbol.toUpperCase()))].filter(
            (sym) => !priced.has(sym),
          );
    const stamps = quotes
      .map((q) => q.updatedAt)
      .filter((s): s is string => typeof s === "string" && s.length > 0)
      .sort();
    return {
      prices,
      missingSymbols,
      updatedAt: stamps.length > 0 ? stamps[stamps.length - 1] : null,
      stale: quotes.some((q) => q.stale === true),
    };
  },

  /** P/L, P/VP, DY, ROE, preço-teto e checklist de qualidade (brapi.dev). */
  async fetchAssetIndicators(
    assets: Asset[],
  ): Promise<{ symbol: string; indicators: QuoteResponse["indicators"]; checklist: QuoteResponse["checklist"] }[]> {
    const quotes = await fetchQuotes(assets);
    return quotes.map((q) => ({
      symbol: q.symbol,
      indicators: q.indicators,
      checklist: q.checklist,
    }));
  },

  /**
   * Dividendos de um ativo (pagos + anunciados), já no formato do app.
   * Substitui o antigo fetchDividendsFromAPI (Finnhub → Yahoo → Gemini).
   */
  async fetchDividends(symbol: string): Promise<Partial<Dividend>[]> {
    if (!symbol) return [];
    try {
      const res = await fetch(
        `/api/market/dividends?symbol=${encodeURIComponent(symbol.toUpperCase())}`,
        { headers: await authHeaders() },
      );
      if (!res.ok) {
        console.warn(`market/dividends falhou para ${symbol} (HTTP ${res.status}).`);
        return [];
      }
      return (await res.json()) as Partial<Dividend>[];
    } catch (error) {
      console.error(`Erro ao buscar dividendos de ${symbol}:`, error);
      return [];
    }
  },

  /**
   * Dividendos (pagos + anunciados) de todos os ativos da carteira.
   * Substitui o antigo predictDividends do Gemini: em vez de prever com IA,
   * traz os proventos declarados pela brapi — inclusive os já anunciados
   * com pagamento futuro, que alimentam a projeção de dividendos.
   */
  async fetchDividendsForAssets(assets: Asset[]): Promise<Partial<Dividend>[]> {
    if (assets.length === 0) return [];
    const results = await Promise.all(
      assets.map((a) => this.fetchDividends(a.symbol).catch(() => [] as Partial<Dividend>[])),
    );
    return results.flat();
  },

  /**
   * CDI/IPCA acumulados no período (Banco Central SGS, via servidor com
   * cache de 24 h). Null quando a fonte está fora do ar sem cache — a
   * tela mostra aviso e mantém a rentabilidade da carteira, sem
   * inventar benchmark.
   */
  async fetchBenchmarks(from: string, to: string): Promise<BenchmarkResponse | null> {
    try {
      const res = await fetch(
        `/api/market/benchmarks?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        { headers: await authHeaders() },
      );
      if (!res.ok) {
        console.warn(`market/benchmarks falhou (HTTP ${res.status}).`);
        return null;
      }
      return (await res.json()) as BenchmarkResponse;
    } catch (error) {
      console.error("Erro ao buscar CDI/IPCA:", error);
      return null;
    }
  },
};
