/**
 * Correção do XLSX da Área do Investidor da B3: o arquivo real baixado em
 * 12/12/2026 declara `<dimension ref="A1"/>` mesmo tendo dezenas de linhas
 * e colunas. Leitores que confiam na dimensão (read-excel-file) leem só a
 * célula A1 e o importador rejeita o extrato como "formato desconhecido".
 *
 * Aqui reescrevemos a dimensão de cada aba a partir das células que
 * realmente existem no XML, antes de entregar o arquivo ao leitor.
 * Arquivo já correto passa intacto (mesma referência de bytes).
 */
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';

function columnLetters(index: number): string {
  let letters = '';
  let n = index;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Devolve o XML da aba com a dimensão corrigida, ou null se já estava certa. */
export function fixSheetDimension(xml: string): string | null {
  let maxRow = 0;
  let maxCol = 0;
  for (const match of xml.matchAll(/<c\s[^>]*\br="([A-Z]+)(\d+)"/g)) {
    maxCol = Math.max(maxCol, columnIndex(match[1]));
    maxRow = Math.max(maxRow, Number(match[2]));
  }
  if (maxRow === 0 || maxCol === 0) return null;
  const ref = `A1:${columnLetters(maxCol)}${maxRow}`;
  const current = xml.match(/<dimension\s+ref="([^"]*)"\s*\/>/);
  if (current?.[1] === ref) return null;
  if (current) return xml.replace(current[0], `<dimension ref="${ref}"/>`);
  return xml.replace(/(<worksheet[^>]*>)/, `$1<dimension ref="${ref}"/>`);
}

/** Corrige a dimensão das abas de um XLSX; devolve os bytes (originais se nada mudou). */
export function fixXlsxDimensions(bytes: Uint8Array): Uint8Array {
  const files = unzipSync(bytes);
  let changed = false;
  for (const [name, content] of Object.entries(files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const fixed = fixSheetDimension(strFromU8(content));
    if (fixed != null) {
      files[name] = strToU8(fixed);
      changed = true;
    }
  }
  return changed ? zipSync(files) : bytes;
}
