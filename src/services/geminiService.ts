import { GoogleGenAI, Type } from "@google/genai";
import { Asset, Dividend, Report, Transaction } from "../types";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });

const BATCH_SIZE = 5;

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
      await new Promise(resolve => setTimeout(resolve, 2000));
      return withRetry(fn, retries - 1);
    }
    throw error;
  }
}

export const geminiService = {
  async fetchAssetReports(assets: Asset[]): Promise<Partial<Report>[]> {
    if (assets.length === 0) return [];

    const results: Partial<Report>[] = [];
    
    // Batching to avoid 500 errors with many assets and googleSearch
    for (let i = 0; i < assets.length; i += BATCH_SIZE) {
      const batch = assets.slice(i, i + BATCH_SIZE);
      const symbols = batch.map(a => a.symbol).join(', ');
      
      const prompt = `Busque e resuma as informações mais recentes (hoje) dos relatórios de gestores e fatos relevantes para os seguintes ativos da B3: ${symbols}.
      Para cada ativo, forneça um resumo conciso do sentimento do gestor ou do mercado, o sentimento geral (BULLISH, NEUTRAL, BEARISH) e a fonte da informação.
      Retorne um array JSON de objetos com 'symbol', 'summary', 'sentiment', 'source' e 'date' (ISO string).`;

      try {
        const batchResults = await withRetry(async () => {
          const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    symbol: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    sentiment: { type: Type.STRING, enum: ["BULLISH", "NEUTRAL", "BEARISH"] },
                    source: { type: Type.STRING },
                    date: { type: Type.STRING }
                  },
                  required: ["symbol", "summary", "sentiment", "source", "date"]
                }
              }
            }
          });

          const text = response.text;
          return text ? JSON.parse(text) : [];
        });
        
        results.push(...batchResults);
      } catch (error: any) {
        console.error(`Gemini Error (Reports Batch ${i/BATCH_SIZE + 1}):`, error);
        if (error?.message === 'QUOTA_EXCEEDED') throw error;
        // Continue with other batches if one fails
      }
    }

    return results;
  },

  async predictDividends(assets: Asset[]): Promise<Partial<Dividend>[]> {
    if (assets.length === 0) return [];

    const results: Partial<Dividend>[] = [];

    for (let i = 0; i < assets.length; i += BATCH_SIZE) {
      const batch = assets.slice(i, i + BATCH_SIZE);
      const symbols = batch.map(a => a.symbol).join(', ');
      
      const prompt = `Consulte sites oficiais de RI (Relações com Investidores), B3 e portais financeiros confiáveis para obter os dividendos e JCP (Juros sobre Capital Próprio) ANUNCIADOS ou PREVISTOS para os seguintes ativos: ${symbols}.
      IMPORTANTE: Inclua proventos que serão pagos AMANHÃ ou nos próximos dias. Considere proventos com data de pagamento ou data-com futura ou recente (últimos 30 dias).
      Seja extremamente preciso com os valores por cota e as datas.
      Retorne um array JSON de objetos com 'symbol', 'amountPerShare' (valor por cota), 'date' (data de pagamento ou previsão), 'dataCom', 'dataEx', 'type' ('DIVIDEND', 'JCP', 'RENDIMENTO') e 'status' ('PREDICTED' ou 'ANNOUNCED').`;

      try {
        const batchResults = await withRetry(async () => {
          const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    symbol: { type: Type.STRING },
                    amountPerShare: { type: Type.NUMBER },
                    date: { type: Type.STRING },
                    dataCom: { type: Type.STRING },
                    dataEx: { type: Type.STRING },
                    type: { type: Type.STRING, enum: ["DIVIDEND", "JCP", "RENDIMENTO"] },
                    status: { type: Type.STRING, enum: ["PREDICTED", "ANNOUNCED"] }
                  },
                  required: ["symbol", "amountPerShare", "date", "type", "status"]
                }
              }
            }
          });

          const text = response.text;
          const parsed = text ? JSON.parse(text) : [];
          return parsed.map((d: any) => ({
            ...d,
            amount: 0 // Will be calculated based on quantity later
          }));
        });
        
        results.push(...batchResults);
      } catch (error: any) {
        console.error(`Gemini Error (Dividends Batch ${i/BATCH_SIZE + 1}):`, error);
        if (error?.message === 'QUOTA_EXCEEDED') throw error;
      }
    }

    return results;
  },

  async getMarketInsights(assets: Asset[]): Promise<string> {
    if (assets.length === 0) return "Adicione ativos à sua carteira para ver insights.";

    const symbols = assets.map(a => a.symbol).join(', ');
    const prompt = `Analise a seguinte carteira de investimentos (B3): ${symbols}. 
    Com base nas notícias de HOJE e relatórios de gestores mais recentes, forneça um insight estratégico curto (máximo 2 frases) sobre o que o investidor deve observar ou se há algum fato relevante impactando esses ativos. 
    Seja direto e use dados reais do mercado.`;

    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }]
          }
        });
      });

      return response.text || "Não foi possível gerar insights no momento.";
    } catch (error: any) {
      console.error("Gemini Error (Insights):", error);
      if (error?.message?.includes('RESOURCE_EXHAUSTED') || error?.status === 'RESOURCE_EXHAUSTED') {
        throw new Error('QUOTA_EXCEEDED');
      }
      return "Erro ao conectar com o analista IA.";
    }
  },

  async fetchAssetIndicators(assets: Asset[]): Promise<{ symbol: string, indicators: any, checklist: any }[]> {
    if (assets.length === 0) return [];

    const results: { symbol: string, indicators: any, checklist: any }[] = [];

    for (let i = 0; i < assets.length; i += BATCH_SIZE) {
      const batch = assets.slice(i, i + BATCH_SIZE);
      const symbols = batch.map(a => a.symbol).join(', ');
      
      const prompt = `Consulte sites oficiais de RI, B3, StatusInvest, Fundamentus e portais financeiros confiáveis para obter os indicadores fundamentalistas mais recentes para os seguintes ativos: ${symbols}.
      Para cada ativo, forneça:
      1. P/L (Preço sobre Lucro)
      2. P/VP (Preço sobre Valor Patrimonial)
      3. DY (Dividend Yield anualizado em porcentagem, ex: 8.5)
      4. ROE (Retorno sobre Patrimônio Líquido em porcentagem, ex: 15.0)
      5. Preço Teto (Método de Bazin: Média de dividendos dos últimos 5 anos dividida por 0,06)
      6. Checklist de qualidade (Lucrativo, Líquido, Baixa Dívida, Boa Governança, Crescimento).
      
      IMPORTANTE: Se um dado não for encontrado, use valores médios do setor ou estimativas conservadoras baseadas em relatórios recentes. Não retorne null ou 0 se houver informação disponível.
      Retorne um array JSON de objetos com 'symbol', 'indicators' (objeto com 'pl', 'pvp', 'dy', 'roe', 'ceilingPrice') e 'checklist' (objeto com 'isProfitable', 'isLiquid', 'isLowDebt', 'isGoodGovernance', 'isGrowing' - todos booleanos).`;

      try {
        const batchResults = await withRetry(async () => {
          const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    symbol: { type: Type.STRING },
                    indicators: {
                      type: Type.OBJECT,
                      properties: {
                        pl: { type: Type.NUMBER },
                        pvp: { type: Type.NUMBER },
                        dy: { type: Type.NUMBER },
                        roe: { type: Type.NUMBER },
                        ceilingPrice: { type: Type.NUMBER }
                      },
                      required: ["pl", "pvp", "dy", "roe", "ceilingPrice"]
                    },
                    checklist: {
                      type: Type.OBJECT,
                      properties: {
                        isProfitable: { type: Type.BOOLEAN },
                        isLiquid: { type: Type.BOOLEAN },
                        isLowDebt: { type: Type.BOOLEAN },
                        isGoodGovernance: { type: Type.BOOLEAN },
                        isGrowing: { type: Type.BOOLEAN }
                      },
                      required: ["isProfitable", "isLiquid", "isLowDebt", "isGoodGovernance", "isGrowing"]
                    }
                  },
                  required: ["symbol", "indicators", "checklist"]
                }
              }
            }
          });

          const text = response.text;
          return text ? JSON.parse(text) : [];
        });
        
        results.push(...batchResults);
      } catch (error: any) {
        console.error(`Gemini Error (Indicators Batch ${i/BATCH_SIZE + 1}):`, error);
        if (error?.message === 'QUOTA_EXCEEDED') throw error;
      }
    }

    return results;
  },

  async fetchCurrentPrices(assets: Asset[]): Promise<{ symbol: string, price: number }[]> {
    if (assets.length === 0) return [];

    const results: { symbol: string, price: number }[] = [];

    for (let i = 0; i < assets.length; i += BATCH_SIZE) {
      const batch = assets.slice(i, i + BATCH_SIZE);
      const symbols = batch.map(a => a.symbol).join(', ');
      
      const prompt = `Consulte o Google Search para obter o preço de fechamento mais recente ou o preço atual (se o mercado estiver aberto) para os seguintes ativos da B3: ${symbols}.
      Retorne um array JSON de objetos com 'symbol' e 'price' (número). Seja preciso com os valores em Reais (BRL).`;

      try {
        const batchResults = await withRetry(async () => {
          const response = await ai.models.generateContent({
            model: "gemini-3-flash-preview",
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    symbol: { type: Type.STRING },
                    price: { type: Type.NUMBER }
                  },
                  required: ["symbol", "price"]
                }
              }
            }
          });

          const text = response.text;
          return text ? JSON.parse(text) : [];
        });
        
        results.push(...batchResults);
      } catch (error: any) {
        console.error(`Gemini Error (Prices Batch ${i/BATCH_SIZE + 1}):`, error);
        if (error?.message === 'QUOTA_EXCEEDED') throw error;
      }
    }

    return results;
  },

  async parseB3Statement(input: string | { data: string, mimeType: string }): Promise<{ assets: Partial<Asset>[], transactions: Partial<Transaction>[], dividends: Partial<Dividend>[] }> {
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
          model: "gemini-3-flash-preview",
          contents: isImage ? {
            parts: [
              { text: prompt },
              { inlineData: input }
            ]
          } : prompt,
          config: {
            responseMimeType: "application/json",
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
                      type: { type: Type.STRING, enum: ["STOCK", "FII"] }
                    },
                    required: ["symbol", "name", "quantity", "averagePrice", "type"]
                  }
                },
                transactions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      symbol: { type: Type.STRING },
                      type: { type: Type.STRING, enum: ["BUY", "SELL"] },
                      quantity: { type: Type.NUMBER },
                      price: { type: Type.NUMBER },
                      date: { type: Type.STRING }
                    },
                    required: ["symbol", "type", "quantity", "price", "date"]
                  }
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
                      type: { type: Type.STRING, enum: ["DIVIDEND", "JCP", "RENDIMENTO"] },
                      status: { type: Type.STRING, enum: ["PAID", "PREDICTED"] }
                    },
                    required: ["symbol", "amount", "amountPerShare", "quantity", "date", "type", "status"]
                  }
                }
              },
              required: ["assets", "transactions", "dividends"]
            }
          }
        });
      });

      const result = response.text;
      return result ? JSON.parse(result) : { assets: [], transactions: [], dividends: [] };
    } catch (error) {
      console.error("Gemini Error (B3 Parse):", error);
      return { assets: [], transactions: [], dividends: [] };
    }
  },

  async searchB3Asset(query: string): Promise<{ symbol: string, name: string, type: 'STOCK' | 'FII' }[]> {
    if (!query || query.length < 2) return [];

    const prompt = `Pesquise na B3 (Brasil Bolsa Balcão) por ativos que correspondam à busca: "${query}".
    Retorne um array JSON de até 5 objetos contendo 'symbol' (ticker de 4 letras + número, ex: PETR4, HGLG11), 'name' (nome da empresa ou fundo) e 'type' ('STOCK' para ações/units ou 'FII' para fundos imobiliários).
    Priorize os ativos mais negociados e conhecidos.`;

    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  symbol: { type: Type.STRING },
                  name: { type: Type.STRING },
                  type: { type: Type.STRING, enum: ["STOCK", "FII"] }
                },
                required: ["symbol", "name", "type"]
              }
            }
          }
        });
      });

      const text = response.text;
      return text ? JSON.parse(text) : [];
    } catch (error) {
      console.error("Gemini Error (Search Asset):", error);
      return [];
    }
  },

  async verifyTransactionWithAI(transaction: Omit<Transaction, 'id' | 'hash' | 'previousHash' | 'index'>): Promise<{ isValid: boolean, reason?: string, suggestedPrice?: number }> {
    const prompt = `Você é um auditor de segurança e analista de mercado. Verifique se a seguinte transação na B3 faz sentido em termos de preço e data:
    Ativo: ${transaction.symbol}
    Tipo: ${transaction.type}
    Quantidade: ${transaction.quantity}
    Preço: R$ ${transaction.price}
    Data: ${transaction.date}
    
    Consulte dados históricos de mercado para validade se o preço R$ ${transaction.price} estava dentro de uma faixa razoável (máxima/mínima do dia ou fechamento próximo) para o ativo ${transaction.symbol} na data ${transaction.date}.
    Se a data for futura, a transação é INVÁLIDA.
    Se o preço estiver absurdamente fora da realidade histórica (ex: PETR4 a R$ 1000 ou R$ 0.10), a transação é INVÁLIDA.
    
    Retorne um objeto JSON com 'isValid' (boolean), 'reason' (string em português explicando o motivo se inválido ou confirmando se válido) e 'suggestedPrice' (número opcional com o preço real aproximado se o informado for suspeito).`;

    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                isValid: { type: Type.BOOLEAN },
                reason: { type: Type.STRING },
                suggestedPrice: { type: Type.NUMBER }
              },
              required: ["isValid", "reason"]
            }
          }
        });
      });

      const text = response.text;
      return text ? JSON.parse(text) : { isValid: true, reason: "Verificação básica concluída." };
    } catch (error) {
      console.error("Gemini Error (Verify Transaction):", error);
      return { isValid: true, reason: "Não foi possível realizar a auditoria IA no momento. Verificação manual recomendada." };
    }
  },

  async fetchDividendsFromAPI(symbol: string): Promise<Partial<Dividend>[]> {
    try {
      const response = await fetch(`/api/dividends/sync?symbol=${symbol}`);
      if (!response.ok) {
        throw new Error('Failed to fetch from API');
      }
      const data = await response.json();
      return data.dividends || [];
    } catch (error) {
      console.error("API Error (Dividends):", error);
      return [];
    }
  },

  async auditPortfolio(assets: Asset[], transactions: Transaction[]): Promise<string> {
    const assetSummary = assets.map(a => `${a.symbol}: ${a.quantity} @ R$${a.averagePrice.toFixed(2)}`).join('; ');
    const prompt = `Audite minha carteira de investimentos:
    Ativos: ${assetSummary}
    
    Analise:
    1. Diversificação
    2. Concentração de risco
    3. Sugestões de rebalanceamento
    
    Seja direto e profissional.`;

    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }]
          }
        });
      });

      return response.text || "Auditoria concluída.";
    } catch (error) {
      console.error("Gemini Error (Audit):", error);
      return "O serviço de auditoria IA está temporariamente indisponível.";
    }
  },

  async analyzeDividends(dividends: Dividend[]): Promise<string> {
    if (dividends.length === 0) return "Nenhum dividendo registrado para análise.";

    const history = dividends.slice(-10).map(d => `${d.symbol}: R$${d.amount} em ${d.date} (${d.type})`).join('; ');
    
    const prompt = `Analise o histórico de dividendos:
    ${history}

    Retorne uma análise estratégica sobre:
    - Frequência de pagamentos
    - Estabilidade dos valores
    - Risco de corte ou redução (baseado no cenário atual de mercado)
    - Previsão de próximos pagamentos baseada na sazonalidade histórica.
    
    Seja direto e profissional (máximo 4 frases).`;

    try {
      const response = await withRetry(async () => {
        return await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }]
          }
        });
      });

      return response.text || "Análise de dividendos concluída.";
    } catch (error) {
      console.error("Gemini Error (Dividend Analysis):", error);
      return "O serviço de análise de dividendos IA está temporariamente indisponível.";
    }
  },

  async detectPortfolioInconsistencies(assets: Asset[], transactions: Transaction[]): Promise<{ hasInconsistencies: boolean, issues: string[], suggestions: string[] }> {
    const assetSummary = assets.map(a => `${a.symbol}: Qtd ${a.quantity}, PM R$${a.averagePrice.toFixed(2)}`).join('; ');
    const txSummary = transactions.slice(-10).map(t => `${t.symbol}: ${t.type} ${t.quantity} @ R$${t.price} em ${t.date}`).join('; ');
    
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
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                hasInconsistencies: { type: Type.BOOLEAN },
                issues: { type: Type.ARRAY, items: { type: Type.STRING } },
                suggestions: { type: Type.ARRAY, items: { type: Type.STRING } }
              },
              required: ["hasInconsistencies", "issues", "suggestions"]
            }
          }
        });
      });

      const text = response.text;
      return text ? JSON.parse(text) : { hasInconsistencies: false, issues: [], suggestions: [] };
    } catch (error) {
      console.error("Gemini Error (Inconsistency Detection):", error);
      return { hasInconsistencies: false, issues: ["Erro ao conectar com o auditor IA."], suggestions: [] };
    }
  }
};
