/**
 * Endpoint de IA do servidor — POST /api/ai.
 *
 * Por que no servidor e não no cliente: a GEMINI_API_KEY estava sendo injetada
 * no bundle do JavaScript (vite.config.ts) — chave pública, qualquer um
 * extraía e gastava a cota. Agora a chave fica só no servidor (variável de
 * ambiente) e o cliente chama este endpoint.
 *
 * Segurança (em ordem):
 * 1. requireAuth (server.ts): só usuário logado, ID token verificado.
 * 2. aiRateLimit: 10 req/min por usuário.
 * 3. Premium: insights/relatórios/análises de IA são recurso Premium — o
 *    flag é lido do Firestore com o token do próprio usuário (server/auth.ts),
 *    nunca confiado no que o cliente envia. O flag no perfil é a fonte
 *    LEGADA: o desenho novo lê o direito da visão derivada
 *    `entitlements/{uid}`, recalculada a partir do registro de compras
 *    (ver docs/entitlements.md) — a migração troca esta leitura quando o
 *    webhook existir; até lá, leitura dupla com log, sem mudar o comportamento.
 *    EXCEÇÃO (rodada 6): `monthlySummary` (resumo mensal) é liberado para
 *    todos no beta, com cota de 1 geração por usuário/mês (contador em
 *    memória + cache no perfil do cliente); perguntas/análises seguem Premium.
 * 4. Sem GEMINI_API_KEY configurada, o endpoint devolve 503 com erro claro
 *    e o app continua funcionando (as funções de IA devolvem o fallback).
 *
 * As respostas da IA são ferramenta educativa: nenhum prompt pede ou permite
 * recomendação de compra/venda de ativos (risco CVM).
 */

import { GoogleGenAI, Type } from '@google/genai';
import type { Response } from 'express';
import { isPremiumUser, type AuthedRequest } from './auth';
import { hasActiveEntitlement } from './entitlements';
import { detectRecommendation } from '../src/lib/ledger/monthlySummary';

const NO_RECOMMENDATION =
  ' Não recomende compra, venda ou manutenção de nenhum ativo, não sugira alocação ou rebalanceamento, não faça previsão de preço ou de proventos, não dê preço-alvo e não diga que algo é oportunidade: apresente apenas informação educativa e fatos publicados.';

/**
 * Símbolos vindos do cliente entram interpolados no prompt: só passa
 * ticker no formato B3 (4 letras + 1–2 dígitos, fracionário F opcional).
 * Qualquer outra coisa (texto livre = tentativa de injeção no prompt)
 * é descartada. Teto de 100 ativos por chamada (custo do Gemini).
 */
const SYMBOL_RE = /^[A-Z]{4}\d{1,2}F?$/;
export function sanitizeSymbols(assets: unknown): string[] {
  if (!Array.isArray(assets)) return [];
  const out: string[] = [];
  for (const a of assets) {
    const raw =
      typeof a === 'string' ? a : (a as { symbol?: unknown })?.symbol;
    const sym = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (SYMBOL_RE.test(sym) && !out.includes(sym)) out.push(sym);
    if (out.length >= 100) break;
  }
  return out;
}

const finite = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;

/**
 * Pós-checagem CVM de texto livre da IA (mesma trava do resumo mensal):
 * se o texto recomendar/prever, ele NÃO vai para o usuário — volta o
 * fallback factual. Vale para insights, auditoria e dividendos, que
 * antes só tinham a instrução no prompt, sem trava de saída.
 */
export function guardAiText(text: string, fallback: string): string {
  if (!text.trim()) return 'Não foi possível gerar no momento.';
  const flagged = detectRecommendation(text);
  if (flagged) {
    console.warn(`texto de IA descartado pela pós-checagem CVM (padrão: ${flagged})`);
    return fallback;
  }
  return text;
}

