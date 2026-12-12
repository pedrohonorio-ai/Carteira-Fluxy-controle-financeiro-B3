/**
 * Deduplicação idempotente da importação: importar o mesmo arquivo duas
 * vezes (ou arquivos com período sobreposto) não duplica transações.
 *
 * Chave determinística = hash do conteúdo (origem, ativo, tipo, evento,
 * data, quantidade, preço, taxas) + índice de ocorrência entre linhas
 * idênticas do mesmo arquivo. O índice preserva operações legítimas
 * repetidas no mesmo dia (duas compras iguais) sem quebrar a
 * reimportação: no mesmo arquivo elas ocupam sempre as mesmas posições.
 *
 * Limitação conhecida: se um arquivo posterior trouxer só UMA das duas
 * compras idênticas de um dia, ela casa com a ocorrência 0 já gravada e
 * é tratada como duplicada — ambiguidade real do extrato, resolvida a
 * favor de não duplicar (o diff × posição oficial denuncia se faltar).
 *
 * Além da chave, há a assinatura de conteúdo SEM origem: protege contra
 * duplicar o que já foi lançado à mão (ou via outro formato com a mesma
 * data — negociação × lançamento manual).
 *
 * Cruzamento entre arquivos da B3 (movimentação × consolidado/negociação):
 * a mesma operação aparece com data do negócio num arquivo e data de
 * liquidação (D+2) no outro, e o mesmo provento aparece com preço por
 * cota arredondado diferente (0,067 × 0,07). Por isso:
 * - operação: mesmo ativo/tipo/quantidade/preço, datas a até 7 dias,
 *   origens B3 diferentes = duplicada;
 * - provento: mesmo ativo/tipo/data e valor TOTAL igual (o total não
 *   sofre o arredondamento do preço por cota) = duplicado.
 * Assim importar o consolidado depois da movimentação (ou vice-versa)
 * não duplica nada.
 */

import type { ImportedDividend, ImportedTransaction } from './types';

/** FNV-1a 64 bits — hash síncrono, estável entre execuções e plataformas. */
export function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function num(n: number): string {
  return n.toFixed(6);
}

export function transactionSignature(t: {
  symbol: string;
  type: string;
  date: string;
  quantity: number;
  price: number;
}): string {
  return [t.symbol.toUpperCase(), t.type, t.date.slice(0, 10), num(t.quantity), num(t.price)].join('|');
}

function transactionKeyBase(t: ImportedTransaction): string {
  return [
    t.source,
    t.eventType,
    transactionSignature(t),
    num(t.fees),
  ].join('|');
}

/** Preenche importKey de transações e proventos (muta e devolve as listas). */
export function assignImportKeys<T extends ImportedTransaction | ImportedDividend>(items: T[]): T[] {
  const seen = new Map<string, number>();
  for (const item of items) {
    const base =
      'eventType' in item
        ? transactionKeyBase(item as ImportedTransaction)
        : [
            item.source,
            'DIVIDEND',
            item.symbol.toUpperCase(),
            (item as ImportedDividend).type,
            item.date.slice(0, 10),
            num((item as ImportedDividend).amountPerShare),
            num((item as ImportedDividend).amount),
            num((item as ImportedDividend).quantity),
          ].join('|');
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    item.importKey = `${fnv1a64(base)}#${occurrence}`;
  }
  return items;
}

export interface ExistingTransactionRef {
  symbol: string;
  type: string;
  date: string;
  quantity: number;
  price: number;
  importKey?: string;
  source?: string;
}

const B3_SOURCES = new Set([
  'b3-movimentacao',
  'b3-negociacao',
  'b3-consolidado',
  'b3-proventos',
  'b3-posicao',
]);

function dayDiff(a: string, b: string): number {
  const da = Date.parse(`${a.slice(0, 10)}T12:00:00Z`);
  const db = Date.parse(`${b.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return Infinity;
  return Math.abs(da - db) / 86_400_000;
}

/**
 * Separa o que é novo do que já existe. `existing` são as transações já
 * gravadas do usuário (qualquer origem). Contagem por assinatura: se já
 * existem N linhas idênticas, as N primeiras importadas idênticas são
 * duplicadas e o excedente entra.
 */
export function filterNewTransactions(
  imported: ImportedTransaction[],
  existing: ExistingTransactionRef[],
): { fresh: ImportedTransaction[]; duplicates: ImportedTransaction[] } {
  const pool = existing.map((t) => ({ ref: t, used: false }));
  const fresh: ImportedTransaction[] = [];
  const duplicates: ImportedTransaction[] = [];

  for (const t of imported) {
    const sig = transactionSignature(t);
    // 1) Chave de importação ou assinatura exata (mesma data).
    let match = pool.find(
      (e) =>
        !e.used &&
        ((t.importKey && e.ref.importKey === t.importKey) ||
          transactionSignature(e.ref) === sig),
    );
    // 2) Cruzamento B3: mesma operação, data negócio × liquidação.
    if (!match && B3_SOURCES.has(t.source)) {
      match = pool.find(
        (e) =>
          !e.used &&
          e.ref.source != null &&
          B3_SOURCES.has(e.ref.source) &&
          e.ref.source !== t.source &&
          e.ref.symbol.toUpperCase() === t.symbol.toUpperCase() &&
          e.ref.type === t.type &&
          Math.abs(e.ref.quantity - t.quantity) < 1e-9 &&
          Math.abs(e.ref.price - t.price) <= 0.011 &&
          dayDiff(e.ref.date, t.date) <= 7,
      );
    }
    if (match) {
      match.used = true;
      duplicates.push(t);
    } else {
      fresh.push(t);
    }
  }
  return { fresh, duplicates };
}

export interface ExistingDividendRef {
  symbol: string;
  date: string;
  type: string;
  amountPerShare: number;
  /** Valor total recebido — igual nos dois arquivos da B3. */
  amount?: number;
  importKey?: string;
}

export function dividendSignature(d: ExistingDividendRef): string {
  return [d.symbol.toUpperCase(), d.date.slice(0, 10), d.type, num(d.amountPerShare)].join('|');
}

export function filterNewDividends(
  imported: ImportedDividend[],
  existing: ExistingDividendRef[],
): { fresh: ImportedDividend[]; duplicates: ImportedDividend[] } {
  const pool = existing.map((d) => ({ ref: d, used: false }));
  const fresh: ImportedDividend[] = [];
  const duplicates: ImportedDividend[] = [];
  for (const d of imported) {
    const match = pool.find((e) => {
      if (e.used) return false;
      if (d.importKey && e.ref.importKey === d.importKey) return true;
      if (
        e.ref.symbol.toUpperCase() !== d.symbol.toUpperCase() ||
        e.ref.type !== d.type ||
        e.ref.date.slice(0, 10) !== d.date.slice(0, 10)
      ) {
        return false;
      }
      // Valor total manda: o preço por cota vem arredondado diferente
      // na movimentação (3 casas) e no consolidado (2 casas).
      if (e.ref.amount != null && d.amount != null) {
        return Math.abs(e.ref.amount - d.amount) <= 0.01;
      }
      return Math.abs(e.ref.amountPerShare - d.amountPerShare) <= 0.0051;
    });
    if (match) {
      match.used = true;
      duplicates.push(d);
    } else {
      fresh.push(d);
    }
  }
  return { fresh, duplicates };
}
