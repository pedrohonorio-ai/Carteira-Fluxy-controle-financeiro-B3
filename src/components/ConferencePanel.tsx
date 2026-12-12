import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BadgeCheck, CheckCircle2, EyeOff, Undo2, Wrench } from 'lucide-react';
import { Transaction, UserProfile } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import {
  buildCorrection,
  buildInverseCorrection,
  computePositions,
  conferenceState,
  diffPositions,
  sanitizeSnapshot,
  suggestCorrections,
  type CorrectionKind,
  type CorrectionSuggestion,
  type ImportedTransaction,
  type OfficialSnapshot,
  type PositionDiff,
} from '../lib/ledger';

/**
 * Conferência com a posição oficial (Onda A, rodada 2): diff persistente
 * contra a última posição importada, correção guiada por divergência
 * (lançamento auditável e reversível, nunca edição silenciosa), ignorar
 * com registro e selo "carteira conferida em <data>" quando o diff zera.
 */

interface FormState {
  kind: Exclude<CorrectionKind, 'IGNORE'>;
  label: string;
  quantity: string;
  price: string;
  factor: string;
  date: string;
  note: string;
}

const fmtQty = (n: number) =>
  n.toLocaleString('pt-BR', { maximumFractionDigits: 6 });
const fmtMoney = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('pt-BR');
};
const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));