/**
 * Mês do resumo mensal: só o mês corrente ou o anterior (America/
 * Sao_Paulo — o cliente pede o mês fechado anterior). Sem esta trava,
 * variar o campo `month` furava a cota de 1 geração/mês e virava
 * Gemini grátis ilimitado para qualquer conta logada.
 */
export function isAllowedSummaryMonth(month: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((x) => x.type === 'year')?.value);
  const mon = Number(parts.find((x) => x.type === 'month')?.value);
  const current = `${year}-${String(mon).padStart(2, '0')}`;
  const prevDate = new Date(Date.UTC(year, mon - 2, 1));
  const previous = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;
  return month === current || month === previous;
}

const BATCH_SIZE = 5;

function getAi(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  return new GoogleGenAI({ apiKey: key });
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    const isInternalError =
      error?.status === 'INTERNAL' ||
      error?.code === 500 ||
      error?.message?.includes('INTERNAL') ||
      error?.message?.includes('Internal error');
    if (retries > 0 && isInternalError) {
      console.warn(`Gemini Internal Error. Retrying... (${retries} left)`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return withRetry(fn, retries - 1);
    }
    throw error;
  }
}

type AssetInput = { symbol: string; quantity: number; averagePrice: number };
type TransactionInput = { symbol: string; type: string; quantity: number; price: number; date: string };
type DividendInput = { symbol: string; amount: number; date: string; type: string };

/** Ações liberadas sem Premium (beta). Todo o resto segue Premium. */
const FREE_ACTIONS = new Set(['monthlySummary']);

/**
 * Cota do resumo mensal: 1 geração por usuário/mês. Contador em memória
 * (zera em restart e multiplica por instância — aceitável no beta, igual
 * aos rate limits; a trava principal é o cache do mês no perfil, que o
 * cliente consulta antes de chamar). Chave: `${uid}:${month}`.
 */
const summaryQuota = new Map<string, number>();

const handlers: Record<
  string,
  (ai: GoogleGenAI, payload: any, uid: string) => Promise<unknown>
