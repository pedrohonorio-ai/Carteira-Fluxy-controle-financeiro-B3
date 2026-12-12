/**
 * Cliente da API brapi.dev (dados de mercado B3) — uso exclusivo no servidor.
 *
 * Por que no servidor e não no navegador:
 * - A chave BRAPI_API_KEY não pode ir para o bundle do cliente (plano gratuito
 *   tem cota mensal compartilhada de 1.000 req/mês e 1 ativo por requisição).
 * - O cache em memória aqui (cotações 20 min, dividendos e indicadores
 *   24 h — fundamentos/proventos mudam no máximo 1×/dia)
 *   evita que cada usuário consuma a cota inteira sozinho. As cotações são
 *   buscadas sob demanda (abertura da carteira, botão ATUALIZAR e a
 *   sincronização de fundo de 6 h do Dashboard) — não há polling: com TTL de
 *   20 min, um ticker popular consome no máximo ~3 req/hora em pregão, o que
 *   cabe no plano gratuito (1.000 req/mês). O plano gratuito da brapi já
 *   atualiza as cotações só a cada 30 min, então TTL menor não traria dado
 *   mais fresco — só gastaria cota.
 *
 * Endpoints usados (docs: https://brapi.dev/docs):
 * - GET /api/quote/{ticker}?modules=defaultKeyStatistics,financialData,summaryProfile
 *   (preço + P/L, P/VP, DY, ROE e setor — funciona sem chave só para
 *   PETR4, MGLU3, VALE3 e ITUB4). O P/L é calculado aqui (preço ÷ trailing
 *   EPS), nunca copiado do priceEarnings da brapi.
 * - GET /api/v2/stocks/dividends?symbols={ticker} (ações: dividendos e JCP)
 * - GET /api/v2/fii/dividends?symbols={ticker} (FIIs: rendimentos)
 * - GET /api/v2/funds/dividends?symbols={ticker} (ETFs e demais fundos)
 * - GET /api/v2/fii/indicators?symbols={ticker} (P/VP e DY de FIIs)
 *
 * Limitações conhecidas (plano gratuito):
 * - Dividendos e indicadores v2 exigem chave mesmo para os 4 tickers sandbox.
 * - Histórico limitado a 3 meses no gratuito: o preço-teto (Bazin, média de
 *   5 anos de dividendos) e o DY de 12 meses calculado a partir do histórico
 *   só ficam disponíveis com plano pago (Startup R$ 99,99/mês em diante).
 *   Nesses casos o campo volta null em vez de número inventado.
 */

import { brapiUsageCounter, getBrapiUsage } from './brapiUsage';
import {
  classifyAssetType,
  type AssetClassification,
} from '../src/lib/ledger/assetType';

const BRAPI_BASE = 'https://brapi.dev/api';

export { getBrapiUsage };

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export interface NormalizedDividend {
  symbol: string;
  amountPerShare: number;
  date: string; // YYYY-MM-DD (data de pagamento)
  dataCom?: string | null;
  dataEx?: string | null;
  type: 'DIVIDEND' | 'JCP' | 'RENDIMENTO';
  status: 'PAID' | 'ANNOUNCED';
}

export interface Indicators {
  pl: number | null; // preço ÷ lucro por ação (trailing EPS); null = "n/d"
  plOutlier: boolean; // P/L > 50: lucro deprimido por eventos pontuais é provável
  fundamentalsAsOf: string | null; // data-base do balanço (YYYY-MM-DD)
  pvp: number | null;
  dy: number | null; // em % (ex.: 8.5 = 8,5% a.a.)
  roe: number | null; // em %
  ceilingPrice: number | null; // preço-teto (Bazin), quando há histórico suficiente
  vacancy: number | null; // vacância do FII em % — null = não avaliado (exige
  // o endpoint /v2/fii/properties, fora do escopo do plano gratuito)
}

