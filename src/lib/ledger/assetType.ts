/**
 * Classificação de tipo de ativo (ação × FII) a partir do ticker e,
 * quando disponível, do nome do produto no arquivo da B3.
 *
 * Regras (ordem importa):
 * 1. Nome do produto manda: "FUNDO/FII/FIAGRO/FDO INV" = FII;
 *    "S.A./S/A" (companhia) = ação. É o sinal mais confiável do
 *    extrato — ex.: "BBAS3 - BANCO DO BRASIL S/A" é ação,
 *    "FTCA11 - FYTO ... FIAGRO ..." é fundo.
 * 2. Sufixo de um dígito 3–8 (ON/PN/units fracionárias antigas):
 *    ação. BBAS3, PETR4, ITUB4, ALOS3, CXSE3, KLBN3.
 * 3. Sufixo 11: FII/FIAGRO na maioria, MAS units de companhias
 *    também terminam em 11 (TAEE11, KLBN11, SANB11...) e são ação.
 *    Lista de units conhecidas vence o padrão.
 * 4. Restante: ação.
 *
 * Nunca usar o tamanho do ticker: BBAS3 tem 5 caracteres e é ação
 * (foi o bug que classificava BBAS3 como FII).
 */

export type InferredAssetType = 'STOCK' | 'FII';

/** Units de companhias listadas (sufixo 11, mas são ação, não FII). */
export const KNOWN_UNITS = new Set([
  'TAEE11', // Taesa
  'KLBN11', // Klabin
  'SANB11', // Santander Brasil
  'BPAC11', // BTG Pactual
  'ALUP11', // Alupar
  'ENGI11', // Energisa
  'IGTI11', // Iguatemi
  'SAPR11', // Sanepar
  'SULA11', // SulAmérica (histórico)
  'TIET11', // AES Tietê (histórico)
  'ENBR11', // EDP Brasil (histórico)
  'BRKM11', // Braskem (histórico)
  'PCAR11', // Pão de Açúcar (histórico)
  'RAPT11', // Randon
  'POMO11', // Marcopolo (histórico)
  'USIM11', // Usiminas (histórico)
  'GGBR11', // Gerdau (histórico)
  'BBTG11', // BTG (histórico)
  'STBP11', // Santos Brasil (histórico)
  'ECOR11', // Ecorodovias (histórico)
  'MRFG11', // Marfrig (histórico)
  'BEEF11', // Minerva (histórico)
]);

const FUND_NAME = /\b(FUNDO|FII|FIAGRO|FDO\.?\s*INV|FUNDO DE INVESTIMENTO|FUND\.?\s*DE\s*INVEST)\b/;
const COMPANY_NAME = /\b(S\.?\s?A\.?|S\/A|COMPANHIA|CIA\.?)\b/;

/**
 * Raiz de 4 caracteres: 4 letras ou letra+dígito+2 letras (B3SA, da
 * B3 S.A. — mesma exceção do extractTicker em parseUtils). Sem isso
 * B3SA3 caía em A_CLASSIFICAR e, gravado como FII, o IR não corrigia.
 */
const TICKER_ROOT = '(?:[A-Z]{4}|[A-Z]\\d[A-Z]{2})';
const FRACTIONAL_RE = new RegExp(`^${TICKER_ROOT}\\d{1,2}F$`);

export function inferAssetType(
  symbol: string,
  productName?: string | null,
  hint?: InferredAssetType | null,
): InferredAssetType {
  if (hint) return hint;
  const c = classifyAssetType(symbol, productName);
  if (c === 'FII' || c === 'FIAGRO') return 'FII';
  if (c === 'A_CLASSIFICAR') {
    // Armazenamento só tem STOCK/FII: sufixo 11 sem nome mantém a
    // heurística FII na carteira, mas classifyAssetType expõe
    // A_CLASSIFICAR para a tela/IR não tratarem como certeza.
    let sym = (symbol || '').toUpperCase().trim();
    if (FRACTIONAL_RE.test(sym)) sym = sym.slice(0, -1);
    return new RegExp(`^${TICKER_ROOT}11$`).test(sym) ? 'FII' : 'STOCK';
  }
  return 'STOCK';
}

