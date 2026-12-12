/**
 * Modelo do livro-razão (Onda A, rodada 1): tipos puros de importação,
 * sem dependência de Firebase/React — tudo aqui é testável isolado.
 *
 * Decisão de modelagem: o Firestore só aceita transação BUY/SELL
 * (firestore.rules: isValidTransaction). Eventos corporativos entram como
 * BUY/SELL com preço 0 (ou custo atribuído, na bonificação) + `eventType`
 * para distinguir de compra/venda de verdade — importante para o futuro
 * isentômetro não contar grupamento como "venda".
 */

export type ImportSource =
  | 'b3-movimentacao'
  | 'b3-negociacao'
  | 'b3-proventos'
  | 'b3-consolidado'
  | 'csv-generico'
  | 'manual'
  // Correção guiada do diff (rodada 2): transação auditável lançada pelo
  // usuário para fechar com a posição oficial — nunca edição silenciosa.
  | 'ajuste-conferencia'
  // Provento sincronizado da brapi (salário de dividendos).
  | 'brapi';

export type LedgerEventType =
  | 'TRADE' // compra/venda de verdade
  | 'BONUS' // bonificação em ativos
  | 'SPLIT' // desdobramento
  | 'REVERSE_SPLIT' // grupamento
  | 'SUBSCRIPTION' // exercício de subscrição (entrada do ativo)
  | 'TRANSFER_IN' // transferência de custódia (entrada)
  | 'TRANSFER_OUT'; // transferência de custódia (saída)

export interface ImportedTransaction {
  symbol: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: number; // preço unitário (0 em evento sem custo)
  fees: number; // taxas/corretagem da operação (0 quando a fonte não informa)
  date: string; // YYYY-MM-DD
  source: ImportSource;
  eventType: LedgerEventType;
  /** Chave determinística de deduplicação (ver dedup.ts). */
  importKey: string;
  institution?: string;
  /** Rótulo original da movimentação (ex.: "Transferência - Liquidação"). */
  rawMovement?: string;
  /**
   * false = preço de referência sem custo real (abertura pelo fechamento
   * do consolidado). Ausente = custo conhecido (compra de verdade) —
   * exceto abertura legada b3-abertura:*, tratada como desconhecido.
   */
  costBasisKnown?: boolean;
}

export interface ImportedDividend {
  symbol: string;
  amount: number; // total recebido
  amountPerShare: number;
  quantity: number;
  date: string; // YYYY-MM-DD (pagamento)
  type: 'DIVIDEND' | 'JCP' | 'RENDIMENTO';
  status: 'PAID';
  source: ImportSource;
  importKey: string;
  institution?: string;
}

export interface OfficialPosition {
  symbol: string;
  quantity: number;
  /** Preço médio oficial, quando a fonte informa (a posição da B3 não traz). */
  averagePrice?: number;
  /** Preço de fechamento da posição oficial (valor de mercado, não custo). */
  closingPrice?: number;
  name?: string;
  institution?: string;
}

export interface ParseIssue {
  /** Linha do arquivo (1 = cabeçalho), quando conhecida. */
  line: number;
  message: string;
}

export type ImportKind =
  | 'b3-movimentacao'
  | 'b3-negociacao'
  | 'b3-posicao'
  | 'b3-proventos'
  | 'b3-consolidado'
  | 'csv-generico'
  | 'desconhecido';

export interface ImportResult {
  kind: ImportKind;
  transactions: ImportedTransaction[];
  dividends: ImportedDividend[];
  positions: OfficialPosition[];
  /** Linhas reconhecidas mas fora do escopo (renda fixa, direitos, opções…). */
  ignored: ParseIssue[];
  /** Linhas que deveriam importar mas estão inválidas. */
  errors: ParseIssue[];
  warnings: string[];
}

export function emptyImportResult(kind: ImportKind): ImportResult {
  return { kind, transactions: [], dividends: [], positions: [], ignored: [], errors: [], warnings: [] };
}