export const ConferencePanel: React.FC<{ transactions: Transaction[] }> = ({ transactions }) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [forms, setForms] = useState<Record<string, FormState | null>>({});
  const [busySymbol, setBusySymbol] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [applied, setApplied] = useState<
    { correction: ImportedTransaction & { note: string }; label: string }[]
  >([]);
  const sealGuard = useRef<string>('');

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  const snapshot: OfficialSnapshot | null = profile?.conferencia ?? null;

  const diffs = useMemo(
    () =>
      snapshot
        ? diffPositions(computePositions(transactions), snapshot.positions)
        : [],
    [snapshot, transactions],
  );
  const state = useMemo(
    () => conferenceState(diffs, snapshot?.ignored ?? []),
    [diffs, snapshot],
  );

  async function saveSnapshot(next: OfficialSnapshot) {
    const user = auth.currentUser;
    if (!user) return;
    await portfolioService.updateProfileSettings(user.uid, {
      conferencia: sanitizeSnapshot(next),
    });
  }

  // Selo: grava quando o diff zera; limpa se uma nova divergência abrir.
  useEffect(() => {
    if (!snapshot || diffs.length === 0) return;
    const key = `${snapshot.importedAt}|${state.isConferred}|${snapshot.conferredAt ?? ''}`;
    if (sealGuard.current === key) return;
    if (state.isConferred && !snapshot.conferredAt) {
      sealGuard.current = key;
      void saveSnapshot({ ...snapshot, conferredAt: new Date().toISOString() }).catch(() => {});
      // Marco de ativação: carteira conferida (só com consentimento).
      const user = auth.currentUser;
      if (user) void portfolioService.registrarAtivacao(user.uid, 'conferiu');
    } else if (!state.isConferred && snapshot.conferredAt) {
      sealGuard.current = key;
      void saveSnapshot({ ...snapshot, conferredAt: null }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, diffs.length, state.isConferred]);

  function openForm(diff: PositionDiff, suggestion: CorrectionSuggestion) {
    if (suggestion.kind === 'IGNORE') {
      void ignore(diff);
      return;
    }
    setError(null);
    setForms((f) => ({
      ...f,
      [diff.symbol]: {
        kind: suggestion.kind as FormState['kind'],
        label: suggestion.label,
        quantity: String(suggestion.quantity),
        price: suggestion.price ? String(suggestion.price).replace('.', ',') : '',
        factor: suggestion.factor ? String(suggestion.factor) : '',
        date: today(),
        note: '',
      },
    }));
  }

  async function ignore(diff: PositionDiff) {
    if (!snapshot) return;
    setBusySymbol(diff.symbol);
    setError(null);
    try {
      await saveSnapshot({
        ...snapshot,
        ignored: [
          ...snapshot.ignored.filter((i) => i.symbol !== diff.symbol),
          { symbol: diff.symbol, registeredAt: new Date().toISOString() },
        ],
      });
      setMessage(`Divergência de ${diff.symbol} ignorada com registro — dá para desfazer abaixo.`);
    } catch {
      setError('Não consegui registrar. Tente de novo.');
    } finally {
      setBusySymbol(null);
    }
  }

  async function unignore(symbol: string) {
    if (!snapshot) return;
    setBusySymbol(symbol);
    try {
      await saveSnapshot({
        ...snapshot,
        ignored: snapshot.ignored.filter((i) => i.symbol !== symbol),
        conferredAt: null,
      });
    } catch {
      setError('Não consegui desfazer. Tente de novo.');
    } finally {
      setBusySymbol(null);
    }
  }

  async function applyForm(diff: PositionDiff) {
    const form = forms[diff.symbol];
    const user = auth.currentUser;
    if (!form || !user) return;
    setBusySymbol(diff.symbol);
    setError(null);
    setMessage(null);
    try {
      const correction = buildCorrection({
        symbol: diff.symbol,
        kind: form.kind,
        quantity: parseNum(form.quantity),
        price: form.price ? parseNum(form.price) : 0,
        factor: form.factor ? parseNum(form.factor) : null,
        date: form.date,
        nonce: `${Date.now()}`,
        note: form.note || undefined,
      });
      await portfolioService.applyCorrection(user.uid, correction);
      setApplied((a) => [{ correction, label: form.label }, ...a]);
      setForms((f) => ({ ...f, [diff.symbol]: null }));
      setMessage(
        `Ajuste lançado: ${form.label} de ${diff.symbol} (${fmtQty(correction.quantity)} cotas). ` +
          'Fica no histórico como transação auditável — dá para desfazer abaixo.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não consegui lançar o ajuste. Tente de novo.');
    } finally {
      setBusySymbol(null);
    }
  }

  async function undoApplied(index: number) {
    const user = auth.currentUser;
    const item = applied[index];
    if (!user || !item) return;
    setBusySymbol(item.correction.symbol);
    setError(null);
    try {
      const inverse = buildInverseCorrection(item.correction, today(), `${Date.now()}`);
      await portfolioService.applyCorrection(user.uid, inverse);
      setApplied((a) => a.filter((_, i) => i !== index));
      setMessage(`Ajuste de ${item.correction.symbol} desfeito com lançamento inverso (nada foi apagado).`);
    } catch {
      setError('Não consegui desfazer. Tente de novo.');
    } finally {
      setBusySymbol(null);
    }
  }

  const closingPriceOf = (symbol: string) =>
    snapshot?.positions.find((p) => p.symbol === symbol)?.closingPrice ?? null;

  return (
    <section className="bg-zinc-900/40 border border-white/10 rounded-[2rem] p-6 md:p-8 space-y-5">
      <h2 className="text-white font-black uppercase tracking-widest text-sm flex items-center gap-2">
        <Wrench size={18} className="text-emerald-500" /> Conferência com a posição oficial
      </h2>

      {!snapshot && (
        <p className="text-zinc-500 text-sm leading-relaxed">
          Importe o arquivo de <strong className="text-zinc-300">Posição</strong> da Área do
          Investidor da B3 acima e salve como posição oficial. O Fluxy compara com o seu
          histórico ativo a ativo e guia a correção de cada divergência — sempre com lançamento
          auditável e reversível, nunca editando o passado em silêncio.
        </p>
      )}

      {snapshot && (
        <>
          <p className="text-zinc-500 text-sm">
            Posição oficial: <strong className="text-zinc-300">{snapshot.sourceLabel}</strong>
            {snapshot.fileName ? ` (${snapshot.fileName})` : ''}, importada em{' '}
            {fmtDate(snapshot.importedAt)} · {snapshot.positions.length} ativos.
          </p>

          {state.isConferred ? (
            <div className="flex items-start gap-3 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-5">
              <BadgeCheck size={28} className="text-emerald-400 shrink-0" />
              <div>
                <p className="text-emerald-300 font-black text-lg leading-tight">
                  Carteira conferida em {fmtDate(snapshot.conferredAt ?? new Date().toISOString())}
                </p>
                <p className="text-emerald-200/70 text-sm mt-1">
                  Seu histórico fecha com a posição oficial de {fmtDate(snapshot.importedAt)} (
                  {snapshot.sourceLabel}).
                  {state.ignoredDiffs.length > 0 &&
                    ` ${state.ignoredDiffs.length} divergência(s) ignorada(s) com registro, listada(s) abaixo.`}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-amber-400 text-sm flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              {state.open.length} divergência(s) aberta(s) contra a posição oficial. Resolva uma
              a uma: evento corporativo, compra/venda faltante ou ignorar com registro.
            </p>
          )}

          {message && (
            <p className="flex items-start gap-2 text-emerald-400 font-medium text-sm">
              <CheckCircle2 size={18} className="shrink-0 mt-0.5" /> {message}
            </p>
          )}
          {error && (
            <p className="flex items-start gap-2 text-red-400 font-medium text-sm">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" /> {error}
            </p>
          )}

          <div className="space-y-4">
            {state.open.map((diff) => {
              const suggestions = suggestCorrections(diff, {
                closingPrice: closingPriceOf(diff.symbol),
              });
              const form = forms[diff.symbol];
              const busy = busySymbol === diff.symbol;
              return (
                <article
                  key={diff.symbol}
                  className="bg-black/40 border border-white/10 rounded-3xl p-5 space-y-4"
                >
                  <header className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <span className="text-xl font-black text-white">{diff.symbol}</span>
                    <span className="text-zinc-400 text-sm">
                      Seu histórico: <strong className="text-zinc-200">{fmtQty(diff.computedQuantity)}</strong>
                      {' · '}Oficial: <strong className="text-zinc-200">{fmtQty(diff.officialQuantity)}</strong>
                      {' · '}Diferença:{' '}
                      <strong className={diff.quantityDelta > 0 ? 'text-emerald-400' : 'text-amber-400'}>
                        {diff.quantityDelta > 0 ? '+' : ''}
                        {fmtQty(diff.quantityDelta)}
                      </strong>
                    </span>
                    {diff.computedAveragePrice != null && (
                      <span className="text-zinc-500 text-sm">
                        Custo médio calculado: {fmtMoney(diff.computedAveragePrice)}
                        {diff.officialAveragePrice != null &&
                          ` · oficial: ${fmtMoney(diff.officialAveragePrice)}`}
                      </span>
                    )}
                  </header>
                  {diff.probableCause && (
                    <p className="text-zinc-400 text-sm">{diff.probableCause}</p>
                  )}

                  {!form && (
                    <div className="flex flex-wrap gap-2">
                      {suggestions.map((s) => (
                        <button
                          key={s.kind}
                          type="button"
                          disabled={busy}
                          title={s.description}
                          onClick={() => openForm(diff, s)}
                          className={
                            s.recommended
                              ? 'bg-emerald-500 text-black font-black px-4 py-2.5 rounded-xl text-sm disabled:opacity-40 hover:bg-emerald-400 transition-colors'
                              : 'bg-white/5 border border-white/15 text-zinc-200 font-bold px-4 py-2.5 rounded-xl text-sm disabled:opacity-40 hover:border-emerald-500/60 transition-colors'
                          }
                        >
                          {s.label}
                          {s.recommended ? ' · provável' : ''}
                        </button>
                      ))}
                    </div>
                  )}

                  {form && (
                    <div className="space-y-3 border-t border-white/10 pt-4">
                      <p className="text-zinc-300 font-bold text-sm">
                        {form.label} — confira antes de lançar
                      </p>
                      <p className="text-zinc-500 text-sm">
                        {suggestions.find((s) => s.kind === form.kind)?.description}
                      </p>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {(form.kind === 'SPLIT' || form.kind === 'REVERSE_SPLIT') && (
                          <label className="text-xs uppercase tracking-widest text-zinc-500 space-y-1">
                            Fator (×1)
                            <input
                              value={form.factor}
                              inputMode="decimal"
                              onChange={(e) => {
                                const factor = parseNum(e.target.value);
                                const quantity =
                                  factor > 1
                                    ? form.kind === 'SPLIT'
                                      ? diff.computedQuantity * (factor - 1)
                                      : diff.computedQuantity * (1 - 1 / factor)
                                    : NaN;
                                setForms((f) => ({
                                  ...f,
                                  [diff.symbol]: {
                                    ...form,
                                    factor: e.target.value,
                                    quantity: Number.isFinite(quantity)
                                      ? String(Math.round(quantity * 1e6) / 1e6)
                                      : form.quantity,
                                  },
                                }));
                              }}
                              className="w-full bg-black/60 border border-white/15 rounded-xl px-3 py-2.5 text-white text-sm"
                            />
                          </label>
                        )}
                        <label className="text-xs uppercase tracking-widest text-zinc-500 space-y-1">
                          Quantidade
                          <input
                            value={form.quantity}
                            inputMode="decimal"
                            onChange={(e) =>
                              setForms((f) => ({ ...f, [diff.symbol]: { ...form, quantity: e.target.value } }))
                            }
                            className="w-full bg-black/60 border border-white/15 rounded-xl px-3 py-2.5 text-white text-sm"
                          />
                        </label>
                        {form.kind !== 'SPLIT' && form.kind !== 'REVERSE_SPLIT' && (
                          <label className="text-xs uppercase tracking-widest text-zinc-500 space-y-1">
                            {form.kind === 'BONUS' ? 'Custo atribuído/cota (R$)' : 'Preço da operação (R$)'}
                            <input
                              value={form.price}
                              inputMode="decimal"
                              placeholder="0,00"
                              onChange={(e) =>
                                setForms((f) => ({ ...f, [diff.symbol]: { ...form, price: e.target.value } }))
                              }
                              className="w-full bg-black/60 border border-white/15 rounded-xl px-3 py-2.5 text-white text-sm"
                            />
                          </label>
                        )}
                        <label className="text-xs uppercase tracking-widest text-zinc-500 space-y-1">
                          Data do evento/operação
                          <input
                            type="date"
                            value={form.date}
                            onChange={(e) =>
                              setForms((f) => ({ ...f, [diff.symbol]: { ...form, date: e.target.value } }))
                            }
                            className="w-full bg-black/60 border border-white/15 rounded-xl px-3 py-2.5 text-white text-sm"
                          />
                        </label>
                        <label className="text-xs uppercase tracking-widest text-zinc-500 space-y-1 col-span-2 md:col-span-1">
                          Observação (opcional)
                          <input
                            value={form.note}
                            onChange={(e) =>
                              setForms((f) => ({ ...f, [diff.symbol]: { ...form, note: e.target.value } }))
                            }
                            className="w-full bg-black/60 border border-white/15 rounded-xl px-3 py-2.5 text-white text-sm"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void applyForm(diff)}
                          className="bg-emerald-500 text-black font-black px-5 py-3 rounded-xl text-sm uppercase tracking-widest disabled:opacity-40 hover:bg-emerald-400 transition-colors"
                        >
                          {busy ? 'Lançando…' : 'Lançar ajuste auditável'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setForms((f) => ({ ...f, [diff.symbol]: null }))}
                          className="bg-white/5 border border-white/15 text-zinc-200 font-bold px-5 py-3 rounded-xl text-sm disabled:opacity-40"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {state.ignoredDiffs.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-zinc-300 font-black uppercase tracking-widest text-xs flex items-center gap-2">
                <EyeOff size={14} /> Ignoradas com registro
              </h3>
              {state.ignoredDiffs.map((diff) => {
                const record = snapshot.ignored.find((i) => i.symbol === diff.symbol);
                return (
                  <div
                    key={diff.symbol}
                    className="flex flex-wrap items-center gap-3 bg-black/30 border border-white/5 rounded-2xl px-4 py-3 text-sm"
                  >
                    <span className="font-black text-zinc-300">{diff.symbol}</span>
                    <span className="text-zinc-500">
                      histórico {fmtQty(diff.computedQuantity)} × oficial{' '}
                      {fmtQty(diff.officialQuantity)}
                      {record ? ` · ignorada em ${fmtDate(record.registeredAt)}` : ''}
                    </span>
                    <button
                      type="button"
                      disabled={busySymbol === diff.symbol}
                      onClick={() => void unignore(diff.symbol)}
                      className="ml-auto text-emerald-400 font-bold hover:underline disabled:opacity-40 flex items-center gap-1"
                    >
                      <Undo2 size={14} /> Reabrir
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {applied.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-zinc-300 font-black uppercase tracking-widest text-xs">
                Ajustes lançados nesta sessão
              </h3>
              {applied.map((item, i) => (
                <div
                  key={item.correction.importKey}
                  className="flex flex-wrap items-center gap-3 bg-black/30 border border-white/5 rounded-2xl px-4 py-3 text-sm"
                >
                  <span className="font-black text-zinc-300">{item.correction.symbol}</span>
                  <span className="text-zinc-500">
                    {item.label} · {fmtQty(item.correction.quantity)} cotas ·{' '}
                    {fmtDate(item.correction.date)}
                  </span>
                  <button
                    type="button"
                    disabled={busySymbol === item.correction.symbol}
                    onClick={() => void undoApplied(i)}
                    className="ml-auto text-emerald-400 font-bold hover:underline disabled:opacity-40 flex items-center gap-1"
                  >
                    <Undo2 size={14} /> Desfazer
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
};
