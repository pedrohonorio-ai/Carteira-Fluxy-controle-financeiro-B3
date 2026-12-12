import React, { useEffect, useState, useMemo } from 'react';
import {
  CircleDollarSign,
  Calendar,
  CheckCircle2,
  X,
  Bell
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Asset, Dividend, Transaction } from '../types';
import { marketService } from '../services/marketService';
import { portfolioService } from '../services/portfolioService';
import { auth } from '../firebase';
import { DividendSalary } from './DividendSalary';
import { buildIncomeEvents } from '../lib/ledger';
import { formatBRL, formatDateOnly, formatPct2 } from '../lib/utils';

interface DividendsProps {
  assets: Asset[];
  dividends: Dividend[];
  transactions: Transaction[];
}

export const Dividends: React.FC<DividendsProps> = ({ assets, dividends, transactions }) => {
  // Marco de ativação: viu a tela de proventos (só com consentimento, 1ª vez).
  useEffect(() => {
    const user = auth.currentUser;
    if (user) void portfolioService.registrarAtivacao(user.uid, 'viu_proventos');
  }, []);
  const [isSyncing, setIsSyncing] = useState(false);
  const [newDividendsCount, setNewDividendsCount] = useState<number | null>(null);
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanedCount, setCleanedCount] = useState<number | null>(null);
  const [groupingMode, setGroupingMode] = useState<'monthly' | 'quarterly' | 'annually'>('monthly');

  // Renda do usuário: valor por cota × posição na data-com (extrato B3
  // entra pelo total registrado e vence a brapi). Provento de ativo que
  // não detinha na data-com não aparece — não foi renda dele.
  const incomeEvents = useMemo(
    () => buildIncomeEvents(dividends, transactions, new Date().toISOString().slice(0, 10)),
    [dividends, transactions],
  );
  const eventByDividendId = useMemo(
    () => new Map(incomeEvents.filter((e) => e.id).map((e) => [e.id!, e])),
    [incomeEvents],
  );
  const filteredDividends = useMemo(
    () => dividends.filter((d) => eventByDividendId.has(d.id)),
    [dividends, eventByDividendId],
  );

  // Group dividends by Year and Period for the calendar
  const dividendsByYear = useMemo(() => {
    const years: { [year: string]: { [period: string]: Dividend[] } } = {};
    
    filteredDividends.forEach(d => {
      const date = new Date(d.date);
      const year = date.getFullYear().toString();
      let period = '';

      if (groupingMode === 'monthly') {
        period = date.toLocaleDateString('pt-BR', { month: 'long' });
      } else if (groupingMode === 'quarterly') {
        const quarter = Math.floor(date.getMonth() / 3) + 1;
        period = `${quarter}º Trimestre`;
      } else {
        period = 'Anual';
      }
      
      if (!years[year]) years[year] = {};
      if (!years[year][period]) years[year][period] = [];
      years[year][period].push(d);
    });
    
    // Sort years descending
    const sortedYears = Object.keys(years).sort((a, b) => Number(b) - Number(a));
    
    return sortedYears.map(year => ({
      year,
      periods: Object.entries(years[year]).sort((a, b) => {
        const dateA = new Date(a[1][0].date);
        const dateB = new Date(b[1][0].date);
        return dateB.getTime() - dateA.getTime();
      })
    }));
  }, [filteredDividends, groupingMode]);

  const handleSyncRealData = async () => {
    const user = auth.currentUser;
    if (!user || assets.length === 0) return;
    const uid = user.uid;
    setIsSyncing(true);
    setCleanedCount(null);
    try {
      const results = await Promise.all(
        assets.map(asset => marketService.fetchDividends(asset.symbol).catch(() => []))
      );
      
      const allDividends = results.flat();
      
      if (allDividends.length > 0) {
        const count = await portfolioService.syncDividends(uid, allDividends);
        setNewDividendsCount(count);
      }
    } catch (error) {
      console.error("Sync error:", error);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleCleanDuplicates = async () => {
    const user = auth.currentUser;
    if (!user) return;
    const uid = user.uid;
    setIsCleaning(true);
    setNewDividendsCount(null);
    try {
      const count = await portfolioService.cleanDuplicateDividends(uid);
      setCleanedCount(count);
    } catch (error) {
      console.error("Error cleaning duplicates:", error);
    } finally {
      setIsCleaning(false);
    }
  };

  const sortedDividends = [...filteredDividends].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return (
    <div className="space-y-8 md:space-y-12">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-8 mb-8 md:mb-16">
        <div className="space-y-4">
          <div className="flex items-center gap-4">
            <div className="h-1 w-12 bg-emerald-500 rounded-full" />
            <span className="text-[10px] font-black text-emerald-500 uppercase tracking-[0.4em]">Yield Intelligence</span>
          </div>
          <h1 className="text-3xl md:text-5xl font-black text-white tracking-tighter leading-none">
            DIVIDENDS<span className="text-emerald-500">.</span>
          </h1>
          <p className="text-zinc-500 font-medium text-lg max-w-md leading-relaxed">
            Quanto sua carteira paga por mês — fato separado de estimativa, sem promessa.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <button 
            onClick={handleCleanDuplicates}
            disabled={isCleaning || dividends.length === 0}
            className="group relative bg-zinc-900/40 backdrop-blur-2xl border border-white/10 text-white font-black text-xs uppercase tracking-[0.2em] px-8 py-6 rounded-[2rem] flex items-center justify-center gap-4 hover:bg-zinc-800 hover:border-white/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed overflow-hidden shadow-2xl"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/5 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-1000" />
            {isCleaning ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <CheckCircle2 size={20} className="text-emerald-500 group-hover:scale-110 transition-transform" />
            )}
            <span>Limpar Duplicatas</span>
          </button>
          <button 
            onClick={handleSyncRealData}
            disabled={isSyncing || assets.length === 0}
            className="group relative bg-zinc-900/40 backdrop-blur-2xl border border-white/10 text-white font-black text-xs uppercase tracking-[0.2em] px-10 py-6 rounded-[2rem] flex items-center justify-center gap-4 hover:bg-zinc-800 hover:border-white/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed overflow-hidden shadow-2xl"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/5 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-1000" />
            {isSyncing ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <CircleDollarSign size={20} className="text-emerald-500 group-hover:scale-110 transition-transform" />
            )}
            <span>Atualizar proventos (brapi)</span>
          </button>
        </div>
      </header>

      <AnimatePresence>
        {cleanedCount !== null && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="mb-8 p-6 bg-emerald-500/10 border border-emerald-500/20 rounded-3xl flex items-center justify-between backdrop-blur-xl"
          >
            <div className="flex items-center gap-4 text-emerald-500">
              <div className="p-3 bg-emerald-500/20 rounded-2xl">
                <CheckCircle2 size={24} />
              </div>
              <div>
                <p className="text-lg font-black tracking-tight leading-none">LIMPEZA CONCLUÍDA</p>
                <p className="text-xs font-medium text-emerald-500/60 mt-1 uppercase tracking-widest">
                  {cleanedCount} duplicatas removidas com sucesso!
                </p>
              </div>
            </div>
            <button onClick={() => setCleanedCount(null)} className="p-2 text-zinc-500 hover:text-white transition-colors">
              <X size={20} />
            </button>
          </motion.div>
        )}

        {newDividendsCount !== null && (
          <motion.div 
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="mb-8 p-6 bg-emerald-500/10 border border-emerald-500/20 rounded-3xl flex items-center justify-between backdrop-blur-xl"
          >
            <div className="flex items-center gap-4 text-emerald-500">
              <div className="p-3 bg-emerald-500/20 rounded-2xl">
                <Bell size={24} />
              </div>
              <div>
                <p className="text-lg font-black tracking-tight leading-none">SINCRONIZAÇÃO FINALIZADA</p>
                <p className="text-xs font-medium text-emerald-500/60 mt-1 uppercase tracking-widest">
                  {newDividendsCount > 0 
                    ? `${newDividendsCount} novos dividendos detectados e adicionados!` 
                    : "Sua carteira já está atualizada."}
                </p>
              </div>
            </div>
            <button onClick={() => setNewDividendsCount(null)} className="p-2 text-zinc-500 hover:text-white transition-colors">
              <X size={20} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <DividendSalary dividends={dividends} transactions={transactions} />

      {/* Dividend Calendar */}
      <div className="space-y-10">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-zinc-800/50 rounded-xl border border-zinc-800/50">
              <Calendar className="text-zinc-400" size={20} />
            </div>
            <div>
              <h2 className="text-2xl font-black text-white tracking-tight">Calendário de Dividendos</h2>
              <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-0.5">Linha do tempo de recebimentos</p>
            </div>
          </div>

          <div className="flex items-center p-1 bg-zinc-900/60 border border-zinc-800/50 rounded-2xl backdrop-blur-xl">
            {[
              { id: 'monthly', label: 'Mensal' },
              { id: 'quarterly', label: 'Trimestral' },
              { id: 'annually', label: 'Anual' }
            ].map((mode) => (
              <button
                key={mode.id}
                onClick={() => setGroupingMode(mode.id as any)}
                className={`px-6 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] transition-all ${
                  groupingMode === mode.id 
                    ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20' 
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-20">
          {dividendsByYear.map(({ year, periods }) => (
            <div key={year} className="space-y-12">
              <div className="flex items-center gap-6">
                <div className="px-6 py-2 bg-zinc-800/50 rounded-2xl border border-zinc-700/50">
                  <h2 className="text-2xl font-black text-white tracking-tighter">{year}</h2>
                </div>
                <div className="h-px flex-1 bg-gradient-to-r from-zinc-800 to-transparent" />
              </div>

              <div className="space-y-16 pl-4 md:pl-8 border-l border-zinc-800/50">
                {periods.map(([period, periodDividends]) => (
                  <div key={period} className="space-y-8">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="flex items-center gap-6 flex-1">
                        <h3 className="text-xl font-black text-white capitalize tracking-tight whitespace-nowrap">
                          {period}
                        </h3>
                        <div className="h-px w-full bg-gradient-to-r from-zinc-800 to-transparent" />
                      </div>
                      <div className="flex items-center gap-6 bg-zinc-900/40 backdrop-blur-md border border-zinc-800/50 px-6 py-3 rounded-2xl">
                        <div className="text-right">
                          <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-0.5">
                            Total {groupingMode === 'monthly' ? 'no Mês' : groupingMode === 'quarterly' ? 'no Trimestre' : 'no Ano'}
                          </p>
                          <p className="text-lg font-black text-emerald-500 leading-none">
                            R$ {periodDividends.reduce((acc, d) => acc + (eventByDividendId.get(d.id)?.total ?? 0), 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                      {periodDividends.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).map((dividend) => {
                        const asset = assets.find(a => a.symbol === dividend.symbol);
                        const event = eventByDividendId.get(dividend.id);
                        const totalValue = event?.total ?? 0;
                        
                        return (
                          <motion.div 
                            key={dividend.id}
                            whileHover={{ y: -8, scale: 1.02 }}
                            className="bg-zinc-900/40 backdrop-blur-xl border border-zinc-800/50 p-6 rounded-3xl hover:border-zinc-700 transition-all relative overflow-hidden group"
                          >
                            <div className="absolute inset-0 bg-gradient-to-br from-white/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                            
                            <div className="flex justify-between items-start mb-6 relative z-10">
                              <div className="flex items-center gap-3">
                                <div className="w-12 h-12 bg-zinc-950/50 rounded-xl border border-zinc-800/50 flex items-center justify-center font-black text-zinc-400 text-base group-hover:border-zinc-700 group-hover:text-white transition-all">
                                  {dividend.symbol.slice(0, 2)}
                                </div>
                                <div>
                                  <p className="text-lg font-black text-white tracking-tight">{dividend.symbol}</p>
                                  <p className="text-[9px] text-zinc-500 uppercase font-black tracking-[0.2em] mt-1">
                                    {formatDateOnly(dividend.date)}
                                  </p>
                                </div>
                              </div>
                              <span className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-[0.2em] ${
                                dividend.status === 'PAID' ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/10' : 'bg-blue-500/10 text-blue-500 border border-blue-500/10'
                              }`}>
                                {dividend.status === 'PAID' ? 'Pago' : 'Previsto'}
                              </span>
                            </div>
                            
                            <div className="grid grid-cols-1 xs:grid-cols-3 gap-3 relative z-10">
                              <div className="p-3 bg-zinc-950/30 rounded-xl border border-zinc-800/30">
                                <p className="text-[9px] text-zinc-500 font-black uppercase tracking-[0.2em] mb-1.5">Por Cota</p>
                                <p className="text-base font-black text-white">{formatBRL(dividend.amountPerShare)}</p>
                              </div>
                              <div className="p-3 bg-emerald-500/5 rounded-xl border border-emerald-500/10">
                                <p className="text-[9px] text-emerald-500/50 font-black uppercase tracking-[0.2em] mb-1.5">Total</p>
                                <p className="text-base font-black text-emerald-500">{formatBRL(totalValue)}</p>
                              </div>
                              <div className="p-3 bg-blue-500/5 rounded-xl border border-blue-500/10">
                                <p className="text-[9px] text-blue-500/50 font-black uppercase tracking-[0.2em] mb-1.5">Yield</p>
                                <p className="text-base font-black text-blue-400">
                                  {asset && asset.averagePrice > 0 ? formatPct2((dividend.amountPerShare / asset.averagePrice) * 100) : '-'}
                                </p>
                              </div>
                            </div>
                          </motion.div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

