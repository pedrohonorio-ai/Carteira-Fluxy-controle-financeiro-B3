import React, { useEffect, useMemo, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { Asset, Dividend, Transaction, UserProfile } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import { ConferencePanel } from './ConferencePanel';
import { B3ImportPanel } from './B3ImportPanel';
import {
  computePositions,
  dividendsToCsv,
  manualAssetsToCsv,
  portfolioToJson,
  positionsToCsv,
  transactionsToCsv,
} from '../lib/ledger';

interface ImportExportProps {
  assets: Asset[];
  transactions: Transaction[];
  dividends: Dividend[];
}

function download(filename: string, content: string, type = 'text/csv;charset=utf-8') {
  const blob = new Blob(['\ufeff' + content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const ImportExport: React.FC<ImportExportProps> = ({ assets, transactions, dividends }) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);

  // Perfil p/ a exportação total incluir metas, conferência e outros
  // ativos (anti lock-in completo — rodada 3).
  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  const positions = useMemo(() => computePositions(transactions), [transactions]);

  const today = new Date().toISOString().slice(0, 10);
  const currentPrices = Object.fromEntries(assets.map((a) => [a.symbol, a.currentPrice]));

  return (
    <div className="space-y-8 pb-20">
      <header className="space-y-4">
        <div className="flex items-center gap-4">
          <div className="h-1 w-12 bg-emerald-500 rounded-full" />
          <span className="text-[10px] font-black text-emerald-500 uppercase tracking-[0.4em]">
            Livro-razão conferido
          </span>
        </div>
        <h1 className="text-4xl md:text-6xl font-black text-white tracking-tighter leading-none">
          IMPORTAR<span className="text-emerald-500">/</span>EXPORTAR
        </h1>
        <p className="text-zinc-500 font-medium text-lg max-w-3xl leading-relaxed">
          Baixe o extrato oficial na Área do Investidor da B3 e importe o arquivo aqui — sem
          senha, sem sincronização automática e sem duplicar ao importar de novo. E seus dados
          são seus: exporte tudo quando quiser.
        </p>
      </header>

      <section className="bg-zinc-900/40 border border-white/10 rounded-[2rem] p-6 md:p-8 space-y-5">
        <h2 className="text-white font-black uppercase tracking-widest text-sm flex items-center gap-2">
          <Upload size={18} className="text-emerald-500" /> Importar da B3
        </h2>
        <B3ImportPanel transactions={transactions} dividends={dividends} />
        <div className="text-zinc-500 text-sm space-y-1 border-t border-white/10 pt-4">
          <p>
            <strong className="text-zinc-300">Alternativa — modelo CSV do Fluxy:</strong>{' '}
            <code className="text-emerald-400">data;ticker;tipo;quantidade;preco;taxas</code>{' '}
            (tipo: compra ou venda; data dd/mm/aaaa; taxas opcional).
          </p>
          <button
            type="button"
            className="text-emerald-400 font-bold hover:underline"
            onClick={() =>
              download(
                'modelo-fluxy.csv',
                'data;ticker;tipo;quantidade;preco;taxas\n15/01/2026;PETR4;compra;100;38,50;5,00\n',
              )
            }
          >
            Baixar modelo de exemplo
          </button>
        </div>
      </section>

      <ConferencePanel transactions={transactions} />

      <section className="bg-zinc-900/40 border border-white/10 rounded-[2rem] p-6 md:p-8 space-y-5">
        <h2 className="text-white font-black uppercase tracking-widest text-sm flex items-center gap-2">
          <Download size={18} className="text-emerald-500" /> Exportar tudo (seus dados são seus)
        </h2>
        <p className="text-zinc-500 text-sm">
          {transactions.length} operações, {positions.filter((p) => p.quantity > 0).length}{' '}
          posições, {dividends.length} proventos e {profile?.outrosAtivos?.length ?? 0} outros
          ativos. O JSON leva também suas metas (renda e faixas), a conferência e o histórico
          diário do patrimônio. O CSV de
          operações usa o mesmo modelo da importação — dá para sair e voltar sem perda.
        </p>
        <div className="flex flex-wrap gap-3">
          {[
            ['Operações (CSV)', () => download(`fluxy-operacoes-${today}.csv`, transactionsToCsv(transactions))],
            ['Posições (CSV)', () => download(`fluxy-posicoes-${today}.csv`, positionsToCsv(positions, currentPrices))],
            ['Proventos (CSV)', () => download(`fluxy-proventos-${today}.csv`, dividendsToCsv(dividends))],
            [
              'Outros ativos (CSV)',
              () =>
                download(
                  `fluxy-outros-ativos-${today}.csv`,
                  manualAssetsToCsv(profile?.outrosAtivos ?? []),
                ),
            ],
            [
              'Tudo (JSON)',
              () =>
                download(
                  `fluxy-carteira-${today}.json`,
                  portfolioToJson(transactions, positions, dividends, new Date(), {
                    metaRendaMensal: profile?.metaRendaMensal,
                    metasFaixas: profile?.metasFaixas,
                    outrosAtivos: profile?.outrosAtivos,
                    conferencia: profile?.conferencia ?? undefined,
                    snapshotsDiarios: profile?.snapshotsDiarios,
                  }),
                  'application/json;charset=utf-8',
                ),
            ],
          ].map(([label, action]) => (
            <button
              key={label as string}
              type="button"
              onClick={action as () => void}
              className="bg-black/40 border border-white/15 text-zinc-200 font-bold px-5 py-3 rounded-2xl hover:border-emerald-500/60 transition-colors"
            >
              {label as string}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
};
