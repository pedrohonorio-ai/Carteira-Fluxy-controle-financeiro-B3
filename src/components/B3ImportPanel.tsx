import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { Dividend, Transaction } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import {
  buildOpeningPlan,
  filterNewDividends,
  filterNewTransactions,
  inferOpeningReferenceDate,
  parseCsvText,
  parseNumberBR,
  parsePastedText,
  parseWorkbook,
  sanitizeSnapshot,
  type ImportResult,
} from '../lib/ledger';

const KIND_LABEL: Record<ImportResult['kind'], string> = {
  'b3-movimentacao': 'Extrato de movimentação da B3',
  'b3-negociacao': 'Extrato de negociação da B3',
  'b3-posicao': 'Posição oficial da B3 (conferência)',
  'b3-proventos': 'Proventos recebidos da B3',
  'b3-consolidado': 'Relatório consolidado da B3',
  'csv-generico': 'CSV no modelo do Fluxy',
  desconhecido: 'Formato não reconhecido',
};

interface B3ImportPanelProps {
  transactions: Transaction[];
  dividends?: Dividend[];
  compact?: boolean;
  onImported?: () => void;
}

/**
 * Importação oficial por arquivo. Não é sincronização automática:
 * a API da B3 é B2B/contratada e o Fluxy nunca pede a senha da B3.
 * O usuário baixa o extrato na Área do Investidor e confere a prévia
 * antes de qualquer gravação.
 */
