/**
 * Exportação total (anti lock-in): transações, posições e proventos em
 * CSV (modelo brasileiro: separador ; e vírgula decimal, abre certo no
 * Excel) e JSON completo. O CSV de transações é o mesmo modelo da
 * importação genérica — exportar e reimportar não perde nada e, pela
 * deduplicação, nem duplica.
 */

import type { ComputedPosition } from './positions';
import type { AllocationTargets, ManualAsset } from './goals';
import { MANUAL_ASSET_CLASS_LABEL } from './goals';
import type { DailySnapshot } from './performance';

export interface ExportTransaction {
  symbol: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  fees?: number;
  date: string;
  eventType?: string;
  source?: string;
}

export interface ExportDividend {
  symbol: string;
  amount: number;
  amountPerShare: number;
  quantity: number;
  date: string;
  type: string;
  status: string;
}

function brNumber(n: number): string {
  // Sem arredondar além do necessário: até 6 casas, vírgula decimal.
  const s = Number(n.toFixed(6)).toString();
  return s.replace('.', ',');
}

function csvEscape(value: string): string {
  return /[";\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function transactionsToCsv(transactions: ExportTransaction[]): string {
  const header = 'data;ticker;tipo;quantidade;preco;taxas;evento;origem';
  const lines = [...transactions]
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1))
    .map((t) =>
      [
        t.date.slice(0, 10),
        t.symbol.toUpperCase(),
        t.type === 'BUY' ? 'compra' : 'venda',
        brNumber(t.quantity),
        brNumber(t.price),
        brNumber(t.fees ?? 0),
        t.eventType ?? 'TRADE',
        t.source ?? 'manual',
      ]
        .map(csvEscape)
        .join(';'),
    );
  return [header, ...lines].join('\n') + '\n';
}

export function positionsToCsv(
  positions: ComputedPosition[],
  currentPrices: Record<string, number> = {},
): string {
  const header = 'ticker;quantidade;preco_medio;custo_total;preco_atual;valor_atual';
  const lines = positions
    .filter((p) => p.quantity > 0)
    .map((p) => {
      const current = currentPrices[p.symbol.toUpperCase()];
      return [
        p.symbol,
        brNumber(p.quantity),
        brNumber(p.averagePrice),
        brNumber(p.totalCost),
        current != null ? brNumber(current) : '',
        current != null ? brNumber(current * p.quantity) : '',
      ].join(';');
    });
  return [header, ...lines].join('\n') + '\n';
}

export function dividendsToCsv(dividends: ExportDividend[]): string {
  const header = 'data_pagamento;ticker;tipo;quantidade;valor_por_acao;valor_total;status';
  const lines = [...dividends]
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1))
    .map((d) =>
      [
        d.date.slice(0, 10),
        d.symbol.toUpperCase(),
        d.type,
        brNumber(d.quantity),
        brNumber(d.amountPerShare),
        brNumber(d.amount),
        d.status,
      ].join(';'),
    );
  return [header, ...lines].join('\n') + '\n';
}

export interface PortfolioExport {
  exportadoEm: string;
  versao: 2;
  transacoes: ExportTransaction[];
  posicoes: ComputedPosition[];
  proventos: ExportDividend[];
  // Rodada 3 (anti lock-in completo): metas e conferência também são do
  // usuário e saem no JSON. Ausentes = nunca definidos.
  metaRendaMensal?: number;
  metasFaixas?: AllocationTargets;
  outrosAtivos?: ManualAsset[];
  conferencia?: unknown;
  // Rodada 4: histórico de snapshots diários (aditivo na v2).
  snapshotsDiarios?: DailySnapshot[];
}

export interface PortfolioExportExtras {
  metaRendaMensal?: number;
  metasFaixas?: AllocationTargets;
  outrosAtivos?: ManualAsset[];
  conferencia?: unknown;
  snapshotsDiarios?: DailySnapshot[];
}

export function portfolioToJson(
  transactions: ExportTransaction[],
  positions: ComputedPosition[],
  dividends: ExportDividend[],
  exportedAt: Date = new Date(),
  extras: PortfolioExportExtras = {},
): string {
  const payload: PortfolioExport = {
    exportadoEm: exportedAt.toISOString(),
    versao: 2,
    transacoes: [...transactions].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1)),
    posicoes: positions.filter((p) => p.quantity > 0),
    proventos: [...dividends].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1)),
    ...(extras.metaRendaMensal != null ? { metaRendaMensal: extras.metaRendaMensal } : {}),
    ...(extras.metasFaixas ? { metasFaixas: extras.metasFaixas } : {}),
    ...(extras.outrosAtivos ? { outrosAtivos: extras.outrosAtivos } : {}),
    ...(extras.conferencia != null ? { conferencia: extras.conferencia } : {}),
    ...(extras.snapshotsDiarios?.length
      ? { snapshotsDiarios: extras.snapshotsDiarios }
      : {}),
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

/** Outros ativos manuais em CSV (nome;classe;saldo;atualizado_em). */
export function manualAssetsToCsv(assets: ManualAsset[]): string {
  const header = 'nome;classe;saldo;atualizado_em';
  const lines = assets.map((a) =>
    [a.nome, MANUAL_ASSET_CLASS_LABEL[a.classe] ?? a.classe, brNumber(a.saldo), a.atualizadoEm]
      .map(csvEscape)
      .join(';'),
  );
  return [header, ...lines].join('\n') + '\n';
}
