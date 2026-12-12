import { auth } from "../firebase";
import { Asset, Dividend, Report, Transaction } from "../types";

// Cliente fino do endpoint de IA do servidor (POST /api/ai).
// A GEMINI_API_KEY NÃO existe mais no bundle: ela fica só no servidor, que
// valida o ID token do Firebase e checa o flag premium antes de chamar o
// Gemini (ver server/ai.ts). Sem chave no servidor, o endpoint devolve 503
// e cada método abaixo devolve o mesmo fallback seguro de antes — o app não
// quebra.
//
// As assinaturas são idênticas às do geminiService antigo: nenhum componente
// precisou mudar. Preços, dividendos e indicadores continuam vindo de dados
// reais da brapi.dev — ver marketService.ts (cliente) e server/brapi.ts.

async function aiCall<T>(action: string, payload: unknown, fallback: T): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    console.warn(`IA (${action}): usuário não logado — recurso indisponível.`);
    return fallback;
  }
  try {
    const token = await user.getIdToken();
    const res = await fetch('/api/ai', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action, payload }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      console.warn(`IA (${action}) falhou (HTTP ${res.status}):`, body.error || res.statusText);
      return fallback;
    }
    const data = await res.json();
    return data.result as T;
  } catch (error) {
    console.error(`IA (${action}) erro de rede:`, error);
    return fallback;
  }
}

export const geminiService = {
  async fetchAssetReports(assets: Asset[]): Promise<Partial<Report>[]> {
    if (assets.length === 0) return [];
    return aiCall('fetchAssetReports', { assets }, [] as Partial<Report>[]);
  },

  async getMarketInsights(assets: Asset[]): Promise<string> {
    if (assets.length === 0) return 'Adicione ativos à sua carteira para ver insights.';
    return aiCall(
      'getMarketInsights',
      { assets },
      'Insights de IA indisponíveis no momento (recurso Premium).',
    );
  },

  async parseB3Statement(
    input: string | { data: string; mimeType: string },
  ): Promise<{ assets: Partial<Asset>[]; transactions: Partial<Transaction>[]; dividends: Partial<Dividend>[] }> {
    return aiCall(
      'parseB3Statement',
      { input },
      { assets: [], transactions: [], dividends: [] },
    );
  },

  async searchB3Asset(query: string): Promise<{ symbol: string; name: string; type: 'STOCK' | 'FII' }[]> {
    if (!query || query.length < 2) return [];
    return aiCall('searchB3Asset', { query }, []);
  },

  async verifyTransactionWithAI(
    transaction: Omit<Transaction, 'id' | 'hash' | 'previousHash' | 'index'>,
  ): Promise<{ isValid: boolean; reason?: string; suggestedPrice?: number }> {
    return aiCall('verifyTransactionWithAI', { transaction }, {
      isValid: true,
      reason: 'Não foi possível realizar a auditoria IA no momento. Verificação manual recomendada.',
    });
  },

  async auditPortfolio(assets: Asset[], transactions: Transaction[]): Promise<string> {
    return aiCall(
      'auditPortfolio',
      { assets, transactions },
      'O serviço de auditoria IA está temporariamente indisponível.',
    );
  },

  async analyzeDividends(dividends: Dividend[]): Promise<string> {
    if (dividends.length === 0) return 'Nenhum dividendo registrado para análise.';
    return aiCall(
      'analyzeDividends',
      { dividends },
      'O serviço de análise de dividendos IA está temporariamente indisponível.',
    );
  },

  async detectPortfolioInconsistencies(
    assets: Asset[],
    transactions: Transaction[],
  ): Promise<{ hasInconsistencies: boolean; issues: string[]; suggestions: string[] }> {
    return aiCall('detectPortfolioInconsistencies', { assets, transactions }, {
      hasInconsistencies: false,
      issues: ['Erro ao conectar com o auditor IA.'],
      suggestions: [],
    });
  },

  /**
   * Resumo mensal IA (rodada 6): manda os FATOS já calculados pelo código;
   * o servidor redige (Gemini) com pós-checagem CVM. Liberado p/ todos no
   * beta, cota 1/mês. Se vier texto null (cota, pós-checagem, IA fora),
   * quem chama mostra a versão só com fatos.
   */
  async monthlySummary(
    month: string,
    factsText: string,
  ): Promise<{ texto: string | null; fonte: 'ia' | 'fatos'; motivo?: string }> {
    return aiCall('monthlySummary', { month, factsText }, {
      texto: null,
      fonte: 'fatos' as const,
      motivo: 'indisponivel',
    });
  },
};
