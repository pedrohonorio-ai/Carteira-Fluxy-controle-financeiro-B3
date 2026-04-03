export type AssetType = 'STOCK' | 'FII';
export type TransactionType = 'BUY' | 'SELL';
export type DividendStatus = 'PAID' | 'PREDICTED' | 'ANNOUNCED';
export type DividendType = 'DIVIDEND' | 'JCP' | 'RENDIMENTO';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  createdAt: string;
  premium?: boolean;
  ultimoAcesso?: number; // timestamp
  tempoUso?: number; // em minutos
  totalLogins?: number;
  online?: boolean;
}

export interface Asset {
  id: string;
  symbol: string;
  name: string;
  type: AssetType;
  quantity: number;
  averagePrice: number;
  currentPrice: number;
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
    pvp?: number;
    dy?: number;
    roe?: number;
    ceilingPrice?: number;
  };
  targetPrice?: number;
  profitGoal?: number;
  checklist?: {
    isProfitable: boolean;
    isLiquid: boolean;
    isLowDebt: boolean;
    isGoodGovernance: boolean;
    isGrowing: boolean;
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
