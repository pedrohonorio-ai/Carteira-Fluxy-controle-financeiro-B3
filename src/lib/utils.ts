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
