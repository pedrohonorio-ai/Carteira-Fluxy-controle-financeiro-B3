import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  BarChart as BarChartIcon,
  TrendingUp, 
  TrendingDown, 
  CircleDollarSign, 
  Sparkles,
  ArrowUpRight,
  ArrowDownRight,
  PieChart as PieChartIcon,
  ShieldCheck,
  RefreshCw,
  Clock,
  Search,
  X,
  Settings,
  Plus,
  Wallet,
  Trash2,
  Upload,
  Cpu,
  Lock,
  Target
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer, 
  Cell,
  PieChart,
  Pie
} from 'recharts';
import { Asset, Dividend, PortfolioSummary, Report, Transaction, UserProfile } from '../types';
import { manualAssetsTotal, todayInSaoPaulo } from '../lib/ledger';
import {
  assessDividendBase,
  dedupeDividends,
  dividendTotal,
  filterUserReceivedDividends,
  isAnnouncedStatus,
  last12MonthsWindow,
  safePercent,
  sumAnnouncedDividends,
  weightedDividendYield,
  yieldOnCost,
} from '../lib/ledger/income';
import { marketStatus as computeMarketStatus } from '../lib/marketHours';
import { formatBRL, formatDateOnly, formatNumber2, formatPct2, roundMoney } from '../lib/utils';
import { geminiService } from '../services/geminiService';
import { marketService } from '../services/marketService';
import { portfolioService } from '../services/portfolioService';
import { Performance } from './Performance';
import { MonthlySummary } from './MonthlySummary';
import { B3ImportPanel } from './B3ImportPanel';
import { auth } from '../firebase';

interface DashboardProps {
  assets: Asset[];
  dividends: Dividend[];
  transactions: Transaction[];
  userStats?: { online: number; ativos: number; inativos: number };
  isAdmin?: boolean;
}