export interface Checklist {
  // Critérios por classe de ativo (ver fetchQuoteBundle). null = "não se
  // aplica" ou "não avaliado" — nunca um valor inventado. A governança
  // NÃO faz parte do checklist: a brapi não expõe sinal de governança e
  // participação institucional > 20% era um proxy enganoso (removido na
  // Etapa 3). Tudo é rotulado "indicativo" na interface: ferramenta
  // educativa e de cálculo, não recomendação de investimento.
  isProfitable: boolean | null;
  isLiquid: boolean | null;
  isLowDebt: boolean | null;
  isGrowing: boolean | null;
}

export interface QuoteBundle {
  symbol: string;
  price: number | null;
  longName?: string;
  indicators: Indicators;
  checklist: Checklist;
  /** Carimbo "atualizado em" (ISO) da cotação servida; null sem dado. */
  updatedAt: string | null;
  /** true quando servido de cache vencido (degradação por cota). */
  stale: boolean;
}

// ---------------------------------------------------------------------------
// Cache em memória (por símbolo/endpoint, com TTL)
// ---------------------------------------------------------------------------

const QUOTES_TTL_MS = 20 * 60 * 1000;
// Fundamentos/proventos: TTL diário (follow-up 5). Provento anunciado não
// muda de hora em hora; gastar cota com isso encurta o mês do beta.
const DIVIDENDS_TTL_MS = 24 * 60 * 60 * 1000;
const FII_INDICATORS_TTL_MS = 24 * 60 * 60 * 1000;

interface CacheEntry {
  expiresAt: number;
  fetchedAt: number;
  data: any;
}

const cache = new Map<string, CacheEntry>();

interface CachedResult<T> {
  data: T;
  fetchedAt: number;
  stale: boolean;
}

/**
 * Cache com degradação graciosa: entrada vencida NÃO é apagada — quando a
 * cota mensal está no fim (>= 80%, ver brapiUsage.ts), ela é servida com
 * stale=true e o carimbo original, em vez de gastar requisição nova.
 */
function getCached<T>(key: string): CachedResult<T> | null {
  const entry = cache.get(key);
  if (!entry) return null;
  const fresh = Date.now() <= entry.expiresAt;
  if (fresh) return { data: entry.data as T, fetchedAt: entry.fetchedAt, stale: false };
  if (getBrapiUsage().degraded) {
    return { data: entry.data as T, fetchedAt: entry.fetchedAt, stale: true };
  }
  return null;
}