> = {
  async fetchAssetReports(ai, payload) {
    const tickers = sanitizeSymbols(payload?.assets);
    if (tickers.length === 0) return [];
    const results: unknown[] = [];
    for (let i = 0; i < tickers.length; i += BATCH_SIZE) {
      const batch = tickers.slice(i, i + BATCH_SIZE);
      const symbols = batch.join(', ');
      const prompt = `Busque e resuma as informações mais recentes (hoje) dos relatórios de gestores e fatos relevantes para os seguintes ativos da B3: ${symbols}.
      Para cada ativo, forneça um resumo conciso do sentimento do gestor ou do mercado, o sentimento geral (BULLISH, NEUTRAL, BEARISH) e a fonte da informação.${NO_RECOMMENDATION}
      Retorne um array JSON de objetos com 'symbol', 'summary', 'sentiment', 'source' e 'date' (ISO string).`;
      try {
        const batchResults = await withRetry(async () => {
          const response = await ai.models.generateContent({
            model: 'gemini-3-flash-preview',
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    symbol: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    sentiment: { type: Type.STRING, enum: ['BULLISH', 'NEUTRAL', 'BEARISH'] },
                    source: { type: Type.STRING },
                    date: { type: Type.STRING },
                  },
                  required: ['symbol', 'summary', 'sentiment', 'source', 'date'],
                },
              },
            },
          });
          const text = response.text;
          return text ? JSON.parse(text) : [];
        });
        // Pós-checagem CVM: resumo que recomenda não é repassado (o
        // relatório de gestor citado pode trazer recomendação dele).
        for (const item of batchResults as Array<Record<string, unknown>>) {
          if (typeof item?.summary === 'string' && detectRecommendation(item.summary)) {
            console.warn('relatório de ativo omitido pela pós-checagem CVM.');
            item.summary =
              'Resumo omitido pela trava de conformidade do Fluxy (o texto continha recomendação). Consulte a fonte oficial do fundo/empresa.';
            item.sentiment = 'NEUTRAL';
          }
        }
        results.push(...batchResults);
      } catch (error: any) {
        console.error(`Gemini Error (Reports Batch ${i / BATCH_SIZE + 1}):`, error);
        if (error?.message === 'QUOTA_EXCEEDED') throw error;
      }
    }
    return results;
  },

  async getMarketInsights(ai, payload) {
    const tickers = sanitizeSymbols(payload?.assets);
    if (tickers.length === 0) return 'Adicione ativos à sua carteira para ver insights.';
    const symbols = tickers.join(', ');
    const prompt = `Resuma fatos publicados HOJE (notícias e relatórios de gestores) sobre estes ativos da B3: ${symbols}.
    Em no máximo 2 frases, relate apenas fatos relevantes já publicados que envolvam esses ativos, citando a fonte quando possível. Não diga o que o investidor deve fazer ou observar.${NO_RECOMMENDATION}`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: { tools: [{ googleSearch: {} }] },
        });
      });
      return guardAiText(
        response.text ?? '',
        'Insight omitido pela trava de conformidade do Fluxy (o texto continha recomendação ou previsão).',
      );
    } catch (error: any) {
      console.error('Gemini Error (Insights):', error);
      if (error?.message?.includes('RESOURCE_EXHAUSTED') || error?.status === 'RESOURCE_EXHAUSTED') {
        throw new Error('QUOTA_EXCEEDED');
      }
      return 'Erro ao conectar com o analista IA.';
    }
  },

  async parseB3Statement(ai, payload) {
    const input = payload?.input as string | { data: string; mimeType: string } | undefined;
    if (!input) return { assets: [], transactions: [], dividends: [] };
    const isImage = typeof input !== 'string';
    const prompt = `Analise o seguinte ${isImage ? 'imagem (print/foto)' : 'texto'} que representa um extrato, posição ou movimentação da Área do Investidor B3:
    ${isImage ? 'A imagem contém dados de investimentos.' : `"${input}"`}

    INSTRUÇÕES CRÍTICAS:
    1. Extraia TODOS os ativos listados. Procure por códigos de 4 letras seguidos de um número (ex: PETR4, VALE3, HGLG11, IVVB11, MXRF11).
    2. Identifique a quantidade total de cada ativo.
    3. Identifique o preço médio ou preço de aquisição se disponível. Se for uma tabela de "Posição", o "Preço Médio" é o que importa.
    4. Procure por tabelas de "Movimentações" e extraia cada compra (C) ou venda (V).
    5. Se encontrar uma tabela de "Posição", trate como o estado atual da carteira.
    6. Converta datas para o formato ISO (YYYY-MM-DD).
    7. Se o tipo do ativo não estiver explícito, use 'FII' para códigos terminados em 11 e 'STOCK' para os demais (3, 4, 5, 6).
    8. Se houver proventos (dividendos/JCP), extraia o valor e a data.

    Retorne um objeto JSON com:
    - 'assets': array de objetos com 'symbol', 'name', 'quantity', 'averagePrice', 'type'.
    - 'transactions': array de objetos com 'symbol', 'type' ('BUY' ou 'SELL'), 'quantity', 'price', 'date'.
    - 'dividends': array de objetos com 'symbol', 'amount', 'date', 'status' ('PAID' ou 'PREDICTED').

    Seja exaustivo. Não ignore nenhum ativo ou provento mencionado.`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: isImage
            ? { parts: [{ text: prompt }, { inlineData: input }] }
            : prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                assets: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      symbol: { type: Type.STRING },
                      name: { type: Type.STRING },
                      quantity: { type: Type.NUMBER },
                      averagePrice: { type: Type.NUMBER },
                      type: { type: Type.STRING, enum: ['STOCK', 'FII'] },
                    },
                    required: ['symbol', 'name', 'quantity', 'averagePrice', 'type'],
                  },
                },
                transactions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      symbol: { type: Type.STRING },
                      type: { type: Type.STRING, enum: ['BUY', 'SELL'] },
                      quantity: { type: Type.NUMBER },
                      price: { type: Type.NUMBER },
                      date: { type: Type.STRING },
                    },
                    required: ['symbol', 'type', 'quantity', 'price', 'date'],
                  },
                },
                dividends: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      symbol: { type: Type.STRING },
                      amount: { type: Type.NUMBER },
                      amountPerShare: { type: Type.NUMBER },
                      quantity: { type: Type.NUMBER },
                      date: { type: Type.STRING },
                      dataCom: { type: Type.STRING },
                      dataEx: { type: Type.STRING },
                      type: { type: Type.STRING, enum: ['DIVIDEND', 'JCP', 'RENDIMENTO'] },
                      status: { type: Type.STRING, enum: ['PAID', 'PREDICTED'] },
                    },
                    required: ['symbol', 'amount', 'amountPerShare', 'quantity', 'date', 'type', 'status'],
                  },
                },
              },
              required: ['assets', 'transactions', 'dividends'],
            },
          },
        });
      });
      const result = response.text;
      return result ? JSON.parse(result) : { assets: [], transactions: [], dividends: [] };
    } catch (error) {
      console.error('Gemini Error (B3 Parse):', error);
      return { assets: [], transactions: [], dividends: [] };
    }
  },

  async searchB3Asset(ai, payload) {
    const query = String(payload?.query ?? '')
      .replace(/["\n\r]/g, ' ')
      .trim()
      .slice(0, 60);
    if (!query || query.length < 2) return [];
    const prompt = `Pesquise na B3 (Brasil Bolsa Balcão) por ativos que correspondam à busca: "${query}".
    Retorne um array JSON de até 5 objetos contendo 'symbol' (ticker de 4 letras + número, ex: PETR4, HGLG11), 'name' (nome da empresa ou fundo) e 'type' ('STOCK' para ações/units ou 'FII' para fundos imobiliários).
    Priorize os ativos mais negociados e conhecidos.`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  symbol: { type: Type.STRING },
                  name: { type: Type.STRING },
                  type: { type: Type.STRING, enum: ['STOCK', 'FII'] },
                },
                required: ['symbol', 'name', 'type'],
              },
            },
          },
        });
      });
      const text = response.text;
      return text ? JSON.parse(text) : [];
    } catch (error) {
      console.error('Gemini Error (Search Asset):', error);
      return [];
    }
  },

  async verifyTransactionWithAI(ai, payload) {
    const t = payload?.transaction as TransactionInput | undefined;
    if (!t) return { isValid: true, reason: 'Transação não informada.' };
    if (!SYMBOL_RE.test(String(t.symbol ?? '').trim().toUpperCase())) {
      return { isValid: false, reason: 'Código de ativo fora do formato B3.' };
    }
    const prompt = `Você é um auditor de segurança e analista de mercado. Verifique se a seguinte transação na B3 faz sentido em termos de preço e data:
    Ativo: ${t.symbol}
    Tipo: ${t.type}
    Quantidade: ${t.quantity}
    Preço: R$ ${t.price}
    Data: ${t.date}

    Consulte dados históricos de mercado para validade se o preço R$ ${t.price} estava dentro de uma faixa razoável (máxima/mínima do dia ou fechamento próximo) para o ativo ${t.symbol} na data ${t.date}.
    Se a data for futura, a transação é INVÁLIDA.
    Se o preço estiver absurdamente fora da realidade histórica (ex: PETR4 a R$ 1000 ou R$ 0.10), a transação é INVÁLIDA.

    Retorne um objeto JSON com 'isValid' (boolean), 'reason' (string em português explicando o motivo se inválido ou confirmando se válido) e 'suggestedPrice' (número opcional com o preço real aproximado se o informado for suspeito).`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                isValid: { type: Type.BOOLEAN },
                reason: { type: Type.STRING },
                suggestedPrice: { type: Type.NUMBER },
              },
              required: ['isValid', 'reason'],
            },
          },
        });
      });
      const text = response.text;
      return text ? JSON.parse(text) : { isValid: true, reason: 'Verificação básica concluída.' };
    } catch (error) {
      console.error('Gemini Error (Verify Transaction):', error);
      return { isValid: true, reason: 'Não foi possível realizar a auditoria IA no momento. Verificação manual recomendada.' };
    }
  },

  async auditPortfolio(ai, payload) {
    const assets = (Array.isArray(payload?.assets) ? payload.assets : []) as AssetInput[];
    const tickers = new Set(sanitizeSymbols(assets));
    const assetSummary = assets
      .filter((a) => tickers.has(String(a.symbol ?? '').trim().toUpperCase()))
      .map((a) => `${String(a.symbol).trim().toUpperCase()}: ${finite(a.quantity)} @ R$${finite(a.averagePrice).toFixed(2)}`)
      .join('; ');
    if (!assetSummary) return 'Adicione ativos à carteira para auditar.';
    const prompt = `Descreva, em fatos, a composição desta carteira de investimentos:
    Ativos: ${assetSummary}

    Descreva:
    1. Quantos ativos e como o valor se distribui entre eles (concentração em % quando calculável dos dados acima)
    2. Quais ativos concentram a maior parte do valor
    Não sugira rebalanceamento, compra, venda ou alocação ideal — apenas descreva a composição atual.
    Seja direto e profissional.${NO_RECOMMENDATION}`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: { tools: [{ googleSearch: {} }] },
        });
      });
      return guardAiText(
        response.text ?? '',
        'Auditoria omitida pela trava de conformidade do Fluxy (o texto continha recomendação).',
      );
    } catch (error) {
      console.error('Gemini Error (Audit):', error);
      return 'O serviço de auditoria IA está temporariamente indisponível.';
    }
  },

  async analyzeDividends(ai, payload) {
    const dividends = (payload?.dividends ?? []) as DividendInput[];
    if (dividends.length === 0) return 'Nenhum dividendo registrado para análise.';
    const history = dividends
      .slice(-10)
      .filter((d) => SYMBOL_RE.test(String(d.symbol ?? '').trim().toUpperCase()))
      .map((d) => `${String(d.symbol).trim().toUpperCase()}: R$${finite(d.amount)} em ${String(d.date ?? '').slice(0, 10)} (${String(d.type ?? '').slice(0, 20)})`)
      .join('; ');
    if (!history) return 'Nenhum dividendo registrado para análise.';
    const prompt = `Descreva o histórico de proventos já pagos abaixo, apenas com fatos do próprio histórico:
    ${history}

    Descreva:
    - Frequência observada dos pagamentos no histórico
    - Se os valores pagos variaram muito ou pouco entre os pagamentos registrados
    Não preveja próximos pagamentos, não estime valores futuros e não avalie risco de corte.
    Seja direto e profissional (máximo 4 frases).${NO_RECOMMENDATION}`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: { tools: [{ googleSearch: {} }] },
        });
      });
      return guardAiText(
        response.text ?? '',
        'Análise omitida pela trava de conformidade do Fluxy (o texto continha recomendação ou previsão).',
      );
    } catch (error) {
      console.error('Gemini Error (Dividend Analysis):', error);
      return 'O serviço de análise de dividendos IA está temporariamente indisponível.';
    }
  },

  async detectPortfolioInconsistencies(ai, payload) {
    const assets = (payload?.assets ?? []) as AssetInput[];
    const transactions = (payload?.transactions ?? []) as TransactionInput[];
    const tickers = new Set(sanitizeSymbols(assets));
    const assetSummary = assets
      .filter((a) => tickers.has(String(a.symbol ?? '').trim().toUpperCase()))
      .map((a) => `${String(a.symbol).trim().toUpperCase()}: Qtd ${finite(a.quantity)}, PM R$${finite(a.averagePrice).toFixed(2)}`)
      .join('; ');
    const txSummary = transactions
      .slice(-10)
      .filter((t) => SYMBOL_RE.test(String(t.symbol ?? '').trim().toUpperCase()))
      .map((t) => `${String(t.symbol).trim().toUpperCase()}: ${String(t.type ?? '').slice(0, 10)} ${finite(t.quantity)} @ R$${finite(t.price)} em ${String(t.date ?? '').slice(0, 10)}`)
      .join('; ');
    const prompt = `Você é um auditor de dados financeiros. Analise os seguintes dados de uma carteira de investimentos na B3 em busca de inconsistências, erros de digitação ou valores fora da realidade:
    Ativos: ${assetSummary}
    Últimas Transações: ${txSummary}

    Procure por:
    1. Preços médios negativos ou zerados indevidamente.
    2. Quantidades negativas.
    3. Preços de transação que não condizem com a realidade histórica do ativo (ex: PETR4 a R$ 1000).
    4. Inconsistências entre o total de transações e a posição atual.

    Retorne um objeto JSON com:
    - 'hasInconsistencies': boolean
    - 'issues': array de strings descrevendo os problemas encontrados (em português).
    - 'suggestions': array de strings com sugestões de correção (em português).`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                hasInconsistencies: { type: Type.BOOLEAN },
                issues: { type: Type.ARRAY, items: { type: Type.STRING } },
                suggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['hasInconsistencies', 'issues', 'suggestions'],
            },
          },
        });
      });
      const text = response.text;
      return text ? JSON.parse(text) : { hasInconsistencies: false, issues: [], suggestions: [] };
    } catch (error) {
      console.error('Gemini Error (Inconsistency Detection):', error);
      return { hasInconsistencies: false, issues: ['Erro ao conectar com o auditor IA.'], suggestions: [] };
    }
  },

  /**
   * Resumo mensal IA (rodada 6) — "extrato explicado".
   * O CÓDIGO calcula os fatos (cliente, núcleo puro) e manda o texto de
   * fatos; o Gemini só REDIGE em português simples citando os números
   * recebidos — nunca calcula nem inventa. Pós-checagem CVM: se a resposta
   * contiver recomendação de compra/venda, ela é descartada e o cliente
   * mostra a versão só com fatos (fonte: 'fatos'). Cota: 1/mês/usuário.
   * Retorna { texto: string | null, fonte: 'ia' | 'fatos', motivo?: string }.
   */
  async monthlySummary(ai, payload, uid) {
    const month = String(payload?.month ?? '');
    const factsText = String(payload?.factsText ?? '').replace(/"{3,}/g, '""');
    if (!isAllowedSummaryMonth(month) || factsText.trim().length < 20) {
      return { texto: null, fonte: 'fatos', motivo: 'fatos_invalidos' };
    }
    if (factsText.length > 6000) {
      return { texto: null, fonte: 'fatos', motivo: 'fatos_muito_longos' };
    }
    const quotaKey = `${uid}:${month}`;
    if ((summaryQuota.get(quotaKey) ?? 0) >= 1) {
      return { texto: null, fonte: 'fatos', motivo: 'cota_do_mes_usada' };
    }
    // Reserva síncrona ANTES da chamada: duas requisições concorrentes
    // não geram dois resumos. Liberada se a IA falhar/for barrada.
    summaryQuota.set(quotaKey, 1);
    const prompt = `Você redige o resumo mensal de uma carteira de investimentos para o próprio dono, em português brasileiro simples e acolhedor, como um extrato explicado.

FATOS CALCULADOS PELO SISTEMA (única fonte de números permitida):
"""
${factsText}
"""

REGRAS OBRIGATÓRIAS:
1. Use SOMENTE os números dos fatos acima, exatamente como estão. Nunca calcule, estime, arredonde diferente ou invente número, ativo, data ou fato que não esteja nos fatos.
2. Se um dado não estiver nos fatos, simplesmente não fale dele.
3. Descreva e compare apenas com as metas do próprio usuário quando elas estiverem nos fatos. NUNCA recomende compra, venda ou manutenção de ativo, nunca sugira alocação, nunca dê preço-alvo, nunca diga que algo é oportunidade.
4. Estruture em 3 a 5 parágrafos curtos ou tópicos: como o patrimônio se moveu, proventos do mês, aportes/operações, metas e isenção de IR quando houver nos fatos.
5. Tom de organização, não de conselho. Termine lembrando, em uma frase, que é um resumo de organização com estimativas e não é recomendação de investimento.
6. Máximo de 220 palavras. Sem markdown de títulos (#), pode usar negrito com moderação.`;
    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
        });
      });
      const texto = (response.text ?? '').trim();
      if (!texto) {
        summaryQuota.delete(quotaKey);
        return { texto: null, fonte: 'fatos', motivo: 'resposta_vazia' };
      }
      const flagged = detectRecommendation(texto);
      if (flagged) {
        summaryQuota.delete(quotaKey);
        console.warn(`monthlySummary descartado pela pós-checagem CVM (padrão: ${flagged})`);
        return { texto: null, fonte: 'fatos', motivo: 'pos_checagem_cvm' };
      }
      return { texto, fonte: 'ia' };
    } catch (error: any) {
      summaryQuota.delete(quotaKey);
      console.error('Gemini Error (Monthly Summary):', error);
      if (error?.message?.includes('RESOURCE_EXHAUSTED') || error?.status === 'RESOURCE_EXHAUSTED') {
        throw new Error('QUOTA_EXCEEDED');
      }
      return { texto: null, fonte: 'fatos', motivo: 'erro_ia' };
    }
  },
};

