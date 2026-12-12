/**
 * Utilidades de parsing determinístico para arquivos brasileiros:
 * número com vírgula decimal, data dd/mm/aaaa, cabeçalho com acento,
 * CSV com separador ; ou , e ticker com sufixo (fracionário "F" etc.).
 */

/** Minúsculas, sem acento, espaços colapsados — para comparar cabeçalhos/rótulos. */
export function normalizeText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Número brasileiro: "1.234,56" → 1234.56; "38,50" → 38.5; "38.50" → 38.5;
 * "R$ 1.000,00" → 1000; "-" / "--" / "" → null (a B3 usa "-" p/ ausente).
 * Número já tipado (XLSX) passa direto.
 *
 * Sem vírgula, o ponto é ambíguo e a heurística (documentada, testada em
 * tests/ledger/abertura-consolidado.test.ts) é:
 * - Agrupamento de milhar válido ("1.330", "12.345", "1.234.567": grupos
 *   de 3 dígitos depois do primeiro) → milhar: "1.330" = 1330. É o caso
 *   real da quantidade de DCRA11 no consolidado, que vem como TEXTO.
 * - Parte inteira zero ("0.067", preço unitário de provento com 3 casas)
 *   nunca é milhar → decimal: 0.067.
 * - Qualquer outro ponto ("38.50", "1.5", "1234.567") → decimal.
 * Limite conhecido: preço unitário em texto no formato "6.180" (6,18 com
 * 3 casas) seria lido como 6180. Nos arquivos da B3 o preço unitário vem
 * número tipado ou com vírgula; quem vem texto com ponto é a quantidade
 * ≥ 1000 — a heurística favorece esse caso real.
 */
export function parseNumberBR(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value == null) return null;
  let s = String(value).trim().replace(/R\$\s*/gi, '').replace(/\s+/g, '');
  if (!s || s === '-' || s === '--') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-') || s.startsWith('+')) {
    negative = negative || s.startsWith('-');
    s = s.slice(1);
  }
  if (s.includes(',')) {
    // Vírgula é o decimal; ponto é milhar.
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) {
    // Só ponto, em agrupamento de milhar: "1.330" = 1330 (quantidade).
    // "0.067" não casa (inteiro zero) e segue decimal, como deve ser.
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/**
 * Data para YYYY-MM-DD. Aceita Date (XLSX), "dd/mm/aaaa", "dd-mm-aaaa",
 * "aaaa-mm-dd" (com ou sem hora) e serial do Excel (dias desde 1899-12-30).
 */
export function parseDateBR(value: unknown): string | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    // Serial do Excel.
    const ms = Math.round((value - 25569) * 86400 * 1000);
    return parseDateBR(new Date(ms));
  }
  if (value == null) return null;
  const s = String(value).trim();
  let match = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (match) {
    const d = match[1]!.padStart(2, '0');
    const m = match[2]!.padStart(2, '0');
    return `${match[3]}-${m}-${d}`;
  }
  return null;
}

/**
 * Raiz de 4 caracteres: 4 letras (PETR, KNRI) ou letra+dígito+2 letras
 * (B3SA, da B3 S.A. — o dígito na raiz é exceção real da bolsa). Qualquer
 * outro padrão com dígito na raiz ("A1234", "AB123") é lixo e não casa.
 * Depois da raiz, o sufixo numérico de 1–2 dígitos (3/4 ação, 11
 * unit/FII, 34 BDR, 55 recibo…) e um eventual sufixo de uma letra
 * (fracionário "F").
 */
const TICKER_RE = /^((?:[A-Z]{4}|[A-Z]\d[A-Z]{2})\d{1,2})([A-Z])?\b/;

/**
 * Extrai o ticker de um campo "Produto" da B3 ("PETR4 - PETROLEO…") ou de
 * um código solto. Sufixo fracionário "F" é removido (PETR4F → PETR4);
 * outros sufixos de uma letra também caem (o ativo é o mesmo).
 * Devolve null para produto sem ticker (Tesouro, CDB, fundo…).
 */
export function extractTicker(product: unknown): string | null {
  if (product == null) return null;
  const s = String(product).trim().toUpperCase();
  const match = s.match(TICKER_RE);
  if (!match) return null;
  return match[1]!;
}

/**
 * Direito/recibo de subscrição — não é o ativo em si e nunca entra como
 * posição. Sufixos: 1/2 (direito ON/PN, ex. RAIZ1), 9/10 (recibo de
 * subscrição) e 12–16 (direitos de FII e emissões recentes, ex. RAIZ14,
 * RAIZ16, KNRI12). Ação/FII de verdade termina em 3–8, 11, 34, 39, 55…
 * Na posição do consolidado a coluna Tipo="Direito" também é conferida
 * (parseB3Posicao) — este padrão é a rede de segurança sem a coluna.
 */
export function isSubscriptionRight(symbol: string): boolean {
  return /^(?:[A-Z]{4}|[A-Z]\d[A-Z]{2})(1|2|9|10|12|13|14|15|16)$/.test(symbol);
}

/**
 * Tokeniza CSV detectando o separador (; , ou tab) pela primeira linha
 * não vazia, respeitando aspas duplas ("" = aspa escapada) e BOM.
 */
export function splitCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  const counts: Array<[string, number]> = [
    [';', (firstLine.match(/;/g) ?? []).length],
    [',', (firstLine.match(/,/g) ?? []).length],
    ['\t', (firstLine.match(/\t/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  const delimiter = counts[0]![1] > 0 ? counts[0]![0] : ';';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/**
 * Localiza a linha de cabeçalho (a B3 às vezes põe título/filtro acima) e
 * devolve mapa cabeçalho-normalizado → índice + linhas de dados com o
 * número da linha original (1-based) para mensagens de erro.
 */
export function tableFromRows(
  rows: unknown[][],
  isHeader: (normalizedHeaders: string[]) => boolean,
): { headers: Map<string, number>; data: Array<{ line: number; cells: unknown[] }> } | null {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const normalized = (rows[i] ?? []).map((c) => normalizeText(c));
    if (!isHeader(normalized)) continue;
    const headers = new Map<string, number>();
    normalized.forEach((h, idx) => {
      if (h && !headers.has(h)) headers.set(h, idx);
    });
    const data = rows
      .slice(i + 1)
      .map((cells, j) => ({ line: i + j + 2, cells }))
      .filter(({ cells }) => cells.some((c) => String(c ?? '').trim() !== ''));
    return { headers, data };
  }
  return null;
}

/** Lê uma célula por qualquer um dos nomes de cabeçalho aceitos. */
export function cell(
  headers: Map<string, number>,
  cells: unknown[],
  ...names: string[]
): unknown {
  for (const name of names) {
    const idx = headers.get(normalizeText(name));
    if (idx !== undefined) return cells[idx];
  }
  return undefined;
}
