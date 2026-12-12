import { inferAssetType } from './ledger/assetType';

/**
 * Wrapper seguro para execução de funções que podem falhar.
 * @param fn Função a ser executada
 * @param fallback Valor de retorno em caso de erro
 */
export function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (e) {
    console.error("Erro capturado:", e);
    return fallback;
  }
}

/**
 * Valida se um ativo possui os campos mínimos necessários.
 */
export function validateAsset(asset: any): boolean {
  if (!asset.symbol || asset.quantity === undefined || asset.quantity === null) {
    return false;
  }
  return true;
}

/**
 * Corrige dados de um ativo para garantir integridade antes de salvar.
 */
export function sanitizeAssetData(asset: any): any {
  return {
    ...asset,
    symbol: (asset.symbol || "DESCONHECIDO").toUpperCase(),
    quantity: Number(asset.quantity || 0),
    averagePrice: Number(asset.averagePrice || 0),
    currentPrice: Number(asset.currentPrice || 0),
    type: asset.type || inferAssetType(asset.symbol || '', asset.name)
  };
}

/**
 * Garante que um valor numérico seja válido, retornando um fallback se necessário.
 */
export function ensureNumber(value: any, fallback: number = 0): number {
  const num = Number(value);
  return isNaN(num) ? fallback : num;
}

/**
 * Formata data para ISO string de forma segura.
 */
export function safeISODate(date: any): string {
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) throw new Error("Invalid date");
    return d.toISOString();
  } catch (e) {
    return new Date().toISOString();
  }
}

// ---------------------------------------------------------------------------
// Formatação pt-BR única (correção 2026-12-12 pós-leitura real):
// cards mostravam valor compacto ("R$ 47,6 mil") e percentuais com
// ponto ("90.80%"/"90,798"). Dinheiro = centavos exatos, % = 2 casas
// com vírgula, data só-dia sem deslocar pelo fuso (CPLE3 22 × 23/12).
// ---------------------------------------------------------------------------

const brlFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Arredonda p/ centavos (half-up via Math.round em centavos): totais
 * somam posições já arredondadas — sem divergir 1 centavo do exibido. */
export function roundMoney(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

/** R$ 47.587,54 — nunca compacto, sempre centavos. */
export function formatBRL(value: number): string {
  return brlFormatter.format(Number.isFinite(value) ? value : 0);
}

/** 90,80% — 2 casas, vírgula decimal. */
export function formatPct2(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return `${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

/** Número com 2 casas pt-BR (sem símbolo): 1.234,56. */
export function formatNumber2(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Data só-dia (YYYY-MM-DD ou ISO) formatada sem cair no dia anterior:
 * `new Date('2026-12-23')` é meia-noite UTC = 22/12 em São Paulo.
 * Ancorar ao meio-dia UTC e formatar em UTC preserva o dia gravado —
 * fonte única p/ Dashboard/Portfolio/DividendSalary.
 */
export function formatDateOnly(
  value: string | null | undefined,
  options: Intl.DateTimeFormatOptions = {},
): string {
  const day = typeof value === 'string' ? value.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—';
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('pt-BR', {
    timeZone: 'UTC',
    ...options,
  });
}
