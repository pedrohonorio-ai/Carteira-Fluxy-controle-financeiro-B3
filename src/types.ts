import type { OfficialSnapshot } from './lib/ledger/corrections';
import type { AllocationTargets, ManualAsset } from './lib/ledger/goals';
import type { DailySnapshot } from './lib/ledger/performance';
import type { ActivationState } from './lib/ledger/activation';
import type { MonthlySummaryCache } from './lib/ledger/monthlySummary';

export type AssetType = 'STOCK' | 'FII';export type TransactionType = 'BUY' | 'SELL';
export type DividendStatus = 'PAID' | 'PREDICTED' | 'ANNOUNCED';
export type DividendType = 'DIVIDEND' | 'JCP' | 'RENDIMENTO';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  createdAt: string;
  premium?: boolean;
  // Papel de acesso: 'admin' libera o painel Admin e a listagem de usuários
  // (regras do Firestore). O dono recebe o papel gravando role: 'admin' no
  // documento users/{uid} — o e-mail NÃO fica fixo no código.
  role?: 'admin' | 'user';
  ultimoAcesso?: number; // timestamp
  tempoUso?: number; // em minutos
  totalLogins?: number;
  online?: boolean;
  // Onda A rodada 2 — dados do próprio usuário no doc do perfil (as
  // regras atuais aceitam campos extras do dono; sem mudança de regras):
  // meta de renda mensal do salário de dividendos (R$/mês) e a última
  // posição oficial importada p/ conferência (com ignoradas e selo).
  metaRendaMensal?: number;
  conferencia?: OfficialSnapshot | null;
  // Onda A rodada 3 — outros ativos manuais (saldo digitado, sem cotação
  // automática) e metas por faixas (% alvo por classe definido pelo
  // usuário). Mesmo doc do perfil, sem mudança de regras.
  outrosAtivos?: ManualAsset[];
  metasFaixas?: AllocationTargets;
  // Onda A rodada 4 — snapshot diário do patrimônio (1/dia, teto de
  // 400 no núcleo puro), gravado ao abrir o app. Mesmo doc do perfil,
  // sem mudança de regras.
  snapshotsDiarios?: DailySnapshot[];
  // Onda A rodada 6 — aceite dos termos (versão + data ISO), consentimento
  // de medição de ativação (opt-in; ausente/false = não registrar eventos),
  // estado de ativação (1ª vez de cada marco do beta) e cache do resumo
  // mensal IA (1/mês, últimos 12). Mesmo doc do perfil, sem mudança de
  // regras (validador não usa hasOnly; role/premium seguem protegidos).
  termosAceitosVersao?: string;
  termosAceitosEm?: string;
  medicaoConsentimento?: boolean;
  ativacao?: ActivationState;
  resumosMensais?: MonthlySummaryCache;
}

export interface Asset {
  id: string;
  symbol: string;
  name: string;
  type: AssetType;
  quantity: number;
  averagePrice: number;
  currentPrice: number;
  /** true = última busca não trouxe cotação; currentPrice é referência (custo), lucro não é zero — é desconhecido. */
  quoteMissing?: boolean;
  /** ISO da última cotação REAL recebida (não muda em sync sem preço). */
  lastQuoteAt?: string | null;
  lastUpdated: string;
  acquisitionDate?: string;
  yieldOnCost?: number;
  dividendYield?: number;
  totalDividends?: number;
  nextDividend?: {
    amount: number;
    date: string;
  };
  indicators?: {
    pl?: number;
    plOutlier?: boolean;
    fundamentalsAsOf?: string | null;
    pvp?: number;
    dy?: number;
    roe?: number;
    ceilingPrice?: number;
    vacancy?: number | null;
  };
  targetPrice?: number;
  profitGoal?: number;
  checklist?: {
    // null = "não se aplica" ou "não avaliado". Sem campo de governança:
    // a brapi não expõe sinal de governança (removido na Etapa 3).
    isProfitable: boolean | null;
    isLiquid: boolean | null;
    isLowDebt: boolean | null;
    isGrowing: boolean | null;
  };
}

export interface Transaction {
  id: string;
  symbol: string;
  type: TransactionType;
  quantity: number;
  price: number;
  date: string;
  hash: string;
  previousHash?: string;
  index: number;
  isAIVerified?: boolean;
  verificationReason?: string;
  // Livro-razão (Onda A): taxas da operação, origem da importação, chave
  // determinística de deduplicação e tipo de evento corporativo.
  // Campos extras são aceitos pelas regras atuais (validadores não usam
  // hasOnly) — nenhuma mudança em firestore.rules foi necessária.
  fees?: number;
  source?: string;
  importKey?: string;
  eventType?: string;
  /** false = abertura pelo fechamento, sem custo real (base incompleta). */
  costBasisKnown?: boolean;
}

export interface Report {
  id: string;
  symbol: string;
  summary: string;
  sentiment: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
  source: string;
  date: string;
}

export interface Dividend {
  id: string;
  symbol: string;
  amount: number; // total_recebido
  amountPerShare: number; // valor_por_acao
  quantity: number;
  date: string; // data_pagamento
  dataCom?: string;
  dataEx?: string;
  type: DividendType;
  status: DividendStatus;
  source?: string;
  importKey?: string;
}

export interface PortfolioSummary {
  totalInvested: number;
  currentValue: number;
  totalProfit: number;
  profitPercentage: number;
  monthlyDividends: number;
  predictedDividends: number;
  avgYieldOnCost?: number;
  avgDividendYield?: number;
  totalStocks?: number;
  totalFIIs?: number;
}