/** POST /api/ai — body { action, payload }. Responde { result }. */
export async function aiHandler(req: AuthedRequest, res: Response) {
  const ai = getAi();
  if (!ai) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY não configurada no servidor — as funções de IA estão indisponíveis. Configure a chave e reinicie o servidor.',
    });
  }

  const action = String(req.body?.action ?? '');
  const handler = handlers[action];
  if (!handler) {
    return res.status(400).json({ error: `Ação de IA desconhecida: ${action || '(vazia)'}` });
  }

  // IA é recurso Premium: o flag vem do Firestore (lido com o token do
  // usuário), nunca do corpo da requisição. Exceção: o resumo mensal é
  // liberado para todos no beta (cota 1/mês no handler).
  if (!FREE_ACTIONS.has(action)) {
    // Leitura dupla (migração do flag legado — docs/entitlements.md):
    // direito novo (entitlements/{uid}) OU flag premium do perfil, com log
    // quando o acesso vem só do legado.
    const [entitlement, legacy] = await Promise.all([
      hasActiveEntitlement(req.uid!),
      isPremiumUser(req.uid!, req.idToken!),
    ]);
    if (legacy && !entitlement) {
      console.info('ai: premium pelo flag legado (sem entitlement) — migração pendente.');
    }
    const premium = entitlement || legacy;
    if (!premium) {
      return res.status(403).json({
        error: 'Insights e análises de IA são um recurso Premium. Ative o Premium para usar a IA.',
      });
    }
  }

  try {
    const result = await handler(ai, req.body?.payload ?? {}, req.uid!);
    res.json({ result });
  } catch (e: any) {
    console.error(`ai/${action} falhou:`, e);
    if (e?.message === 'QUOTA_EXCEEDED') {
      return res.status(429).json({ error: 'Cota da IA esgotada — tente novamente mais tarde.' });
    }
    res.status(502).json({ error: 'Falha ao consultar a IA.' });
  }
}