export const Dashboard: React.FC<DashboardProps> = ({ assets, dividends, transactions, isAdmin }) => {
  const [marketReports, setMarketReports] = useState<Partial<Report>[]>([]);
  const [isUpdatingPrices, setIsUpdatingPrices] = useState(false);
  const [isIntegrityOk, setIsIntegrityOk] = useState<boolean | null>(null);
  const [isRepairing, setIsRepairing] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  // Etapa atual do sync: enquanto roda, os valores na tela são
  // PARCIAIS (preços já gravaram, proventos/recálculo não) — banner
  // avisa e os cards esmaecem, nunca parecer resultado final.
  const [syncPhase, setSyncPhase] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [dividendAnalysis, setDividendAnalysis] = useState<string>('');
  const [isAnalyzingDividends, setIsAnalyzingDividends] = useState(false);
  const [inconsistencyResult, setInconsistencyResult] = useState<{ hasInconsistencies: boolean, issues: string[], suggestions: string[] } | null>(null);
  const [isDetectingInconsistencies, setIsDetectingInconsistencies] = useState(false);

  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [showB3Modal, setShowB3Modal] = useState(false);
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  // Outros ativos manuais (rodada 3): entram no Patrimônio Total, mas não
  // no lucro/yield (saldo digitado, sem custo nem cotação automática).
  const [profile, setProfile] = useState<UserProfile | null>(null);
  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);
  const manualTotal = manualAssetsTotal(profile?.outrosAtivos);
  const [marketStatus, setMarketStatus] = useState(() => computeMarketStatus());
  // Carimbo REAL da cotação (servidor/brapi), não o relógio local:
  // "atualizado às HH:MM" + sinal de cache vencido (degradação de cota).
  const [quotesMeta, setQuotesMeta] = useState<{ updatedAt: string | null; stale: boolean }>({
    updatedAt: null,
    stale: false,
  });

  useEffect(() => {
    // Pregão B3 seg–sex 10h–18h (SP), com feriados — ver lib/marketHours.
    const checkMarket = () => setMarketStatus(computeMarketStatus());
    checkMarket();
    const interval = setInterval(checkMarket, 60000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (auth.currentUser) {
      const checkAndRepair = async () => {
        const isOk = await portfolioService.verifyIntegrity(auth.currentUser!.uid);
        if (!isOk) {
          console.log("Integrity failure detected. Attempting auto-repair...");
          setIsRepairing(true);
          await portfolioService.repairIntegrity(auth.currentUser!.uid);
          setIsRepairing(false);
          const finalOk = await portfolioService.verifyIntegrity(auth.currentUser!.uid);
          setIsIntegrityOk(finalOk);
        } else {
          setIsIntegrityOk(true);
        }

        // Also check for AI-detected inconsistencies
        setIsDetectingInconsistencies(true);
        const result = await portfolioService.detectInconsistencies(auth.currentUser!.uid);
        setInconsistencyResult(result);
        setIsDetectingInconsistencies(false);
      };
      checkAndRepair();
    }
  }, [transactions.length, !!auth.currentUser]);

  // Cards recalculam a cada mudança de preço/quantidade/provento:
  // dependência nos arrays inteiros, não só nos lengths (antes cotação
  // nova sem mudar contagem deixava os cards velhos — auditoria bug 3).
  const calc = useMemo(() => {
    const today = todayInSaoPaulo();
    const clampQty = (a: Asset) => (Number.isFinite(a.quantity) && a.quantity > 0 ? a.quantity : 0);
    // Centavos: cada posição arredondada antes de somar — total, lucro
    // e composição fecham com o exibido (sem divergir 1 centavo).
    const totalInvested = roundMoney(assets.reduce(
      (acc, a) => acc + roundMoney(Math.max(0, clampQty(a) * (Number.isFinite(a.averagePrice) ? a.averagePrice : 0))),
      0,
    ));
    const currentValue = roundMoney(assets.reduce(
      (acc, a) => acc + roundMoney(clampQty(a) * (Number.isFinite(a.currentPrice) && a.currentPrice > 0 ? a.currentPrice : 0)),
      0,
    ));
    const totalProfit = roundMoney(currentValue - totalInvested);
    const base = assessDividendBase({ dividends, transactions, today });
    // % de lucro só com base completa: abertura pelo fechamento/posição
    // parcial faria o % medir variação desde a referência, não lucro.
    const profitPercentage = base.complete
      ? safePercent(totalProfit, totalInvested)
      : null;

    // Recebido 12m: soma do amount (total) dos PAID/RECEIVED do usuário,
    // deduplicado B3 × brapi, sem multiplicar por quantidade e sem zerar
    // ticker sem asset (auditoria bug 1).
    const { from: from12m } = last12MonthsWindow(today);
    const received12m = filterUserReceivedDividends(dividends, transactions)
      .filter((d) => d.date.slice(0, 10) >= from12m && d.date.slice(0, 10) <= today)
      .reduce((acc, d) => acc + dividendTotal(d), 0);

    // Anunciados a receber: status que a brapi produz (ANNOUNCED, além de
    // PREDICTED legado) com pagamento de hoje em diante — não é previsão.
    const announcedToReceive = sumAnnouncedDividends(dividends, { from: today });

    const yoc = yieldOnCost({ dividends, transactions, totalCost: totalInvested, today });

    const safePrice = (a: Asset) =>
      Number.isFinite(a.currentPrice) && a.currentPrice > 0 ? a.currentPrice : 0;
    const totalStocks = roundMoney(assets.filter(a => a.type === 'STOCK').reduce((acc, a) => acc + roundMoney(clampQty(a) * safePrice(a)), 0));
    const totalFIIs = roundMoney(assets.filter(a => a.type === 'FII').reduce((acc, a) => acc + roundMoney(clampQty(a) * safePrice(a)), 0));

    // DY médio ponderado pelo valor: DY de mercado (indicators.dy);
    // fallback só o DY próprio > 0 (0 gravado = sentinela "sem base",
    // ponderá-lo exibia 0,00%). Cobertura parcial é rotulada no card.
    const dyCalc = weightedDividendYield(
      assets.map((a) => ({
        quantity: clampQty(a),
        currentPrice: safePrice(a),
        dy: a.indicators?.dy ?? (a.dividendYield && a.dividendYield > 0 ? a.dividendYield : null),
      })),
    );
    const avgDividendYield = dyCalc.pct;

    const summary: PortfolioSummary = {
      totalInvested,
      currentValue,
      totalProfit,
      profitPercentage: profitPercentage ?? 0,
      // Campos legados do tipo: monthlyDividends = TOTAL recebido nos
      // últimos 12 meses (rótulo do card diz isso; não é média mensal);
      // predictedDividends = anunciados a receber (ANNOUNCED/PREDICTED).
      monthlyDividends: received12m,
      predictedDividends: announcedToReceive,
      avgYieldOnCost: yoc.pct ?? undefined,
      avgDividendYield: avgDividendYield ?? undefined,
      totalStocks,
      totalFIIs,
    };
    return { summary, base, yoc, profitPercentage, received12m, announcedToReceive, today, dyCoverage: dyCalc.coverage };
  }, [assets, dividends, transactions]);
  const summary = calc.summary;

  // Insights de IA: só quando o conjunto de tickers muda (preço novo não
  // deve gastar cota de IA a cada tick).
  const symbolsKey = assets.map((a) => a.symbol).sort().join(',');
  const assetsForInsightsRef = useRef(assets);
  assetsForInsightsRef.current = assets;
  useEffect(() => {
    if (!symbolsKey) return;
    let cancelled = false;
    (async () => {
      try {
        const newReports = await geminiService.fetchAssetReports(assetsForInsightsRef.current);
        if (!cancelled) {
          setMarketReports(newReports);
          setIsQuotaExceeded(false);
        }
      } catch (error: any) {
        if (!cancelled && error.message === 'QUOTA_EXCEEDED') setIsQuotaExceeded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [symbolsKey]);

  const handleAnalyzeDividends = async () => {
    setIsAnalyzingDividends(true);
    try {
      const analysis = await geminiService.analyzeDividends(dividends);
      setDividendAnalysis(analysis);
    } catch (error) {
      console.error("Error analyzing dividends:", error);
    } finally {
      setIsAnalyzingDividends(false);
    }
  };

  const dividendAlerts = useMemo(() => {
    const now = new Date();
    const threeDaysFromNow = new Date();
    threeDaysFromNow.setDate(now.getDate() + 3);

    return dividends.filter(d => {
      if (d.dataCom) {
        const comDate = new Date(d.dataCom);
        return comDate.toDateString() === now.toDateString() || (comDate > now && comDate <= threeDaysFromNow);
      }
      return false;
    });
  }, [dividends]);

  const cards: Array<{
    label: string; value: number; icon: typeof Wallet; color: string;
    isCurrency: boolean; isPercentage: boolean; trend?: number;
    display?: string; note?: string;
  }> = [
    { label: manualTotal > 0 ? 'Patrimônio Total (incl. outros ativos)' : 'Patrimônio Total', value: summary.currentValue + manualTotal, icon: Wallet, color: 'bg-emerald-500', isCurrency: true, isPercentage: false, note: assets.some((a) => a.quoteMissing) ? `${assets.filter((a) => a.quoteMissing).length} sem cotação nova (última cotação salva)` : undefined },
    { label: 'Lucro/Prejuízo', value: summary.totalProfit, icon: summary.totalProfit >= 0 ? ArrowUpRight : ArrowDownRight, color: summary.totalProfit >= 0 ? 'bg-emerald-500' : 'bg-red-500', trend: calc.profitPercentage ?? undefined, isCurrency: true, isPercentage: false, note: calc.profitPercentage == null ? (calc.base.complete ? 'sem custo registrado' : 'base incompleta — % não calculado') : calc.base.referenceBasis ? 'desde a abertura do consolidado' : undefined },
    { label: 'Dividendos recebidos (12 meses)', value: calc.received12m, icon: CircleDollarSign, color: 'bg-amber-500', isCurrency: true, isPercentage: false, note: calc.base.hasFull12MonthHistory ? undefined : `histórico de ${calc.base.historyMonths} ${calc.base.historyMonths === 1 ? 'mês' : 'meses'}` },
    { label: 'Yield on Cost (12 meses)', value: summary.avgYieldOnCost ?? 0, icon: BarChartIcon, color: 'bg-emerald-400', isCurrency: false, isPercentage: true, display: summary.avgYieldOnCost == null ? '—' : undefined, note: summary.avgYieldOnCost == null ? 'base incompleta' : calc.base.hasFull12MonthHistory ? (calc.base.referenceBasis ? 'sobre valor de abertura' : undefined) : `período de ${calc.base.historyMonths} ${calc.base.historyMonths === 1 ? 'mês' : 'meses'}, não anualizado` },
    { label: 'Dividend Yield Médio', value: summary.avgDividendYield ?? 0, icon: TrendingUp, color: 'bg-blue-400', isCurrency: false, isPercentage: true, display: summary.avgDividendYield == null ? '—' : undefined, note: summary.avgDividendYield == null ? 'sem DY conhecido p/ a carteira' : calc.dyCoverage < 0.99 ? `ponderado · cobre ${formatPct2(calc.dyCoverage * 100)} do valor` : 'ponderado pelo valor' },
    { label: 'Anunciados a receber', value: calc.announcedToReceive, icon: Clock, color: 'bg-blue-500', isCurrency: true, isPercentage: false, note: 'já declarados, ainda não pagos' },
  ];

  useEffect(() => {
    if (auth.currentUser && assets.length === 0 && !lastSync) {
      const timer = setTimeout(() => {
        setShowWelcomeModal(true);
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [assets.length, !!auth.currentUser]);

  const handleFullSync = async (isBackground = false) => {
    const user = auth.currentUser;
    if (!user || assets.length === 0 || isSyncing) return;
    const uid = user.uid;
    
    setIsSyncing(true);
    setSyncPhase('buscando cotações');
    try {
      // 1. Update Prices (com carimbo real do servidor p/ "atualizado às")
      const { prices, missingSymbols, updatedAt, stale } = await marketService.fetchPricesWithMeta(assets);
      if (prices.length > 0) {
        await portfolioService.updateAssetPrices(uid, prices, missingSymbols);
        setQuotesMeta({ updatedAt, stale });
      }

      setSyncPhase('atualizando indicadores');
      // 2. Update Indicators
      const indicators = await marketService.fetchAssetIndicators(assets);
      if (indicators.length > 0) {
        await portfolioService.updateAssetIndicators(uid, indicators);
      }

      setSyncPhase('sincronizando proventos');
      // 3. Dividendos declarados (brapi.dev) — pagos + anunciados (Silent)
      const predictions = await marketService.fetchDividendsForAssets(assets);
      const formattedPredictions = predictions.map(p => {
        const asset = assets.find(a => a.symbol === p.symbol);
        return {
          ...p,
          amount: (p.amountPerShare || 0) * (asset?.quantity || 0),
          quantity: asset?.quantity || 0
        };
      });
      await portfolioService.syncDividends(uid, formattedPredictions as any);

      setSyncPhase('recalculando posições');
      // 4. Repair Integrity & Recalculate
      await portfolioService.repairIntegrity(uid);
      for (const asset of assets) {
        await portfolioService.recalculateAsset(uid, asset.symbol);
      }
      
      setSyncPhase('gerando relatórios');
      // 5. Update Reports
      const newReports = await geminiService.fetchAssetReports(assets);
      setMarketReports(newReports);

      const isOk = await portfolioService.verifyIntegrity(uid);
      setIsIntegrityOk(isOk);
      
      setIsQuotaExceeded(false);
      setLastSync(new Date());
      setLastRefresh(new Date());
      if (!isBackground) alert('Sincronização completa realizada com sucesso!');
    } catch (error: any) {
      console.error("Error during full sync:", error);
      if (error.message === 'QUOTA_EXCEEDED') {
        setIsQuotaExceeded(true);
        if (!isBackground) alert('Limite de uso da IA atingido. Tente novamente em alguns minutos.');
      } else {
        if (!isBackground) alert('Erro durante a sincronização completa.');
      }
    } finally {
      setIsSyncing(false);
      setSyncPhase(null);
    }
  };

  useEffect(() => {
    if (auth.currentUser && assets.length > 0) {
      // Initial sync if never synced
      if (!lastSync) {
        handleFullSync(true);
      }

      // Set up 6 hour interval (21,600,000 ms)
      const syncInterval = setInterval(() => {
        console.log("Starting scheduled 6-hour background sync...");
        handleFullSync(true);
      }, 21600000);

      return () => clearInterval(syncInterval);
    }
  }, [assets.length, !!auth.currentUser]);

  // Revalidação LEVE de cotações durante o pregão (só preços, sem IA nem
  // dividendos): a cada 20 min — alinhada ao TTL do cache no servidor,
  // então não gasta cota extra da brapi — e ao voltar para a aba se o
  // carimbo estiver velho. Fora do pregão não busca: o preço salvo é o
  // último fechamento e a tela diz isso. (Validação Claude, follow-up 5:
  // TTL 20 min, degradação com "atualizado em", cota grátis não sustenta
  // intraday mais rápido que isso.)
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const quotesMetaRef = useRef(quotesMeta);
  quotesMetaRef.current = quotesMeta;
  useEffect(() => {
    let cancelled = false;
    const refreshQuotes = async () => {
      const user = auth.currentUser;
      const current = assetsRef.current;
      if (!user || current.length === 0) return;
      if (!computeMarketStatus().isOpen) return;
      const stamp = quotesMetaRef.current.updatedAt;
      if (stamp && Date.now() - new Date(stamp).getTime() < 20 * 60 * 1000) return;
      try {
        const meta = await marketService.fetchPricesWithMeta(current);
        if (cancelled || meta.prices.length === 0) return;
        await portfolioService.updateAssetPrices(user.uid, meta.prices, meta.missingSymbols);
        if (!cancelled) setQuotesMeta({ updatedAt: meta.updatedAt, stale: meta.stale });
      } catch (e) {
        console.warn('Revalidação de cotações falhou (mantendo preços salvos):', e);
      }
    };
    const interval = setInterval(refreshQuotes, 20 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshQuotes();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  const chartData = assets.map(a => ({
    name: a.symbol,
    value: roundMoney(a.quantity * a.currentPrice),
    color: a.type === 'STOCK' ? '#10b981' : '#3b82f6'
  })).sort((a, b) => b.value - a.value).slice(0, 5);

  const dividendData = (() => {
    const year = new Date().getFullYear();
    const byMonth = new Map<number, number>();
    for (const d of filterUserReceivedDividends(dividends, transactions)) {
      const day = d.date.slice(0, 10);
      if (Number(day.slice(0, 4)) !== year) continue;
      const monthIdx = Number(day.slice(5, 7)) - 1;
      byMonth.set(monthIdx, (byMonth.get(monthIdx) ?? 0) + dividendTotal(d));
    }
    return [...byMonth.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([monthIdx, amount]) => ({
        month: new Date(year, monthIdx, 1).toLocaleString('pt-BR', { month: 'short' }),
        amount,
      }));
  })();

  const COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

  const [showTools, setShowTools] = useState(false);

  const upcomingDividends = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return dedupeDividends(dividends.filter((d) => isAnnouncedStatus(d.status)))
      .filter((d) => d.date.slice(0, 10) >= today)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .slice(0, 3);
  }, [dividends]);

  // A receber neste mês: só anunciado declarado (ANNOUNCED/PREDICTED),
  // pelo total do provento — não é previsão nem amount × quantidade.
  const monthlyAnnounced = useMemo(() => {
    const now = new Date();
    const prefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    return sumAnnouncedDividends(dividends, {
      from: `${prefix}-01`,
      to: `${prefix}-31`,
    });
  }, [dividends]);

  return (
    <div className="space-y-6 md:space-y-10 pb-20">
      <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 md:gap-8">
        <div className="relative group">
          <div className="absolute -inset-4 bg-emerald-500/10 blur-3xl rounded-full opacity-0 group-hover:opacity-100 transition duration-1000"></div>
          <div className="relative flex items-center gap-5">
            <div className="w-16 h-16 bg-gradient-to-br from-emerald-400 to-emerald-600 rounded-[2rem] flex items-center justify-center shadow-2xl shadow-emerald-500/40 transform -rotate-6 group-hover:rotate-0 transition-transform duration-500">
              <TrendingUp size={32} className="text-black" />
            </div>
            <div>
              <h1 className="text-3xl md:text-5xl font-black text-white tracking-tighter leading-none mb-2">
                COMMAND <span className="text-emerald-500">CENTER</span>
              </h1>
              <p className="text-zinc-500 font-bold text-lg uppercase tracking-[0.2em] opacity-80">Inteligência Financeira Ativa</p>
            </div>
          </div>
        </div>

          <div className="flex items-center gap-4">
            <div className="relative group">
              <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500 to-blue-500 rounded-2xl blur opacity-25 group-hover:opacity-75 transition duration-1000 group-hover:duration-200"></div>
              <button 
                onClick={() => handleFullSync()}
                disabled={isSyncing || assets.length === 0}
                className="relative flex items-center gap-3 px-8 py-4 bg-zinc-950 text-white rounded-2xl text-xs font-black uppercase tracking-[0.2em] hover:bg-zinc-900 transition-all disabled:opacity-50 active:scale-95 border border-white/10"
              >
                <RefreshCw size={18} className={isSyncing ? 'animate-spin' : ''} />
                <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar Dados'}</span>
              </button>
            </div>

            <button 
              onClick={() => setShowB3Modal(true)}
              className="flex items-center gap-3 px-8 py-4 bg-white/5 backdrop-blur-xl border border-white/10 text-white rounded-2xl text-xs font-black uppercase tracking-[0.2em] hover:bg-white/10 transition-all shadow-2xl active:scale-95"
            >
              <RefreshCw size={18} />
              <span>Importar da B3</span>
            </button>
          </div>
        </header>

      {isSyncing && (
        <div className="p-4 bg-blue-500/10 border border-blue-500/30 rounded-2xl flex items-center gap-3" role="status">
          <RefreshCw size={16} className="text-blue-400 animate-spin shrink-0" />
          <p className="text-sm font-bold text-blue-300">
            Sincronizando{syncPhase ? ` — ${syncPhase}` : ''}… Os valores abaixo ainda estão sendo atualizados e não são o resultado final.
          </p>
        </div>
      )}

      {/* Resumo mensal IA (rodada 6) — extrato explicado do mês fechado */}
      <MonthlySummary assets={assets} transactions={transactions} dividends={dividends} />

      {/* Market Status Bar - Only for Admin */}
      {isAdmin && (
        <div className="relative group">
          <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500/5 via-transparent to-blue-500/5 rounded-3xl blur opacity-50"></div>
          <div className="relative flex flex-col md:flex-row items-center justify-between bg-zinc-900/40 backdrop-blur-2xl border border-white/10 px-8 py-4 rounded-3xl shadow-2xl overflow-hidden">
            <div className="flex flex-wrap items-center gap-8 relative z-10">
              <div className="flex items-center gap-3">
                <div className={`w-3 h-3 rounded-full ${marketStatus.isOpen ? 'bg-emerald-500 animate-pulse shadow-[0_0_20px_rgba(16,185,129,0.6)]' : 'bg-red-500 shadow-[0_0_20px_rgba(239,68,68,0.4)]'}`} />
                <div className="flex flex-col">
                  <span className={`text-[10px] font-black uppercase tracking-[0.3em] ${marketStatus.isOpen ? 'text-emerald-400' : 'text-red-400'}`}>
                    {marketStatus.isOpen ? 'MERCADO ABERTO' : 'MERCADO FECHADO'}
                  </span>
                  <span className="text-[8px] font-bold text-zinc-500 uppercase tracking-widest">{marketStatus.message}</span>
                </div>
              </div>
              
              <div className="hidden md:block h-5 w-[1px] bg-white/10" />
              
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 bg-blue-500/10 rounded-lg">
                  <ShieldCheck size={14} className="text-blue-400" />
                </div>
                <span className="text-[10px] font-black text-zinc-400 uppercase tracking-[0.2em]">SISTEMA PROTEGIDO</span>
              </div>

              {(quotesMeta.updatedAt || lastSync) && (
                <>
                  <div className="hidden md:block h-6 w-[1px] bg-white/10" />
                  <div className="flex items-center gap-3">
                    <div className="p-1.5 bg-zinc-800/50 rounded-lg">
                      <Clock size={16} className="text-zinc-500" />
                    </div>
                    <span className="text-[11px] font-black text-zinc-500 uppercase tracking-[0.3em]">
                      {quotesMeta.updatedAt
                        ? `COTAÇÕES ATUALIZADAS ÀS ${new Date(quotesMeta.updatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })} (COM ATRASO)${quotesMeta.stale ? ' · CACHE — FONTE INDISPONÍVEL' : ''}`
                        : `ÚLTIMO SYNC: ${lastSync!.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
                    </span>
                  </div>
                </>
              )}
            </div>
            
            <div className="mt-4 md:mt-0 relative z-10">
              <div className={`flex items-center gap-3 px-5 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] border shadow-lg ${
                isRepairing ? 'bg-amber-500/10 text-amber-500 border-amber-500/30 shadow-amber-500/10' :
                isIntegrityOk === true 
                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30 shadow-emerald-500/10' 
                : isIntegrityOk === false 
                ? 'bg-red-500/10 text-red-500 border-red-500/30 shadow-red-500/10'
                : 'bg-zinc-500/10 text-zinc-500 border-zinc-500/30 shadow-zinc-500/10'
              }`}>
                <ShieldCheck size={14} className={isRepairing ? 'animate-pulse' : ''} />
                <span>{isRepairing ? 'REPARANDO ESTRUTURA...' : isIntegrityOk === true ? 'INTEGRIDADE VERIFICADA' : isIntegrityOk === false ? 'FALHA DE INTEGRIDADE' : 'INICIALIZANDO...'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Smart Insights Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <motion.div 
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          className="lg:col-span-2 bg-gradient-to-br from-blue-600 to-blue-800 p-6 md:p-7 rounded-3xl relative overflow-hidden shadow-2xl shadow-blue-600/20 group"
        >
          <div className="absolute top-0 right-0 w-80 h-80 bg-white/10 blur-[100px] rounded-full -mr-40 -mt-40 group-hover:scale-125 transition-transform duration-700" />
          <div className="absolute bottom-0 left-0 w-64 h-64 bg-blue-400/20 blur-[80px] rounded-full -ml-32 -mb-32" />
          
          <div className="flex flex-col md:flex-row items-center justify-between gap-6 relative z-10">
            <div className="space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-white/10 backdrop-blur-md rounded-xl">
                  <Sparkles size={18} className="text-blue-100" />
                </div>
                <span className="text-blue-100/60 font-black uppercase tracking-[0.2em] text-[8px]">Smart Insights</span>
              </div>
              
              <div className="space-y-0.5">
                <p className="text-blue-100/70 font-black uppercase tracking-widest text-[9px]">A receber neste mês (anunciado)</p>
                <h2 className="text-2xl md:text-3xl font-black text-white leading-none tracking-tighter">
                  {formatBRL(monthlyAnnounced)}
                </h2>
              </div>
              <p className="text-blue-100/80 font-medium max-w-md leading-relaxed text-sm">
                {upcomingDividends.length > 0 
                  ? `Sua renda passiva está crescendo. O próximo pagamento confirmado é de ${upcomingDividends[0].symbol} em ${formatDateOnly(upcomingDividends[0].date, { day: '2-digit', month: 'long' })}. Anunciado = já declarado pela empresa/fundo, com pagamento futuro — ainda não caiu na sua conta.`
                  : "Sua carteira está sólida. Continue reinvestindo seus dividendos para acelerar o efeito dos juros compostos."}
              </p>
            </div>
            
            <div className="bg-white/5 backdrop-blur-xl p-5 rounded-2xl border border-white/10 w-full md:w-auto md:min-w-[240px] shadow-2xl">
              <div className="flex items-center justify-between mb-4">
                <p className="text-blue-100/60 text-[8px] font-black uppercase tracking-[0.2em]">Agenda Próxima</p>
                <div className="p-1.5 bg-white/10 rounded-lg">
                  <Clock size={10} className="text-blue-200" />
                </div>
              </div>
              <div className="space-y-3">
                {upcomingDividends.length > 0 ? upcomingDividends.slice(0, 3).map((d, i) => (
                  <div key={i} className="flex items-center justify-between group/item">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 bg-white/10 rounded-lg flex items-center justify-center font-black text-[9px] text-white group-hover/item:bg-white/20 transition-colors">
                        {d.symbol.slice(0, 2)}
                      </div>
                      <div>
                        <p className="text-[11px] font-black text-white leading-none mb-0.5">{d.symbol}</p>
                        <p className="text-[8px] text-blue-200/50 font-black uppercase tracking-wider">{formatDateOnly(d.date, { day: '2-digit', month: 'short' })}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <p className="text-[11px] font-black text-emerald-300">{formatBRL(dividendTotal(d))}</p>
                      <p className="text-[8px] text-blue-200/40 font-black uppercase tracking-widest mt-0.5">{formatBRL(d.amountPerShare || (d.quantity > 0 ? dividendTotal(d) / d.quantity : 0))} / cota</p>
                    </div>
                  </div>
                )) : (
                  <div className="py-4 text-center">
                    <p className="text-[9px] text-blue-100/40 italic font-medium">Nenhum provento anunciado.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </motion.div>

        {isAdmin && (
          <motion.div 
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-7 rounded-3xl relative overflow-hidden shadow-2xl group hover:border-emerald-500/30 transition-all"
          >
            <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 blur-[80px] rounded-full -mr-32 -mt-32 group-hover:scale-125 transition-transform duration-700" />
            
            <div className="flex flex-col h-full justify-between relative z-10">
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-emerald-500/10 rounded-xl">
                      <ShieldCheck size={18} className="text-emerald-500" />
                    </div>
                    <span className="text-zinc-500 font-black uppercase tracking-[0.2em] text-[8px]">Blockchain & AI Audit</span>
                  </div>
                  <div className="flex gap-2">
                    {inconsistencyResult?.hasInconsistencies && (
                      <div className="flex items-center gap-1 px-2 py-1 bg-amber-500/10 text-amber-500 text-[8px] font-black rounded-lg border border-amber-500/20 animate-pulse">
                        <Sparkles size={10} />
                        IA DETECTOU ALGO
                      </div>
                    )}
                    {!isIntegrityOk && !isRepairing && (
                      <button 
                        onClick={async (e) => {
                          e.stopPropagation();
                          setIsRepairing(true);
                          await portfolioService.repairIntegrity(auth.currentUser!.uid);
                          const ok = await portfolioService.verifyIntegrity(auth.currentUser!.uid);
                          setIsIntegrityOk(ok);
                          setIsRepairing(false);
                          
                          // Re-run AI detection after repair
                          const result = await portfolioService.detectInconsistencies(auth.currentUser!.uid);
                          setInconsistencyResult(result);
                        }}
                        className="px-3 py-1 bg-red-500 text-white text-[10px] font-black rounded-lg hover:bg-red-600 transition-colors uppercase tracking-widest"
                      >
                        Reparar
                      </button>
                    )}
                  </div>
                </div>
                
                <div className="space-y-1">
                  <p className="text-zinc-500 font-black uppercase tracking-widest text-[9px]">Status de Integridade</p>
                  <div className="flex items-center gap-3">
                    <h2 className={`text-xl md:text-2xl font-black leading-none tracking-tighter ${isIntegrityOk && !inconsistencyResult?.hasInconsistencies ? 'text-emerald-500' : inconsistencyResult?.hasInconsistencies ? 'text-amber-500' : 'text-red-500'}`}>
                      {isIntegrityOk && !inconsistencyResult?.hasInconsistencies ? 'VERIFICADO' : inconsistencyResult?.hasInconsistencies ? 'ATENÇÃO IA' : 'EM ANÁLISE'}
                    </h2>
                    {isIntegrityOk && !inconsistencyResult?.hasInconsistencies && <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse shadow-[0_0_10px_rgba(16,185,129,0.5)]" />}
                    {inconsistencyResult?.hasInconsistencies && <div className="w-2 h-2 bg-amber-500 rounded-full animate-pulse shadow-[0_0_10px_rgba(245,158,11,0.5)]" />}
                  </div>
                </div>

                {inconsistencyResult?.hasInconsistencies && (
                  <div className="mt-4 p-3 bg-amber-500/5 border border-amber-500/10 rounded-xl space-y-2 max-h-[200px] overflow-y-auto custom-scrollbar">
                    <p className="text-[9px] font-black text-amber-500 uppercase tracking-widest">Inconsistências Detectadas:</p>
                    <ul className="space-y-1">
                      {inconsistencyResult.issues.map((issue, idx) => (
                        <li key={idx} className="text-[10px] text-zinc-400 flex gap-2">
                          <span className="text-amber-500">•</span> {issue}
                        </li>
                      ))}
                    </ul>
                    <div className="pt-2 border-t border-amber-500/10">
                      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest">Sugestões:</p>
                      <ul className="space-y-1 mt-1">
                        {inconsistencyResult.suggestions.map((suggestion, idx) => (
                          <li key={idx} className="text-[10px] text-zinc-500 italic">
                            {suggestion}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
                  <div className="flex items-center justify-between p-3 bg-white/5 rounded-xl border border-white/5">
                    <div className="flex items-center gap-2.5">
                      <div className="p-1.5 bg-blue-500/10 rounded-lg">
                        <Cpu size={12} className="text-blue-400" />
                      </div>
                      <span className="text-[9px] font-black text-zinc-400 uppercase tracking-widest">Validação IA</span>
                    </div>
                    <span className="text-[10px] font-black text-emerald-500">100% ATIVA</span>
                  </div>
                  <div className="flex items-center justify-between p-3 bg-white/5 rounded-xl border border-white/5">
                    <div className="flex items-center gap-2.5">
                      <div className="p-1.5 bg-purple-500/10 rounded-lg">
                        <Lock size={12} className="text-purple-400" />
                      </div>
                      <span className="text-[9px] font-black text-zinc-400 uppercase tracking-widest">Criptografia</span>
                    </div>
                    <span className="text-[10px] font-black text-zinc-300">SHA-256</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 pt-6 border-t border-white/5">
                <p className="text-[9px] text-zinc-500 font-medium leading-relaxed italic">
                  Cada transação é auditada por IA e selada com hash SHA-256 para garantir imutabilidade e precisão dos dados.
                </p>
              </div>
            </div>
          </motion.div>
        )}
      </div>

      {/* Importação oficial da B3 por arquivo (sem senha/sincronização) */}
      <AnimatePresence>
        {showB3Modal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="bg-zinc-900/95 backdrop-blur-2xl border border-zinc-800/50 w-full max-w-3xl rounded-[2rem] md:rounded-[3rem] p-6 md:p-10 shadow-2xl relative overflow-hidden max-h-[92vh] overflow-y-auto"
            >
              <div className="flex justify-between items-start mb-8 relative z-10">
                <div className="flex items-center gap-4">
                  <div className="p-4 bg-emerald-500/10 rounded-2xl border border-emerald-500/10">
                    <Upload size={28} className="text-emerald-500" />
                  </div>
                  <div>
                    <h2 className="text-2xl font-black text-white tracking-tight">Importar da B3</h2>
                    <p className="text-zinc-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">Arquivo oficial · sem senha</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowB3Modal(false)}
                  className="p-3 bg-zinc-800/50 hover:bg-zinc-800 rounded-2xl text-zinc-500 hover:text-white transition-all"
                  aria-label="Fechar importação da B3"
                >
                  <X size={20} />
                </button>
              </div>
              <B3ImportPanel transactions={transactions} dividends={dividends} compact />
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Welcome Modal */}
      <AnimatePresence>
        {showWelcomeModal && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/90 backdrop-blur-xl">
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 40 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 40 }}
              className="bg-zinc-900 border border-white/10 w-full max-w-xl rounded-[3.5rem] p-12 shadow-2xl relative overflow-hidden text-center"
            >
              <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full h-1 bg-gradient-to-r from-transparent via-emerald-500 to-transparent" />
              <div className="absolute -top-24 -left-24 w-64 h-64 bg-emerald-500/10 blur-[100px] rounded-full" />
              
              <div className="relative z-10 space-y-8">
                <div className="flex justify-center">
                  <div className="w-24 h-24 bg-emerald-500/10 rounded-[2.5rem] flex items-center justify-center border border-emerald-500/20 shadow-2xl shadow-emerald-500/10">
                    <TrendingUp size={48} className="text-emerald-500" />
                  </div>
                </div>

                <div className="space-y-3">
                  <h2 className="text-4xl font-black text-white tracking-tighter leading-none">
                    BEM-VINDO AO <span className="text-emerald-500">COMMAND CENTER</span>
                  </h2>
                  <p className="text-zinc-400 font-medium text-lg">Sua jornada para a liberdade financeira começa aqui.</p>
                </div>

                <div className="bg-white/5 border border-white/5 p-6 rounded-3xl text-left space-y-4">
                  <p className="text-sm text-zinc-300 leading-relaxed">
                    Detectamos que sua carteira ainda está vazia. Para começar, você pode importar o extrato oficial baixado da B3 ou adicionar ativos manualmente.
                  </p>
                  <div className="flex flex-col gap-3">
                    <button 
                      onClick={() => { setShowWelcomeModal(false); setShowB3Modal(true); }}
                      className="w-full bg-blue-600 hover:bg-blue-500 text-white font-black py-4 rounded-2xl transition-all flex items-center justify-center gap-3 group"
                    >
                      <RefreshCw size={18} className="group-hover:rotate-180 transition-transform duration-500" />
                      <span className="uppercase tracking-widest text-xs">Importar extrato da B3</span>
                    </button>
                    <button 
                      onClick={() => setShowWelcomeModal(false)}
                      className="w-full bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white font-black py-4 rounded-2xl transition-all uppercase tracking-widest text-xs border border-white/5"
                    >
                      Adicionar manualmente depois
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {isQuotaExceeded && (
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl flex items-center justify-between"
        >
          <div className="flex items-center gap-3 text-amber-500">
            <Sparkles size={20} />
            <p className="text-sm font-medium">
              Limite de IA atingido. Algumas informações podem estar desatualizadas.
            </p>
          </div>
          <button 
            onClick={() => handleFullSync()}
            className="px-4 py-2 bg-amber-500 text-black rounded-xl text-xs font-bold hover:bg-amber-400 transition-all"
          >
            Tentar Novamente
          </button>
        </motion.div>
      )}

      {calc.base.warning && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl">
          <p className="text-sm font-medium text-amber-400">{calc.base.warning}</p>
        </div>
      )}

      {/* Summary Cards */}
      <div className={`grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 md:gap-6 transition-opacity ${isSyncing ? 'opacity-50 pointer-events-none' : ''}`} aria-busy={isSyncing}>
        {cards.map((card, i) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            whileHover={{ y: -8, transition: { duration: 0.2 } }}
            className="group relative"
          >
            <div className="absolute -inset-2 bg-gradient-to-b from-white/10 to-transparent rounded-[2rem] md:rounded-[2.5rem] blur-2xl opacity-0 group-hover:opacity-100 transition duration-500" />
            <div className="relative bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-5 md:p-8 rounded-2xl md:rounded-[2.5rem] h-full shadow-2xl overflow-hidden flex flex-col justify-between">
              <div className={`absolute top-0 right-0 w-24 h-24 ${card.color.replace('bg-', 'bg-')}/10 blur-3xl rounded-full -mr-12 -mt-12 group-hover:scale-150 transition-transform duration-700`} />
              
              <div className="flex items-center justify-between mb-6 md:mb-8 relative z-10">
                <div className={`p-3 md:p-4 rounded-xl md:rounded-2xl ${card.color.replace('bg-', 'bg-')}/10 border ${card.color.replace('bg-', 'border-')}/10 group-hover:scale-110 transition-transform`}>
                  <card.icon size={18} className={`${card.color.replace('bg-', 'text-')} md:w-5 md:h-5`} />
                </div>
                {card.trend !== undefined && (
                  <div className={`flex items-center gap-1 text-[9px] md:text-[10px] font-black px-2 md:px-3 py-1 md:py-1.5 rounded-lg md:rounded-xl ${card.trend >= 0 ? 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20' : 'bg-red-500/10 text-red-500 border border-red-500/20'}`}>
                    {card.trend >= 0 ? <ArrowUpRight size={10} className="md:w-3 md:h-3" /> : <ArrowDownRight size={10} className="md:w-3 md:h-3" />}
                    {formatPct2(Math.abs(card.trend))}
                  </div>
                )}
              </div>
              
              <div className="space-y-1 md:space-y-2 relative z-10">
                <p className="text-[9px] md:text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] md:tracking-[0.3em]">{card.label}</p>
                <h3 className="text-lg md:text-xl font-black text-white tracking-tighter leading-none">
                  {card.display ??
                    (card.isPercentage ? formatPct2(card.value) : formatBRL(card.value))}
                </h3>
                {card.note && (
                  <p className="text-[9px] font-bold text-amber-400/90 uppercase tracking-widest">{card.note}</p>
                )}
              </div>
            </div>
          </motion.div>
        ))}
      </div>

      {/* Rentabilidade XIRR × CDI/IPCA + evolução (snapshot diário) */}
      <Performance
        assets={assets}
        transactions={transactions}
        dividends={dividends}
        profile={profile}
      />

      {/* Charts Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Portfolio Composition */}
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-12 rounded-[2rem] md:rounded-[3.5rem] shadow-2xl relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-64 h-64 bg-blue-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-125 transition-transform duration-700" />
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8 md:mb-12 relative z-10">
            <div className="flex items-center gap-4 md:gap-5">
              <div className="p-3 md:p-5 bg-zinc-800/50 rounded-xl md:rounded-[1.5rem] border border-white/5 shadow-xl">
                <PieChartIcon size={20} className="md:w-7 md:h-7 text-blue-400" />
              </div>
              <div>
                <h2 className="text-base md:text-xl font-black text-white tracking-tight">Composição</h2>
                <p className="text-[9px] md:text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-1">Distribuição por Ativo</p>
              </div>
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 md:px-4 md:py-2 bg-white/5 rounded-xl border border-white/5 w-fit">
              <div className="w-1.5 h-1.5 md:w-2 md:h-2 rounded-full bg-blue-500 animate-pulse" />
              <span className="text-[9px] md:text-[10px] font-black text-zinc-400 uppercase tracking-widest">Tempo Real</span>
            </div>
          </div>
          
          <div className="h-[300px] md:h-[400px] relative z-10">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={chartData}
                  cx="50%"
                  cy="50%"
                  innerRadius={window.innerWidth < 768 ? 70 : 100}
                  outerRadius={window.innerWidth < 768 ? 100 : 140}
                  paddingAngle={8}
                  dataKey="value"
                  stroke="none"
                >
                  {chartData.map((entry, index) => (
                    <Cell 
                      key={`cell-${index}`} 
                      fill={entry.color} 
                      className="hover:opacity-80 transition-opacity cursor-pointer"
                    />
                  ))}
                </Pie>
                <Tooltip 
                  contentStyle={{ 
                    backgroundColor: 'rgba(9, 9, 11, 0.9)', 
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: '24px',
                    backdropFilter: 'blur(16px)',
                    padding: '12px 20px',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                  }}
                  itemStyle={{ color: '#fff', fontWeight: 'bold', fontSize: '12px' }}
                  formatter={(value: number) => [`R$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`, 'Valor']}
                />
              </PieChart>
            </ResponsiveContainer>
            
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center pointer-events-none">
              <p className="text-[8px] md:text-[10px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-1">Total</p>
              <p className="text-lg md:text-2xl font-black text-white tracking-tighter">
                {formatBRL(summary.currentValue)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 xs:grid-cols-2 gap-3 md:gap-4 mt-8 md:mt-12 relative z-10">
            {chartData.map((item, i) => (
              <div key={i} className="flex items-center justify-between p-4 md:p-5 bg-white/5 rounded-xl md:rounded-2xl border border-white/5 hover:bg-white/10 transition-all group/item">
                <div className="flex items-center gap-3 md:gap-4">
                  <div className="w-2 h-2 md:w-3 md:h-3 rounded-full shadow-lg" style={{ backgroundColor: item.color }} />
                  <span className="text-[10px] md:text-xs font-black text-zinc-300 uppercase tracking-widest group-hover/item:text-white transition-colors truncate max-w-[80px] md:max-w-none">{item.name}</span>
                </div>
                <span className="text-[9px] md:text-[10px] font-black text-white bg-white/10 px-2 py-1 md:px-3 md:py-1.5 rounded-lg md:rounded-xl">
                  {summary.currentValue > 0 ? formatPct2((item.value / summary.currentValue) * 100) : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Dividend Evolution */}
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-12 rounded-[2rem] md:rounded-[3.5rem] shadow-2xl relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-125 transition-transform duration-700" />
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8 md:mb-12 relative z-10">
            <div className="flex items-center gap-4 md:gap-5">
              <div className="p-3 md:p-5 bg-zinc-800/50 rounded-xl md:rounded-[1.5rem] border border-white/5 shadow-xl">
                <BarChartIcon size={20} className="md:w-7 md:h-7 text-emerald-400" />
              </div>
              <div>
                <h2 className="text-base md:text-xl font-black text-white tracking-tight">Evolução</h2>
                <p className="text-[9px] md:text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-1">Proventos Mensais</p>
              </div>
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 md:px-4 md:py-2 bg-white/5 rounded-xl border border-white/5 w-fit">
              <TrendingUp size={12} className="text-emerald-500 md:w-3.5 md:h-3.5" />
              <span className="text-[9px] md:text-[10px] font-black text-zinc-400 uppercase tracking-widest">Crescimento</span>
            </div>
          </div>
          <div className="h-[300px] md:h-[400px] relative z-10">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dividendData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="barGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity={1} />
                    <stop offset="100%" stopColor="#10b981" stopOpacity={0.3} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.05)" />
                <XAxis 
                  dataKey="month" 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fill: '#71717a', fontSize: 9, fontWeight: 'bold' }}
                  dy={10}
                />
                <YAxis 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fill: '#71717a', fontSize: 9, fontWeight: 'bold' }}
                  tickFormatter={(value) => `R$ ${value}`}
                />
                <Tooltip 
                  cursor={{ fill: 'rgba(255,255,255,0.05)', radius: 12 }}
                  contentStyle={{ 
                    backgroundColor: 'rgba(9, 9, 11, 0.9)', 
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: '24px',
                    backdropFilter: 'blur(16px)',
                    padding: '12px 20px',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                  }}
                  itemStyle={{ color: '#fff', fontWeight: 'bold', fontSize: '12px' }}
                  formatter={(value: number) => [`R$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`, 'Total']}
                />
                <Bar 
                  dataKey="amount" 
                  fill="url(#barGradient)" 
                  radius={[12, 12, 4, 4]} 
                  barSize={window.innerWidth < 768 ? 24 : 40}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-8 md:mt-10 p-5 md:p-6 bg-amber-500/5 rounded-2xl md:rounded-[2rem] border border-amber-500/10 relative z-10">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 md:w-10 md:h-10 bg-amber-500/20 rounded-lg md:rounded-xl flex items-center justify-center">
                  <TrendingUp size={16} className="text-amber-500 md:w-5 md:h-5" />
                </div>
                <div>
                  <p className="text-[8px] md:text-[10px] font-black text-amber-500/60 uppercase tracking-[0.2em]">Média Mensal</p>
                  <p className="text-base md:text-lg font-black text-white tracking-tight">
                    {formatBRL(
                      dividendData.reduce((acc, d) => acc + d.amount, 0) / (dividendData.length || 1)
                    )}
                  </p>
                </div>
              </div>
              <div className="sm:text-right">
                <p className="text-[8px] md:text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Total Ano</p>
                <p className="text-base md:text-lg font-black text-white tracking-tight">
                  {formatBRL(
                    dividendData.reduce((acc, d) => acc + d.amount, 0)
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Analysis Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-8">
          <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-110 transition-transform duration-700" />
            <div className="flex items-center justify-between mb-8 relative z-10">
              <div className="flex items-center gap-4">
                <div className="p-3 bg-emerald-500/10 rounded-2xl border border-emerald-500/10">
                  <PieChartIcon className="text-emerald-500" size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Análise de Alocação</h3>
                  <p className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-1">Inteligência Estratégica</p>
                </div>
              </div>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 relative z-10">
              <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={[
                        { name: 'Ações', value: summary.totalStocks || 0 },
                        { name: 'FIIs', value: summary.totalFIIs || 0 }
                      ]}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={80}
                      paddingAngle={5}
                      dataKey="value"
                    >
                      <Cell fill="#10b981" />
                      <Cell fill="#3b82f6" />
                    </Pie>
                    <Tooltip 
                      contentStyle={{ backgroundColor: '#18181b', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '12px' }}
                      itemStyle={{ color: '#fff', fontSize: '12px', fontWeight: 'bold' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-4 flex flex-col justify-center">
                {[
                  { name: 'Ações', color: 'bg-emerald-500', value: summary.totalStocks || 0 },
                  { name: 'FIIs', color: 'bg-blue-500', value: summary.totalFIIs || 0 }
                ].map((item) => (
                  <div key={item.name} className="p-4 bg-white/5 rounded-2xl border border-white/5 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className={`w-3 h-3 rounded-full ${item.color}`} />
                      <span className="text-sm font-black text-white">{item.name}</span>
                    </div>
                    <span className="text-sm font-black text-zinc-400">
                      {summary.currentValue > 0 ? formatPct2((item.value / summary.currentValue) * 100) : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {isAdmin && (
          <div className="space-y-8">
            <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl relative overflow-hidden group h-full">
              <div className="absolute top-0 right-0 w-64 h-64 bg-blue-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-110 transition-transform duration-700" />
              <div className="flex items-center gap-4 mb-8 relative z-10">
                <div className="p-3 bg-blue-500/10 rounded-2xl border border-blue-500/10">
                  <Clock className="text-blue-500" size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Alertas de Ativos</h3>
                  <p className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-1">Monitoramento Ativo</p>
                </div>
              </div>

              <div className="space-y-4 relative z-10">
                {[
                  ...assets.filter(a => (a.targetPrice && a.currentPrice < a.targetPrice) || (a.profitGoal && (a.averagePrice > 0 ? ((a.currentPrice - a.averagePrice) / a.averagePrice * 100) : -Infinity) >= a.profitGoal)).map(asset => ({
                    id: asset.id,
                    symbol: asset.symbol,
                    type: asset.targetPrice && asset.currentPrice < asset.targetPrice ? 'OPPORTUNITY' : 'GOAL',
                    message: asset.targetPrice && asset.currentPrice < asset.targetPrice ? `Abaixo do preço teto (${formatBRL(asset.targetPrice)})` : `Meta de lucro de ${asset.profitGoal}% atingida`
                  })),
                  ...dividendAlerts.map(div => ({
                    id: `div-${div.id}`,
                    symbol: div.symbol,
                    type: 'DIVIDEND',
                    message: `Data-Com em ${new Date(div.dataCom!).toLocaleDateString()}`
                  }))
                ].length > 0 ? (
                  [
                    ...assets.filter(a => (a.targetPrice && a.currentPrice < a.targetPrice) || (a.profitGoal && (a.averagePrice > 0 ? ((a.currentPrice - a.averagePrice) / a.averagePrice * 100) : -Infinity) >= a.profitGoal)).map(asset => ({
                      id: asset.id,
                      symbol: asset.symbol,
                      type: asset.targetPrice && asset.currentPrice < asset.targetPrice ? 'OPPORTUNITY' : 'GOAL',
                      message: asset.targetPrice && asset.currentPrice < asset.targetPrice ? `Abaixo do preço teto (${formatBRL(asset.targetPrice)})` : `Meta de lucro de ${asset.profitGoal}% atingida`
                    })),
                    ...dividendAlerts.map(div => ({
                      id: `div-${div.id}`,
                      symbol: div.symbol,
                      type: 'DIVIDEND',
                      message: `Data-Com em ${new Date(div.dataCom!).toLocaleDateString()}`
                    }))
                  ].map(alert => (
                    <div key={alert.id} className="p-4 bg-white/5 rounded-2xl border border-white/5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-black text-white">{alert.symbol}</span>
                        {alert.type === 'OPPORTUNITY' && (
                          <span className="text-[10px] font-black text-emerald-500 uppercase tracking-widest bg-emerald-500/10 px-2 py-1 rounded-lg">Oportunidade</span>
                        )}
                        {alert.type === 'GOAL' && (
                          <span className="text-[10px] font-black text-blue-500 uppercase tracking-widest bg-blue-500/10 px-2 py-1 rounded-lg">Meta Atingida</span>
                        )}
                        {alert.type === 'DIVIDEND' && (
                          <span className="text-[10px] font-black text-purple-500 uppercase tracking-widest bg-purple-500/10 px-2 py-1 rounded-lg">Dividendo</span>
                        )}
                      </div>
                      <p className="text-[10px] text-zinc-500 font-medium">
                        {alert.message}
                      </p>
                    </div>
                  ))
                ) : (
                  <div className="py-12 text-center">
                    <p className="text-sm text-zinc-600 font-medium italic">Nenhum alerta ativo no momento.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dividend Intelligence Section */}
      {isAdmin && (
        <div className="mt-12">
          <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-64 h-64 bg-purple-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-110 transition-transform duration-700" />
            
            <div className="flex items-center justify-between mb-8 relative z-10">
              <div className="flex items-center gap-4">
                <div className="p-3 bg-purple-500/10 rounded-2xl border border-purple-500/10">
                  <Sparkles className="text-purple-500" size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Inteligência de Dividendos</h3>
                  <p className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-1">Análise Preditiva e Histórica</p>
                </div>
              </div>
              
              <button
                onClick={handleAnalyzeDividends}
                disabled={isAnalyzingDividends || dividends.length === 0}
                className="flex items-center gap-2 px-6 py-3 bg-purple-600 hover:bg-purple-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-black uppercase tracking-widest rounded-2xl transition-all shadow-lg shadow-purple-500/20 active:scale-95"
              >
                {isAnalyzingDividends ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : (
                  <Sparkles size={16} />
                )}
                Analisar Carteira
              </button>
            </div>

            <div className="relative z-10">
              {dividendAnalysis ? (
                <div className="p-6 bg-white/5 rounded-3xl border border-white/5">
                  <div className="prose prose-invert prose-sm max-w-none">
                    <div className="text-zinc-300 whitespace-pre-wrap font-medium leading-relaxed">
                      {dividendAnalysis}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-20 text-center bg-white/5 rounded-3xl border border-dashed border-white/10">
                  <Sparkles size={48} className="mx-auto text-zinc-700 mb-4 opacity-20" />
                  <p className="text-zinc-500 font-medium italic">
                    {dividends.length > 0 
                      ? "Clique no botão acima para gerar uma análise detalhada dos seus dividendos."
                      : "Adicione ativos e sincronize seus dividendos para habilitar a inteligência preditiva."}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Simulador Section (Placeholder) */}
      {isAdmin && (
        <div className="mt-12">
          <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-12 rounded-[2.5rem] shadow-2xl relative overflow-hidden group text-center">
            <div className="absolute top-0 right-0 w-64 h-64 bg-amber-500/5 blur-[100px] rounded-full -mr-32 -mt-32 group-hover:scale-110 transition-transform duration-700" />
            <Target size={48} className="mx-auto text-zinc-700 mb-6 opacity-20" />
            <h3 className="text-2xl font-black text-white tracking-tight mb-2">Simulador de Carteira</h3>
            <p className="text-zinc-500 font-bold uppercase tracking-[0.2em] mb-4">Módulo em Desenvolvimento</p>
            <div className="inline-flex items-center gap-2 px-6 py-2 bg-white/5 border border-white/10 rounded-full">
              <span className="text-[10px] font-black text-zinc-400 uppercase tracking-widest italic">Função em desenvolvimento</span>
            </div>
          </div>
        </div>
      )}

      {/* Clear Portfolio Confirmation Modal */}
      <AnimatePresence>
      </AnimatePresence>

      {/* Clear Portfolio Confirmation Modal */}
    </div>
  );
};
