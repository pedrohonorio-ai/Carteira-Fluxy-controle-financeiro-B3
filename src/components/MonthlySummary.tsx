import React, { useEffect, useMemo, useState } from 'react';
import { CalendarRange, Sparkles } from 'lucide-react';
import { Asset, Dividend, Transaction, UserProfile } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import { geminiService } from '../services/geminiService';
import {
  buildMonthlyFacts,
  canGenerateSummary,
  classValues,
  factsToText,
  monthLabel,
  previousMonth,
  pruneSummaryCache,
  todayInSaoPaulo,
} from '../lib/ledger';

/**
 * Resumo mensal IA no app (rodada 6) — "extrato explicado" do mês fechado.
 * O código calcula os fatos (núcleo puro); a IA só redige. Se a IA estiver
 * fora, a cota do mês já tiver sido usada ou a pós-checagem CVM descartar
 * a redação, mostra a versão só com fatos. Cota: 1 resumo/mês p/ todos no
 * beta; o resultado fica em cache no perfil (resumosMensais).
 */
export const MonthlySummary: React.FC<{
  assets: Asset[];
  transactions: Transaction[];
  dividends: Dividend[];
}> = ({ assets, transactions, dividends }) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  const month = useMemo(() => previousMonth(todayInSaoPaulo()), []);
  const cached = profile?.resumosMensais?.[month] ?? null;
  const hasData =
    transactions.length > 0 || dividends.length > 0 || (profile?.snapshotsDiarios?.length ?? 0) > 0;

  const factsText = useMemo(() => {
    if (!profile) return '';
    const stocksValue = assets
      .filter((a) => a.type === 'STOCK')
      .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0);
    const fiisValue = assets
      .filter((a) => a.type === 'FII')
      .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0);
    const facts = buildMonthlyFacts({
      month,
      snapshots: profile.snapshotsDiarios ?? [],
      transactions,
      dividends,
      assetTypes: Object.fromEntries(assets.map((a) => [a.symbol, a.type])),
      classValuesNow: classValues({
        stocksValue,
        fiisValue,
        manualAssets: profile.outrosAtivos,
      }),
      targets: profile.metasFaixas ?? null,
    });
    return factsToText(facts);
  }, [profile, assets, transactions, dividends, month]);

  async function handleGenerate() {
    const user = auth.currentUser;
    if (!user || !profile || busy) return;
    if (!canGenerateSummary(profile.resumosMensais, month)) return;
    setBusy(true);
    setError(null);
    try {
      const result = await geminiService.monthlySummary(month, factsText);
      const texto = result.texto?.trim() ? result.texto.trim() : factsText;
      const fonte = result.texto?.trim() ? ('ia' as const) : ('fatos' as const);
      await portfolioService.updateProfileSettings(user.uid, {
        resumosMensais: pruneSummaryCache({
          ...(profile.resumosMensais ?? {}),
          [month]: { texto, fonte, geradoEm: new Date().toISOString() },
        }),
      });
      void portfolioService.registrarAtivacao(user.uid, 'recebeu_resumo');
    } catch (e) {
      console.error('Resumo mensal falhou:', e);
      setError('Não consegui gerar o resumo agora. Tente de novo em instantes.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="relative bg-zinc-900/40 backdrop-blur-2xl border border-white/10 rounded-[2.5rem] p-6 md:p-8 shadow-2xl space-y-4">
      <header className="flex items-center gap-4">
        <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10">
          <CalendarRange className="text-emerald-500 w-6 h-6" />
        </div>
        <div>
          <h2 className="text-xl font-black text-white tracking-tight">
            Resumo de {monthLabel(month)}
          </h2>
          <p className="text-xs text-zinc-500 font-medium">
            Seu extrato explicado: números calculados pelo Fluxy, redação em português simples.
          </p>
        </div>
      </header>

      {!hasData && !cached && (
        <p className="text-sm text-zinc-400 leading-relaxed">
          Importe seu extrato da B3 primeiro — com o histórico na carteira, o resumo do mês
          fechado aparece aqui (1 por mês, incluído no beta).
        </p>
      )}

      {hasData && !cached && (
        <button
          onClick={handleGenerate}
          disabled={busy || !profile}
          className="flex items-center gap-3 bg-emerald-500 text-black font-black text-xs uppercase tracking-[0.2em] px-6 py-4 rounded-2xl hover:bg-emerald-400 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Sparkles size={16} />
          {busy ? 'Gerando seu resumo…' : `Gerar resumo de ${monthLabel(month)}`}
        </button>
      )}

      {error && <p className="text-sm text-red-400 font-medium">{error}</p>}

      {cached && (
        <div className="space-y-4">
          <div className="text-sm text-zinc-200 leading-relaxed whitespace-pre-line">
            {cached.texto}
          </div>
          <p className="text-[11px] text-zinc-500 font-medium">
            {cached.fonte === 'ia'
              ? 'Redigido por IA a partir dos números calculados pelo Fluxy (a IA não calcula nem inventa valores).'
              : 'Versão só com os números calculados pelo Fluxy.'}{' '}
            Resumo de organização com estimativas — não é recomendação de investimento nem
            apuração fiscal.
          </p>
          <details className="bg-white/5 border border-white/10 rounded-2xl p-4">
            <summary className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-400 cursor-pointer">
              Ver os números por trás do resumo
            </summary>
            <pre className="mt-3 text-xs text-zinc-400 whitespace-pre-wrap font-sans leading-relaxed">
              {factsText}
            </pre>
          </details>
        </div>
      )}
    </section>
  );
};