/** FIIs/FIAGROs mais negociados — fallback quando o nome não vem. */
export const KNOWN_FIIS = new Set([
  'HGLG11', 'MXRF11', 'KNRI11', 'XPLG11', 'VISC11', 'BTLG11', 'XPML11',
  'HGRU11', 'IRDM11', 'CPTS11', 'BCFF11', 'VILG11', 'BRCR11', 'JSRE11',
  'RECT11', 'VGIR11', 'VINO11', 'GARE11', 'SNEL11', 'XPSF11', 'DCRA11',
  'FTCA11', 'RURA11', 'RZAG11', 'KNCR11', 'KNHY11', 'MCCI11', 'RBRR11',
  'HGCR11', 'URPR11', 'DEVA11', 'TGAR11', 'TRXF11', 'ALZR11', 'PVBI11',
]);

/** ETFs conhecidos (sufixo 11, mas não são FII nem ação comum). */
export const KNOWN_ETFS = new Set([
  'BOVA11', 'BOVV11', 'IVVB11', 'SMAL11', 'ECOO11', 'GOVE11', 'DIVO11',
  'FIND11', 'MATB11', 'UTIL11', 'HASH11', 'QBTC11', 'ETHE11', 'NASD11',
  'SPXI11', 'WRLD11', 'GOLD11', 'ALUG11', 'PIBB11', 'ISUS11', 'XBOV11',
]);

export type AssetClassification =
  | 'ACAO'
  | 'FII'
  | 'FIAGRO'
  | 'ETF'
  | 'BDR'
  | 'A_CLASSIFICAR';

const ETF_NAME = /\b(ETF|ISHARES|IT NOW|INDEX|INDICE|ÍNDICE)\b/;
const UNIT_NAME = /\b(UNT|UNIT|UNITS)\b/;

/**
 * Cascata de classificação (validada com Claude, 12/12/2026):
 * 1) tipo/produto explícito do arquivo manda (nome normalizado);
 * 2) sufixo 3–8 = ação, 32–35 = BDR;
 * 3) sufixo 11 decide pelo nome: FIAGRO, ETF, FII/FDO INV IMOB,
 *    UNT/UNIT/S.A. = unit-ação;
 * 4) fallback listas curtas (units/ETFs/FIIs conhecidos);
 * 5) senão A_CLASSIFICAR — nunca chutar FII.
 */
export function classifyAssetType(
  symbol: string,
  productName?: string | null,
): AssetClassification {
  let sym = (symbol || '').toUpperCase().trim();
  if (FRACTIONAL_RE.test(sym)) sym = sym.slice(0, -1);

  // Sem acento: o nome da B3 mistura "AGRONEGOCIO" e "AGRONEGÓCIO",
  // "IMOBILIÁRIO" e "IMOBILIARIO" conforme a aba.
  const rawName = (productName || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  const name = rawName.includes(' - ')
    ? rawName.split(' - ').slice(1).join(' - ')
    : rawName;

  // 2) Sufixos inequívocos (antes do nome: BBAS3/B3SA3 nunca são FII).
  if (new RegExp(`^${TICKER_ROOT}3[2-5]$`).test(sym)) return 'BDR';
  if (new RegExp(`^${TICKER_ROOT}[3-8]$`).test(sym)) return 'ACAO';

  // 1+3) Nome explícito decide o sufixo 11.
  if (name) {
    // FIAGRO nem sempre escreve FIAGRO: o DCRA11 vem "DEVANT FDO INV
    // NAS CAD PROD AGRONEGOCIO". Fundo + agronegócio = FIAGRO; o sinal
    // de fundo evita pegar companhia agro (unit "… AGRONEGOCIO S.A.").
    if (/\bFIAGRO\b/.test(name) || (/\bAGRONEGOCIO\b/.test(name) && FUND_NAME.test(name))) {
      return 'FIAGRO';
    }
    if (ETF_NAME.test(name)) return 'ETF';
    if (FUND_NAME.test(name)) return 'FII';
    if (UNIT_NAME.test(name) || COMPANY_NAME.test(name)) return 'ACAO';
  }

  // 4) Listas curtas.
  if (KNOWN_UNITS.has(sym)) return 'ACAO';
  if (KNOWN_ETFS.has(sym)) return 'ETF';
  if (KNOWN_FIIS.has(sym)) return 'FII';

  // 5) Sem sinal confiável: não chuta.
  return 'A_CLASSIFICAR';
}