function setCached(key: string, data: any, ttlMs: number) {
  const now = Date.now();
  cache.set(key, { expiresAt: now + ttlMs, fetchedAt: now, data });
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function brapiToken(): string | undefined {
  return process.env.BRAPI_API_KEY || undefined;
}

async function brapiFetch(path: string): Promise<any | null> {
  // Toda requisição real conta para a cota mensal (alerta aos 60%).
  brapiUsageCounter().record();
  const token = brapiToken();
  try {
    const res = await fetch(`${BRAPI_BASE}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.warn(`brapi ${path} -> HTTP ${res.status}: ${body.slice(0, 200)}`);
      return null;
    }
    return await res.json();
  } catch (e) {
    console.error(`brapi ${path} -> erro de rede:`, e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function toDateOnly(value: string | null | undefined): string | null {
  if (!value) return null;
  // Aceita "2026-10-01T03:00:00.000Z" e "2025-12-01 00:00:00+00"
  return value.slice(0, 10);
}

/**
 * Classificação no servidor: a MESMA cascata do cliente
 * (src/lib/ledger/assetType.ts), nunca "termina em 11 = FII" — units de
 * companhias (TAEE11, KLBN11, SANB11...) são ação, ETF (BOVA11) é ETF e
 * sufixo 3–8 é sempre ação (BBAS3 nunca é FII). Quando o nome longo da
 * brapi está disponível ele decide o sufixo 11 (FII/FIAGRO/ETF/S.A.).
 * Sem sinal confiável volta A_CLASSIFICAR — o servidor não chuta FII.
 */
export function classifyServerAsset(
  symbol: string,
  productName?: string | null,
): AssetClassification {
  return classifyAssetType(symbol, productName);
}

function isFiiClass(c: AssetClassification): boolean {
  return c === 'FII' || c === 'FIAGRO';
}

export type DividendEndpoint = 'stocks' | 'fii' | 'funds';

/**
 * Ordem de endpoints v2 de proventos por classificação:
 * ação/BDR → stocks; FII/FIAGRO → fii (fallback funds); ETF → funds;
 * A_CLASSIFICAR (11 desconhecido, sem nome) → fii, funds e por último
 * stocks (unit fora das listas conhecidas só responde no de ações).
 */
export function dividendEndpointOrder(
  symbol: string,
  productName?: string | null,
): DividendEndpoint[] {
  const c = classifyServerAsset(symbol, productName);
  if (c === 'ACAO' || c === 'BDR') return ['stocks'];
  if (isFiiClass(c)) return ['fii', 'funds'];
  if (c === 'ETF') return ['funds'];
  return ['fii', 'funds', 'stocks'];
}

function mapDividendType(label: string | undefined): NormalizedDividend['type'] {
  const l = (label || '').toUpperCase();
  if (l.includes('JCP') || l.includes('JUROS SOBRE CAPITAL')) return 'JCP';
  if (l.includes('RENDIMENTO') || l.includes('AMORTIZA')) return 'RENDIMENTO';
  return 'DIVIDEND';
}

// ---------------------------------------------------------------------------
// Cotações + indicadores (v1)
// ---------------------------------------------------------------------------

/**
 * Preço utilizável da resposta da brapi: regularMarketPrice; sem ele
 * (FII/direito fora de pregão volta 0/null), o fechamento anterior é
 * cotação real — melhor que preço=custo fingindo lucro zero.
 */
export function pickQuotePrice(quote: any): number | null {
  for (const field of ['regularMarketPrice', 'regularMarketPreviousClose']) {
    const v = quote?.[field];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

/** Mapa com concorrência limitada, preservando a ordem. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

async function fetchQuoteRaw(symbol: string): Promise<CachedResult<any> | null> {
  const key = `quote:${symbol}`;
  const cached = getCached<any>(key);
  if (cached) return cached;
  let data = await brapiFetch(
    `/quote/${encodeURIComponent(symbol)}?modules=defaultKeyStatistics,financialData,summaryProfile`,
  );
  let result = data?.results?.[0] ?? null;
  // Retry sem módulos, até 3 tentativas com pausa crescente: a chamada
  // pesada falha/429 em lote (concorrência 4 × plano gratuito) e
  // tickers como MXRF11/DCRA11 voltavam sem preço — a simples, com
  // respiro, costuma responder.
  for (let attempt = 0; attempt < 3 && (!result || pickQuotePrice(result) == null); attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 700 * attempt));
    data = await brapiFetch(`/quote/${encodeURIComponent(symbol)}`);
    result = data?.results?.[0] ?? result;
  }
  if (!result || pickQuotePrice(result) == null) {
    // Sem preço: NÃO cachear (cachear o vazio prendia o ticker sem
    // cotação por 20 min). Cache vencido COM preço serve stale.
    const stale = cache.get(key);
    if (stale && pickQuotePrice(stale.data) != null) {
      return { data: stale.data, fetchedAt: stale.fetchedAt, stale: true };
    }
    return result ? { data: result, fetchedAt: Date.now(), stale: false } : null;
  }
  setCached(key, result, QUOTES_TTL_MS);
  return { data: result, fetchedAt: Date.now(), stale: false };
}

async function fetchFiiIndicatorsRaw(symbol: string): Promise<any | null> {
  const key = `fii-ind:${symbol}`;
  const cached = getCached<any>(key);
  if (cached) return cached.data;
  const data = await brapiFetch(`/v2/fii/indicators?symbols=${encodeURIComponent(symbol)}`);
  const result = data?.fiis?.[0] ?? null;
  if (result) setCached(key, result, FII_INDICATORS_TTL_MS);
  return result ?? cache.get(key)?.data ?? null;
}

// ---------------------------------------------------------------------------
// Dividendos (v2)
// ---------------------------------------------------------------------------

function normalizeStockDividends(symbol: string, data: any): NormalizedDividend[] {
  const out: NormalizedDividend[] = [];
  const series = data?.results?.[0]?.data;
  if (!series) return out;
  for (const d of series.cashDividends ?? []) {
    const date = toDateOnly(d.paymentDate);
    if (!date || typeof d.rate !== 'number') continue;
    out.push({
      symbol,
      amountPerShare: d.rate,
      date,
      dataCom: toDateOnly(d.lastDatePrior),
      dataEx: toDateOnly(d.exDate),
      type: mapDividendType(d.label),
      status: new Date(date) <= new Date() ? 'PAID' : 'ANNOUNCED',
    });
  }
  return out;
}

function normalizeFundDividends(symbol: string, dividends: any[]): NormalizedDividend[] {
  const out: NormalizedDividend[] = [];
  for (const d of dividends ?? []) {
    const date = toDateOnly(d.paymentDate);
    // rawRate = valor pago por cota, sem ajuste por desdobramento (certo p/ somar renda)
    const rate = typeof d.rawRate === 'number' ? d.rawRate : d.rate;
    if (!date || typeof rate !== 'number') continue;
    out.push({
      symbol,
      amountPerShare: rate,
      date,
      dataCom: toDateOnly(d.lastDatePrior),
      dataEx: toDateOnly(d.exDate),
      type: mapDividendType(d.label),
      status: new Date(date) <= new Date() ? 'PAID' : 'ANNOUNCED',
    });
  }
  return out;
}

export async function fetchDividends(symbol: string): Promise<NormalizedDividend[]> {
  return (await fetchDividendsWithMeta(symbol)).dividends;
}

export async function fetchDividendsWithMeta(
  symbol: string,
): Promise<{ dividends: NormalizedDividend[]; updatedAt: string | null; stale: boolean }> {
  const sym = symbol.toUpperCase().trim();
  const key = `div:${sym}`;
  const cached = getCached<NormalizedDividend[]>(key);
  if (cached) {
    return {
      dividends: cached.data,
      updatedAt: new Date(cached.fetchedAt).toISOString(),
      stale: cached.stale,
    };
  }

  // Janela: 13 meses para trás (para o DY de 12 meses e o preço-teto) e
  // 12 meses para frente (proventos já anunciados). Sem janela, a brapi
  // devolve o histórico inteiro (desde 2001 no caso da PETR4) e cada
  // sincronização gravaria centenas de documentos no Firestore.
  const start = new Date();
  start.setMonth(start.getMonth() - 13);
  const end = new Date();
  end.setFullYear(end.getFullYear() + 1);
  const range = `&startDate=${start.toISOString().slice(0, 10)}&endDate=${end
    .toISOString()
    .slice(0, 10)}`;

  let result: NormalizedDividend[] = [];

  // Endpoint pela classificação (units 11 = ação → stocks; nunca tratar
  // todo 11 como FII). Fallback só quando o anterior volta vazio.
  for (const endpoint of dividendEndpointOrder(sym)) {
    const data = await brapiFetch(
      `/v2/${endpoint}/dividends?symbols=${encodeURIComponent(sym)}${range}`,
    );
    result =
      endpoint === 'stocks'
        ? normalizeStockDividends(sym, data)
        : normalizeFundDividends(sym, data?.dividends);
    if (result.length > 0) break;
  }

  result.sort((a, b) => (a.date < b.date ? 1 : -1));
  setCached(key, result, DIVIDENDS_TTL_MS);
  return { dividends: result, updatedAt: new Date().toISOString(), stale: false };
}

// ---------------------------------------------------------------------------
// Indicadores + checklist
// ---------------------------------------------------------------------------

/**
 * Preço-teto (método de Bazin): média de dividendos dos últimos 12 meses
 * (ideal: 5 anos) dividida por 0,06. Só calcula com pelo menos 6 meses
 * distintos de histórico; no plano gratuito da brapi o histórico é de 3
 * meses, então o campo volta null — nunca inventado.
 */
function computeCeilingPrice(dividends: NormalizedDividend[]): number | null {
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
  const recent = dividends.filter(
    (d) => d.status === 'PAID' && new Date(d.date) >= oneYearAgo,
  );
  const months = new Set(recent.map((d) => d.date.slice(0, 7)));
  if (months.size < 6) return null;
  const sum = recent.reduce((acc, d) => acc + d.amountPerShare, 0);
  return sum / 0.06;
}

function emptyIndicators(): Indicators {
  return {
    pl: null,
    plOutlier: false,
    fundamentalsAsOf: null,
    pvp: null,
    dy: null,
    roe: null,
    ceilingPrice: null,
    vacancy: null,
  };
}

function emptyChecklist(): Checklist {
  return {
    isProfitable: null,
    isLiquid: null,
    isLowDebt: null,
    isGrowing: null,
  };
}

/**
 * P/L = preço ÷ lucro por ação (trailing EPS, últimos 12 meses).
 * Nunca usa o priceEarnings da brapi direto: o campo vem de outra fonte e
 * já divergiu do cálculo (VALE3: brapi 112,50 vs preço ÷ EPS 116,3).
 * EPS ≤ 0 ou ausente → null (a interface mostra "n/d", nunca P/L negativo).
 * P/L > 50 → outlier: lucro provavelmente deprimido por itens não
 * recorrentes — a interface exibe aviso de possível distorção.
 */
function computePl(price: number | null, trailingEps: unknown): { pl: number | null; plOutlier: boolean } {
  if (typeof trailingEps !== 'number' || trailingEps <= 0 || !price || price <= 0) {
    return { pl: null, plOutlier: false };
  }
  const pl = price / trailingEps;
  return { pl, plOutlier: pl > 50 };
}

/**
 * Divergência relativa (%) entre o P/L calculado aqui e o priceEarnings
 * que a brapi devolve. null quando a brapi não informa P/L (ou é 0).
 * A tela mostra SÓ o calculado — o da brapi serve só para este log interno:
 * divergência > 15% indica vintage de EPS diferente ou dado estranho na
 * fonte, e merece investigação (ver Etapa 3: VALE3 116,31 vs 112,50 = 3,4%).
 */
export function plDivergencePct(calculatedPl: number | null, brapiPl: unknown): number | null {
  if (calculatedPl == null || typeof brapiPl !== 'number' || brapiPl === 0) return null;
  return (Math.abs(calculatedPl - brapiPl) / Math.abs(brapiPl)) * 100;
}

/** Registra no log do servidor quando o P/L calculado diverge do da brapi. */
function logPlDivergence(symbol: string, calculatedPl: number | null, brapiPl: unknown): void {
  const pct = plDivergencePct(calculatedPl, brapiPl);
  if (pct != null && pct > 15) {
    console.warn(
      `[P/L divergente] ${symbol}: calculado ${calculatedPl?.toFixed(2)} vs brapi ${typeof brapiPl === 'number' ? brapiPl.toFixed(2) : brapiPl} (${pct.toFixed(1)}% de diferença) — verificar vintage do EPS ou dado da fonte.`,
    );
  }
}

/** Data-base do balanço (fim do trimestre mais recente, YYYY-MM-DD). */
function fundamentalsAsOf(ks: any): string | null {
  const raw = ks?.mostRecentQuarter ?? ks?.lastFiscalYearEnd ?? null;
  if (typeof raw === 'number') return new Date(raw * 1000).toISOString().slice(0, 10);
  if (typeof raw === 'string') return toDateOnly(raw);
  return null;
}

/**
 * Banco/seguradora (setor "Financial Services" no summaryProfile): dívida/PL
 * e liquidez corrente não fazem sentido — o balanço de um banco É dívida
 * (depósitos) e o ativo é crédito. Nesses casos os critérios voltam null
 * ("não se aplica") em vez de um veredito falso.
 */
function isFinancialSector(quote: any): boolean {
  const profile = quote?.summaryProfile ?? {};
  const sector = String(profile.sector ?? '');
  const sectorKey = String(profile.sectorKey ?? '');
  const industry = String(profile.industry ?? '');
  // A brapi devolve o setor em português ("Serviços Financeiros",
  // "Bancos Diversificados") — o Yahoo original é em inglês. Aceitar os dois.
  return (
    sector === 'Financial Services' ||
    sector === 'Serviços Financeiros' ||
    sectorKey === 'servicos-financeiros' ||
    /banc|bank|insurance|segur/i.test(industry)
  );
}

export async function fetchQuoteBundle(symbols: string[]): Promise<QuoteBundle[]> {
  // Concorrência limitada (4): sequencial, 23 ativos × (cotação +
  // dividendos + indicadores) estourava os 60s da função e parte
  // voltava sem cotação. Cache por ticker continua valendo.
  const bundles = await mapWithConcurrency(symbols, 4, async (raw): Promise<QuoteBundle | null> => {
    const symbol = raw.toUpperCase().trim();
    if (!symbol) return null;
    const quoteResult = await fetchQuoteRaw(symbol);
    const quote = quoteResult?.data ?? null;
    const price = pickQuotePrice(quote);

    let indicators = emptyIndicators();
    let checklist = emptyChecklist();

    if (quote) {
      const ks = quote.defaultKeyStatistics ?? {};
      const fd = quote.financialData ?? {};
      // Nome longo da brapi decide o sufixo 11 (unit S.A. × FII/FIAGRO ×
      // ETF); sem nome, valem as listas conhecidas da cascata.
      const classification = classifyServerAsset(
        symbol,
        typeof quote.longName === 'string' ? quote.longName : null,
      );
      if (isFiiClass(classification)) {
        const fii = await fetchFiiIndicatorsRaw(symbol);
        const dy12m = typeof fii?.dividendYield12m === 'number' ? fii.dividendYield12m * 100 : null;
        const dividends = await fetchDividends(symbol).catch(() => [] as NormalizedDividend[]);
        indicators = {
          pl: null, // FII não tem P/L
          plOutlier: false,
          fundamentalsAsOf: toDateOnly(fii?.asOfDate),
          pvp: typeof fii?.priceToNav === 'number' ? fii.priceToNav : null,
          dy: dy12m,
          roe: null, // FII não tem ROE
          ceilingPrice: computeCeilingPrice(dividends),
          vacancy: null, // não avaliado: exige /v2/fii/properties (fora do plano gratuito)
        };
        // Checklist próprio de FII: P/VP, DY e liquidez (nº de cotistas).
        // Vacância ainda não entra (sem fonte) — fica "não avaliado".
        checklist = {
          // Renda: DY de 12 meses positivo
          isProfitable: dy12m != null ? dy12m > 0 : null,
          // Liquidez: fundo com base ampla de cotistas
          isLiquid: typeof fii?.totalInvestors === 'number' ? fii.totalInvestors > 100000 : null,
          // FII não tem alavancagem corporativa comparável à de ações
          isLowDebt: null,
          // Crescimento: retorno mensal positivo
          isGrowing: typeof fii?.monthlyReturn === 'number' ? fii.monthlyReturn > 0 : null,
        };
      } else {
        const dyFromYield =
          typeof ks.yield === 'number' ? ks.yield * 100 : null;
        const dividends = await fetchDividends(symbol).catch(() => [] as NormalizedDividend[]);
        const dyFromHistory = (() => {
          const oneYearAgo = new Date();
          oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
          const paid = dividends.filter(
            (d) => d.status === 'PAID' && new Date(d.date) >= oneYearAgo,
          );
          if (paid.length === 0 || !price) return null;
          const sum = paid.reduce((acc, d) => acc + d.amountPerShare, 0);
          return (sum / price) * 100;
        })();
        const { pl, plOutlier } = computePl(price, ks.trailingEps);
        logPlDivergence(symbol, pl, ks.priceEarnings);
        const financial = isFinancialSector(quote);
        indicators = {
          pl,
          plOutlier,
          fundamentalsAsOf: fundamentalsAsOf(ks),
          pvp: typeof ks.priceToBook === 'number' ? ks.priceToBook : null,
          dy: dyFromYield ?? dyFromHistory,
          roe: typeof fd.returnOnEquity === 'number' ? fd.returnOnEquity * 100 : null,
          ceilingPrice: computeCeilingPrice(dividends),
          vacancy: null, // não se aplica a ações
        };
        checklist = {
          isProfitable: typeof fd.profitMargins === 'number' ? fd.profitMargins > 0 : null,
          // Liquidez corrente não faz sentido para bancos/seguradoras
          isLiquid: financial
            ? null
            : typeof fd.currentRatio === 'number'
              ? fd.currentRatio >= 1
              : (quote.regularMarketVolume ?? 0) > 1000000,
          // Dívida/PL não faz sentido para bancos/seguradoras
          isLowDebt: financial
            ? null
            : typeof fd.debtToEquity === 'number'
              ? fd.debtToEquity < 1
              : null,
          isGrowing: (fd.earningsGrowth ?? 0) > 0 || (fd.revenueGrowth ?? 0) > 0,
        };
      }
    }

    return {
      symbol,
      price,
      longName: quote?.longName,
      indicators,
      checklist,
      updatedAt: quoteResult ? new Date(quoteResult.fetchedAt).toISOString() : null,
      stale: quoteResult?.stale ?? false,
    };
  });
  return bundles.filter((b): b is QuoteBundle => b != null);
}

/** Tamanho do lote de tickers por chamada interna de cotações. */
export const QUOTE_BATCH_SIZE = 20;

/** Normaliza (maiúsculas, sem vazios) e deduplica preservando a ordem. */
export function normalizeSymbols(symbols: string[]): string[] {
  return [
    ...new Set(
      symbols
        .filter((s) => typeof s === 'string')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
}

/**
 * Divide em lotes consecutivos de `size` (último pode ser menor).
 * Tamanho inválido (0/negativo/NaN) cai no padrão — size 0 travava o
 * laço para sempre e nenhum ticker era cotado.
 */
export function chunkSymbols(symbols: string[], size: number = QUOTE_BATCH_SIZE): string[][] {
  const batchSize =
    Number.isFinite(size) && size >= 1 ? Math.floor(size) : QUOTE_BATCH_SIZE;
  const chunks: string[][] = [];
  for (let i = 0; i < symbols.length; i += batchSize) {
    chunks.push(symbols.slice(i, i + batchSize));
  }
  return chunks;
}

/**
 * Cotações de N tickers em lotes sequenciais de 20 — SEM teto de 20 no
 * total (carteira de 26+ ativos era cortada pelo slice(0, 20) da rota).
 * Sequencial de propósito: o plano gratuito da brapi aceita 1 requisição
 * simultânea e o cache/rate-limit existentes continuam valendo por
 * ticker. A ordem da resposta segue a ordem pedida.
 */
export async function fetchQuoteBundlesInBatches(
  symbols: string[],
  fetchBatch: (batch: string[]) => Promise<QuoteBundle[]> = fetchQuoteBundle,
  batchSize: number = QUOTE_BATCH_SIZE,
): Promise<QuoteBundle[]> {
  const out: QuoteBundle[] = [];
  for (const batch of chunkSymbols(normalizeSymbols(symbols), batchSize)) {
    out.push(...(await fetchBatch(batch)));
  }
  return out;
}