export const B3ImportPanel: React.FC<B3ImportPanelProps> = ({
  transactions,
  dividends = [],
  compact = false,
  onImported,
}) => {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pastedText, setPastedText] = useState('');
  const [openingDate, setOpeningDate] = useState(() => new Date().toISOString().slice(0, 10));
  // Abertura de carteira pelo consolidado: data da posição e preço médio
  // editável por ativo (padrão = fechamento do arquivo).
  const [referenceDate, setReferenceDate] = useState('');
  const [openingPrices, setOpeningPrices] = useState<Record<string, string>>({});
  const [includeOpening, setIncludeOpening] = useState(true);

  useEffect(() => {
    if (!result || result.positions.length === 0) return;
    setReferenceDate(
      inferOpeningReferenceDate(result) ?? new Date().toISOString().slice(0, 10),
    );
    setOpeningPrices(
      Object.fromEntries(
        result.positions.map((p) => {
          const price = p.averagePrice ?? p.closingPrice;
          // Até 6 casas sem zeros à direita (0,169474 / 38,16).
          const text =
            price == null
              ? ''
              : price
                  .toFixed(6)
                  .replace(/0+$/, '')
                  .replace(/\.$/, '')
                  .replace('.', ',');
          return [p.symbol, text];
        }),
      ),
    );
    setIncludeOpening(true);
  }, [result]);

  const preview = useMemo(() => {
    if (!result) return null;
    const { fresh, duplicates } = filterNewTransactions(result.transactions, transactions);
    const divFilter = filterNewDividends(result.dividends, dividends);
    // Reconciliação da abertura: o já registrado inclui as operações
    // novas deste mesmo arquivo (ex. negociações do consolidado), para
    // não somar duas vezes; o plano filtra pela data de referência.
    const overrides = Object.fromEntries(
      Object.entries(openingPrices).map(([symbol, value]) => [
        symbol,
        parseNumberBR(value),
      ]),
    );
    const openingPlan =
      result.positions.length > 0 && referenceDate
        ? buildOpeningPlan(
            result.positions,
            [...transactions, ...fresh],
            referenceDate,
            overrides,
          )
        : null;
    return {
      fresh,
      duplicates,
      openingPlan,
      freshDividends: divFilter.fresh,
      duplicateDividends: divFilter.duplicates,
    };
  }, [result, transactions, dividends, referenceDate, openingPrices]);

  async function handleFile(file: File) {
    setBusy(true);
    setMessage(null);
    setError(null);
    setFileName(file.name);
    try {
      if (!/\.(xlsx|csv|txt|pdf)$/i.test(file.name)) {
        throw new Error('unsupported-file');
      }
      if (/\.xlsx$/i.test(file.name)) {
        const [{ default: readXlsxFile, readSheetNames }, { fixXlsxDimensions }] =
          await Promise.all([import('read-excel-file'), import('../lib/ledger/xlsxFix')]);
        // O XLSX da B3 declara dimensão A1 mesmo com dezenas de linhas;
        // sem a correção o leitor enxerga só a primeira célula.
        const blob = new Blob([
          fixXlsxDimensions(new Uint8Array(await file.arrayBuffer())) as BlobPart,
        ]);
        // Relatório consolidado tem várias abas (Posição, Proventos,
        // Negociações): lê todas e combina.
        const names = await readSheetNames(blob);
        const sheets = await Promise.all(
          names.map(async (name) => ({
            name,
            rows: (await readXlsxFile(blob, { sheet: name })) as unknown[][],
          })),
        );
        setResult(parseWorkbook(sheets));
      } else if (/\.pdf$/i.test(file.name)) {
        const { extractPdfText } = await import('../lib/ledger/pdfText');
        const text = await extractPdfText(file);
        const parsed = parsePastedText(text, openingDate);
        if (!text.trim() || parsed.kind === 'desconhecido' ||
            (parsed.transactions.length === 0 && parsed.dividends.length === 0)) {
          setError(
            'Não consegui ler os dados desse PDF (PDF de imagem/print não tem texto). ' +
              'Na Área do Investidor da B3, baixe o mesmo relatório em Excel (.xlsx) e envie aqui — nada foi gravado.',
          );
          setResult(null);
        } else {
          setResult(parsed);
        }
      } else {
        setResult(parseCsvText(await file.text()));
      }
    } catch (e) {
      console.error('Falha ao ler arquivo de importação:', e);
      setError(
        'Não consegui ler esse arquivo. Baixe novamente o extrato em Excel (.xlsx) ou CSV na Área do Investidor da B3 e tente outra vez — nada foi gravado.',
      );
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleImport() {
    const user = auth.currentUser;
    if (!user || !result || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const openingTransactions =
        includeOpening && preview.openingPlan ? preview.openingPlan.transactions : [];
      const outcome = await portfolioService.importLedger(
        user.uid,
        [...result.transactions, ...openingTransactions],
        result.dividends,
      );
      // A foto da posição também fica salva para a conferência guiada.
      if (result.positions.length > 0) {
        await portfolioService.updateProfileSettings(user.uid, {
          conferencia: sanitizeSnapshot({
            sourceLabel: KIND_LABEL[result.kind],
            fileName: fileName || undefined,
            importedAt: new Date().toISOString(),
            positions: result.positions,
            ignored: [],
            conferredAt: null,
          }),
        });
      }
      setMessage(
        `Importação concluída: ${outcome.addedTransactions} operações` +
          (outcome.addedOpeningTransactions > 0
            ? ` (incluindo ${outcome.addedOpeningTransactions} aberturas de carteira)`
            : '') +
          ` e ${outcome.addedDividends} proventos novos. ` +
          `${outcome.duplicateTransactions + outcome.duplicateDividends} já existiam e foram ignorados (sem duplicar).`,
      );
      void portfolioService.registrarAtivacao(user.uid, 'importou');
      setResult(null);
      setFileName('');
      onImported?.();
    } catch (e) {
      console.error('Falha na importação:', e);
      setError(
        'A importação falhou ao gravar. Nada foi duplicado — você pode tentar de novo com o mesmo arquivo.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSnapshot() {
    const user = auth.currentUser;
    if (!user || !result || result.positions.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await portfolioService.updateProfileSettings(user.uid, {
        conferencia: sanitizeSnapshot({
          sourceLabel: KIND_LABEL[result.kind],
          fileName: fileName || undefined,
          importedAt: new Date().toISOString(),
          positions: result.positions,
          ignored: [],
          conferredAt: null,
        }),
      });
      setMessage(
        'Posição oficial salva. A conferência compara o arquivo com seu histórico e guia a correção de cada divergência.',
      );
      setResult(null);
      setFileName('');
      onImported?.();
    } catch (e) {
      console.error('Falha ao salvar posição oficial:', e);
      setError('Não consegui salvar a posição oficial. Nada foi alterado — tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="bg-blue-500/5 border border-blue-500/10 p-5 md:p-6 rounded-[2rem] space-y-4">
        <div className="flex items-start gap-3">
          <ShieldCheck size={20} className="text-emerald-400 shrink-0 mt-0.5" />
          <p className="text-sm text-zinc-300 leading-relaxed">
            <strong className="text-white">Sem senha e sem sincronização automática.</strong>{' '}
            Você baixa o arquivo oficial na B3 e importa aqui. O Fluxy nunca pede sua senha da
            B3 e importar o mesmo arquivo duas vezes não duplica nada.
          </p>
        </div>
        <ol className="space-y-2 text-sm text-zinc-400 leading-relaxed list-none">
          <li>
            <strong className="text-zinc-200">1.</strong>{' '}
            <a
              href="https://www.investidor.b3.com.br/login"
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-400 underline font-bold hover:text-blue-300 inline-flex items-center gap-1"
            >
              Abra a Área do Investidor da B3 <ExternalLink size={13} />
            </a>{' '}
            e entre por lá.
          </li>
          <li>
            <strong className="text-zinc-200">2.</strong> Escolha o arquivo pelo objetivo:
            <span className="block mt-2 space-y-2">
              <span className="block bg-black/30 border border-white/10 rounded-2xl p-3">
                <strong className="text-zinc-100">Movimentação</strong> = o que aconteceu no
                período (compras, vendas e proventos). É o arquivo que monta seu histórico —
                baixe em <strong className="text-zinc-100">Extrato → Movimentação</strong>, no
                maior período disponível, em Excel.
              </span>
              <span className="block bg-black/30 border border-white/10 rounded-2xl p-3">
                <strong className="text-zinc-100">Consolidado / Posição</strong> = a foto da
                carteira completa (quantidade de cada ativo). É ele que monta sua carteira no
                Fluxy: a prévia mostra a abertura de cada ativo, já descontando o que você
                tiver lançado, e você ajusta o preço médio antes de confirmar.
              </span>
            </span>
            Pode importar os dois, em qualquer ordem: o que já existir é reconhecido e ignorado,
            sem duplicar.
          </li>
          <li>
            <strong className="text-zinc-200">3.</strong> Toque no botão verde{' '}
            <strong className="text-zinc-200">“Enviar arquivo da B3”</strong> abaixo, confira a
            prévia e só então confirme. Nada é gravado antes da sua confirmação.
          </li>
        </ol>
        <p className="text-xs text-zinc-500 leading-relaxed">
          Movimentação e Negociação são duas visões das mesmas operações (liquidação × negócio):
          prefira só a Movimentação. Se importar as duas, o Fluxy reconhece a mesma operação e
          ignora a repetida.
        </p>
      </div>

      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) void handleFile(file);
        }}
        className={`flex flex-col items-center justify-center gap-2 w-full min-h-[96px] px-6 py-6 rounded-3xl cursor-pointer transition-colors text-center shadow-lg shadow-emerald-500/20 active:scale-[0.99] ${
          dragging ? 'bg-emerald-400' : 'bg-emerald-500 hover:bg-emerald-400'
        }`}
      >
        <span className="flex items-center gap-3 text-zinc-950 text-lg md:text-xl font-black">
          <Upload size={28} strokeWidth={2.5} />
          {busy ? 'Lendo arquivo…' : 'Enviar arquivo da B3 (.xlsx)'}
        </span>
        <span className="text-emerald-950/80 text-sm font-semibold">
          {fileName
            ? `Arquivo escolhido: ${fileName} — toque para trocar`
            : 'Toque aqui e escolha o arquivo baixado da Área do Investidor. Também aceita PDF e CSV.'}
        </span>
        <input
          type="file"
          accept=".xlsx,.csv,.txt,.pdf"
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFile(file);
            e.target.value = '';
          }}
        />
      </label>

      <details className="bg-black/30 border border-white/10 rounded-3xl p-5">
        <summary className="cursor-pointer text-zinc-200 font-bold">
          Sem arquivo? Cole os dados ou cadastre posições rapidamente
        </summary>
        <div className="mt-4 space-y-4">
          <p className="text-sm text-zinc-400 leading-relaxed">
            Cole uma tabela copiada da B3/planilha ou uma posição por linha no formato{' '}
            <code className="text-emerald-400">PETR4 100 38,50</code> (ticker, quantidade e
            preço médio). Posições simples entram como saldo inicial manual na data abaixo —
            ótimo para testar grátis, mas não substituem o histórico oficial para IR.
          </p>
          <textarea
            value={pastedText}
            onChange={(e) => setPastedText(e.target.value)}
            placeholder={'PETR4 100 38,50\nMXRF11 200 10,25'}
            className="w-full h-32 bg-zinc-950/70 border border-zinc-800 rounded-2xl p-4 text-zinc-200 font-mono text-sm focus:outline-none focus:border-emerald-500/60"
          />
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-zinc-400">
              Data do saldo inicial
              <input
                type="date"
                value={openingDate}
                onChange={(e) => setOpeningDate(e.target.value)}
                className="mt-1 block bg-zinc-950/70 border border-zinc-800 rounded-xl px-3 py-2 text-zinc-200"
              />
            </label>
            <button
              type="button"
              disabled={busy || !pastedText.trim()}
              onClick={() => {
                setMessage(null);
                setError(null);
                setFileName('Texto colado');
                setResult(parsePastedText(pastedText, openingDate));
              }}
              className="bg-white/10 hover:bg-white/15 text-white font-black px-6 py-3 rounded-2xl uppercase tracking-widest text-xs disabled:opacity-40"
            >
              Analisar texto colado
            </button>
          </div>
        </div>
      </details>

      {message && (
        <p className="flex items-start gap-2 text-emerald-400 font-medium" role="status">
          <CheckCircle2 size={20} className="shrink-0 mt-0.5" /> {message}
        </p>
      )}
      {error && (
        <p className="flex items-start gap-2 text-red-400 font-medium" role="alert">
          <AlertTriangle size={20} className="shrink-0 mt-0.5" /> {error}
        </p>
      )}

      {result && preview && (
        <div className="space-y-5 border-t border-white/10 pt-5">
          <div>
            <h3 className="text-white font-black">{KIND_LABEL[result.kind]}</h3>
            <p className="text-zinc-500 text-sm mt-1">
              Prévia do arquivo — nada foi gravado ainda.
            </p>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center">
            {[
              ['Operações novas', preview.fresh.length],
              ['Proventos novos', preview.freshDividends.length],
              [
                'Aberturas de carteira',
                includeOpening ? (preview.openingPlan?.transactions.length ?? 0) : 0,
              ],
              [
                'Já existentes / cobertos',
                preview.duplicates.length + preview.duplicateDividends.length,
              ],
            ].map(([label, value]) => (
              <div key={label} className="bg-black/40 border border-white/10 rounded-2xl p-4">
                <div className="text-2xl font-black text-white">{value}</div>
                <div className="text-[11px] uppercase tracking-widest text-zinc-500">{label}</div>
              </div>
            ))}
          </div>

          {preview.duplicates.length + preview.duplicateDividends.length > 0 && (
            <p className="text-amber-400 text-sm flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              {preview.duplicates.length + preview.duplicateDividends.length} já importados
              serão ignorados (mesma operação/provento de outro arquivo ou importação anterior)
              — nada duplica.
            </p>
          )}

          {result.warnings.map((w) => (
            <p key={w} className="text-amber-400 text-sm flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" /> {w}
            </p>
          ))}

          {preview.openingPlan && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-4">
                <div>
                  <h4 className="text-white font-black">Abertura da carteira</h4>
                  <p className="text-zinc-500 text-sm mt-1 max-w-xl">
                    Cada ativo entra com a diferença entre a posição do arquivo e o que já
                    está registrado até a data da posição — nada soma duas vezes, e compras
                    posteriores a essa data continuam por cima.
                  </p>
                </div>
                <label className="text-sm text-zinc-400">
                  Data da posição (consolidado)
                  <input
                    type="date"
                    value={referenceDate}
                    onChange={(e) => setReferenceDate(e.target.value)}
                    className="mt-1 block bg-zinc-950/70 border border-zinc-800 rounded-xl px-3 py-2 text-zinc-200"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm text-zinc-300 pb-2">
                  <input
                    type="checkbox"
                    checked={includeOpening}
                    onChange={(e) => setIncludeOpening(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500"
                  />
                  Montar a carteira (lançar as aberturas)
                </label>
              </div>
              <p className="text-amber-400 text-sm flex items-start gap-2">
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                O preço médio abaixo começa pelo preço de fechamento do arquivo — preço de
                fechamento não é seu custo real. Ajuste se souber o preço médio da corretora;
                sem ajuste, lucro e imposto de renda partem do fechamento.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-zinc-500 uppercase text-[11px] tracking-widest">
                      <th className="py-2 pr-4">Ativo</th>
                      <th className="py-2 pr-4">Posição do arquivo</th>
                      <th className="py-2 pr-4">Já registrado</th>
                      <th className="py-2 pr-4">Abertura a lançar</th>
                      <th className="py-2 pr-4">Preço médio (R$)</th>
                      <th className="py-2">Situação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.openingPlan.rows.map((row) => (
                      <tr key={row.symbol} className="border-t border-white/5 align-top">
                        <td className="py-2 pr-4 font-black text-white">{row.symbol}</td>
                        <td className="py-2 pr-4 text-zinc-300">{row.fileQuantity}</td>
                        <td className="py-2 pr-4 text-zinc-300">{row.registeredQuantity}</td>
                        <td className="py-2 pr-4 text-zinc-100 font-bold">
                          {row.status === 'abertura' ? row.openingQuantity : '—'}
                        </td>
                        <td className="py-2 pr-4">
                          <input
                            inputMode="decimal"
                            aria-label={`Preço médio de ${row.symbol}`}
                            value={openingPrices[row.symbol] ?? ''}
                            disabled={row.status !== 'abertura' && row.status !== 'sem-preco'}
                            onChange={(e) =>
                              setOpeningPrices((prev) => ({
                                ...prev,
                                [row.symbol]: e.target.value,
                              }))
                            }
                            className="w-24 bg-zinc-950/70 border border-zinc-800 rounded-lg px-2 py-1 text-zinc-200 disabled:opacity-40"
                          />
                        </td>
                        <td className="py-2">
                          {row.status === 'abertura' ? (
                            <span className="text-emerald-400">{row.message}</span>
                          ) : row.status === 'ja-confere' ? (
                            <span className="text-zinc-400">{row.message}</span>
                          ) : (
                            <span className="text-amber-400">{row.message}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {(result.ignored.length > 0 || result.errors.length > 0) && (
            <details className="text-sm text-zinc-400">
              <summary className="cursor-pointer font-bold text-zinc-300">
                Linhas ignoradas ou com erro ({result.ignored.length + result.errors.length})
              </summary>
              <ul className="mt-2 space-y-1 list-disc pl-5">
                {[...result.errors, ...result.ignored].slice(0, 30).map((issue, i) => (
                  <li key={i}>
                    Linha {issue.line}: {issue.message}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {(result.transactions.length > 0 ||
            result.dividends.length > 0 ||
            result.positions.length > 0) && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={
                  busy ||
                  (preview.fresh.length === 0 &&
                    preview.freshDividends.length === 0 &&
                    (!includeOpening ||
                      (preview.openingPlan?.transactions.length ?? 0) === 0) &&
                    result.positions.length === 0)
                }
                onClick={() => void handleImport()}
                className="w-full sm:w-auto bg-emerald-500 text-black font-black px-8 py-4 rounded-2xl uppercase tracking-widest text-sm disabled:opacity-40 hover:bg-emerald-400 transition-colors inline-flex items-center justify-center gap-2"
              >
                <Upload size={17} /> {busy ? 'Importando…' : 'Confirmar importação'}
              </button>
              {result.positions.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveSnapshot()}
                    className="bg-white/10 hover:bg-white/15 text-white font-black px-6 py-4 rounded-2xl uppercase tracking-widest text-xs disabled:opacity-40"
                  >
                    Só salvar para conferir
                  </button>
                  <span className="text-zinc-500 text-sm max-w-md">
                    Confirmar grava operações, proventos e as aberturas acima, e guarda a foto
                    da posição para a conferência guiada.
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
