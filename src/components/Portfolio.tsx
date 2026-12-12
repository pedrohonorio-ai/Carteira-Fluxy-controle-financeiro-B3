import React, { useState } from 'react';
import { 
  Plus, 
  Search, 
  Filter, 
  ArrowUpRight, 
  ArrowDownRight,
  MoreVertical,
  ChevronRight,
  Edit2,
  Trash2,
  X,
  ShieldCheck,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  RefreshCw
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Asset, TransactionType, Dividend, Transaction } from '../types';
import { portfolioService } from '../services/portfolioService';
import { geminiService } from '../services/geminiService';
import { marketService } from '../services/marketService';
import { AssetAutocomplete } from './AssetAutocomplete';
import { assetService, B3Asset } from '../services/assetService';
import { auth } from '../firebase';
import {
  assessDividendBase,
  dedupeDividends,
  dividendTotal,
  dividendYield12m,
  filterUserReceivedDividends,
  isAnnouncedStatus,
  safePercent,
  yieldOnCost,
} from '../lib/ledger/income';
import { todayInSaoPaulo } from '../lib/ledger/performance';
import { formatBRL, formatDateOnly, formatNumber2, formatPct2, roundMoney } from '../lib/utils';

interface PortfolioProps {
  assets: Asset[];
  dividends: Dividend[];
  transactions: Transaction[];
}

export const Portfolio: React.FC<PortfolioProps> = ({ assets, dividends, transactions }) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState<'ALL' | 'STOCK' | 'FII'>('ALL');
  
  // Form state for new transaction
  const [symbol, setSymbol] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [type, setType] = useState<TransactionType>('BUY');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);

  // Form state for editing asset
  const [editName, setEditName] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editQuantity, setEditQuantity] = useState('');
  const [editAveragePrice, setEditAveragePrice] = useState('');
  const [editTargetPrice, setEditTargetPrice] = useState('');
  const [editProfitGoal, setEditProfitGoal] = useState('');
  const [isUpdatingIndicators, setIsUpdatingIndicators] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<'ASSETS' | 'TRANSACTIONS'>('ASSETS');

  const filteredAssets = assets.filter(a => {
    const matchesSearch = a.symbol.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         (a.name && a.name.toLowerCase().includes(searchTerm.toLowerCase()));
    const matchesFilter = filterType === 'ALL' || a.type === filterType;
    return matchesSearch && matchesFilter;
  });

  // Get all transactions
  const allTransactions = [...transactions]
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const filteredTransactions = allTransactions.filter(t => {
    const matchesSearch = t.symbol.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesFilter = filterType === 'ALL' || assets.find(a => a.symbol === t.symbol)?.type === filterType;
    return matchesSearch && matchesFilter;
  });

  // Cálculos com guarda/base (correção 2026-12-12): custo nunca
  // negativo, divisão por PM/custo zero vira "—", YoC só com base
  // completa + 12 meses (antes: totalDividends ÷ (custo || 1) gerava
  // YoC de base parcial, ex. ~52%).
  const today = todayInSaoPaulo();
  const safeQty = (a: Asset) => (Number.isFinite(a.quantity) && a.quantity > 0 ? a.quantity : 0);
  const totalCostAll = roundMoney(assets.reduce(
    (acc, a) => acc + roundMoney(Math.max(0, safeQty(a) * (Number.isFinite(a.averagePrice) ? a.averagePrice : 0))),
    0,
  ));
  const totalValueAll = roundMoney(assets.reduce(
    (acc, a) => acc + roundMoney(safeQty(a) * (Number.isFinite(a.currentPrice) && a.currentPrice > 0 ? a.currentPrice : 0)),
    0,
  ));
  const baseAssessment = assessDividendBase({ dividends, transactions, today });
  const portfolioYoc = yieldOnCost({ dividends, transactions, totalCost: totalCostAll, today });
  const receivedBySymbol = new Map<string, number>();
  for (const d of filterUserReceivedDividends(dividends, transactions)) {
    const sym = d.symbol.toUpperCase();
    receivedBySymbol.set(sym, (receivedBySymbol.get(sym) ?? 0) + dividendTotal(d));
  }
  // Venda maior que a posição registrada (quantidade acumulada negativa
  // em algum ponto) ou asset com quantidade negativa: sinalizar.
  const oversoldSymbols = new Set<string>();
  {
    const bySymbol = new Map<string, Transaction[]>();
    for (const t of transactions) {
      const sym = t.symbol.toUpperCase();
      const list = bySymbol.get(sym) ?? [];
      list.push(t);
      bySymbol.set(sym, list);
    }
    for (const [sym, list] of bySymbol) {
      let qty = 0;
      for (const t of [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
        qty += t.type === 'BUY' ? t.quantity : -t.quantity;
        if (qty < -1e-9) oversoldSymbols.add(sym);
      }
    }
    for (const a of assets) if (a.quantity < 0) oversoldSymbols.add(a.symbol.toUpperCase());
  }

  const handleSelectAsset = async (asset: B3Asset) => {
    setSymbol(asset.ticker);
    setIsSearching(true);
    try {
      const prices = await marketService.fetchCurrentPrices([{ symbol: asset.ticker } as Asset]);
      if (prices.length > 0) {
        setPrice(prices[0].price.toString());
      }
    } catch (error) {
      console.error("Error fetching price for selected asset:", error);
    } finally {
      setIsSearching(false);
    }
  };

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user) return;
    const uid = user.uid;

    await portfolioService.addTransaction(uid, {
      symbol: symbol.toUpperCase(),
      type,
      quantity: Number(quantity),
      price: Number(price),
      date: new Date(date).toISOString()
    });

    setIsModalOpen(false);
    setSymbol('');
    setQuantity('');
    setPrice('');
  };

  const handleUpdateIndicators = async (asset: Asset) => {
    const user = auth.currentUser;
    if (!user) return;
    const uid = user.uid;
    setIsUpdatingIndicators(asset.symbol);
    try {
      const indicators = await marketService.fetchAssetIndicators([asset]);
      if (indicators.length > 0) {
        await portfolioService.updateAssetIndicators(uid, indicators);
      }
    } catch (error) {
      console.error("Error updating indicators for asset:", error);
    } finally {
      setIsUpdatingIndicators(null);
    }
  };

  const handleEditAsset = (asset: Asset) => {
    setEditingAsset(asset);
    setEditName(asset.name || asset.symbol);
    setEditPrice(asset.currentPrice.toString());
    setEditQuantity(asset.quantity.toString());
    setEditAveragePrice(asset.averagePrice.toString());
    setEditTargetPrice(asset.targetPrice?.toString() || '');
    setEditProfitGoal(asset.profitGoal?.toString() || '');
  };

  const handleUpdateAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || !editingAsset) return;
    const uid = user.uid;

    await portfolioService.updateAsset(uid, editingAsset.id, {
      name: editName,
      currentPrice: Number(editPrice),
      quantity: Number(editQuantity),
      averagePrice: Number(editAveragePrice),
      targetPrice: editTargetPrice ? Number(editTargetPrice) : undefined,
      profitGoal: editProfitGoal ? Number(editProfitGoal) : undefined
    });

    setEditingAsset(null);
  };

  const handleDeleteAsset = async () => {
    const user = auth.currentUser;
    if (!user || !deletingAsset) return;
    const uid = user.uid;
    await portfolioService.deleteAsset(uid, deletingAsset.id, deletingAsset.symbol);
    setDeletingAsset(null);
  };

  return (
    <div className="space-y-8">
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-6 md:gap-8 mb-8 md:mb-16">
        <div className="space-y-3 md:space-y-4">
          <div className="flex items-center gap-3 md:gap-4">
            <div className="h-1 w-8 md:w-12 bg-emerald-500 rounded-full" />
            <span className="text-[9px] md:text-[10px] font-black text-emerald-500 uppercase tracking-[0.3em] md:tracking-[0.4em]">Intelligence System</span>
          </div>
          <h1 className="text-2xl md:text-5xl font-black text-white tracking-tighter leading-none">
            PORTFOLIO<span className="text-emerald-500">.</span>
          </h1>
          <p className="text-zinc-500 font-medium text-base md:text-lg max-w-md leading-relaxed">
            Gerenciamento estratégico de ativos e análise de performance em tempo real.
          </p>
        </div>
        <button 
          onClick={() => setIsModalOpen(true)}
          className="group relative bg-emerald-500 text-black font-black text-[10px] md:text-xs uppercase tracking-[0.2em] px-8 md:px-10 py-5 md:py-6 rounded-2xl md:rounded-[2rem] flex items-center justify-center gap-3 md:gap-4 hover:bg-emerald-400 transition-all shadow-2xl shadow-emerald-500/20 active:scale-[0.98] overflow-hidden w-full md:w-auto"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/30 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-1000" />
          <Plus size={18} className="md:w-5 md:h-5" />
          <span>Nova Transação</span>
        </button>
      </header>

      {/* Portfolio Summary */}
      <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-3 gap-4 md:gap-6">
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-8 rounded-2xl md:rounded-3xl relative overflow-hidden group hover:border-white/20 transition-all shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 md:w-40 md:h-40 bg-white/5 blur-[60px] md:blur-[80px] rounded-full -mr-16 -mt-16 md:-mr-20 md:-mt-20 group-hover:scale-125 transition-transform duration-700" />
          <p className="text-[8px] md:text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 md:mb-4 relative z-10">Total Investido</p>
          <p className="text-2xl md:text-3xl font-black text-white tracking-tighter relative z-10 leading-none">
            {formatBRL(totalCostAll)}
          </p>
        </div>
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-8 rounded-2xl md:rounded-3xl relative overflow-hidden group hover:border-emerald-500/30 transition-all shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 md:w-40 md:h-40 bg-emerald-500/5 blur-[60px] md:blur-[80px] rounded-full -mr-16 -mt-16 md:-mr-20 md:-mt-20 group-hover:scale-125 transition-transform duration-700" />
          <p className="text-[8px] md:text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 md:mb-4 relative z-10">Patrimônio Atual</p>
          <p className="text-2xl md:text-3xl font-black text-emerald-500 tracking-tighter relative z-10 leading-none">
            {formatBRL(totalValueAll)}
          </p>
        </div>
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-6 md:p-8 rounded-2xl md:rounded-3xl relative overflow-hidden group hover:border-blue-500/30 transition-all shadow-2xl xs:col-span-2 md:col-span-1">
          <div className="absolute top-0 right-0 w-32 h-32 md:w-40 md:h-40 bg-blue-500/5 blur-[60px] md:blur-[80px] rounded-full -mr-16 -mt-16 md:-mr-20 md:-mt-20 group-hover:scale-125 transition-transform duration-700" />
          <p className="text-[8px] md:text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 md:mb-4 relative z-10">Yield on Cost (12 meses)</p>
          <p className="text-xl md:text-2xl font-black text-blue-500 tracking-tighter relative z-10 leading-none">
            {portfolioYoc.pct != null ? formatPct2(portfolioYoc.pct) : '—'}
          </p>
          <p className="text-[10px] font-bold text-amber-400 mt-2 relative z-10">
            {portfolioYoc.pct == null
              ? 'Base incompleta — importe a posição completa para ver o yield.'
              : portfolioYoc.warning}
          </p>
        </div>
      </div>

      {baseAssessment.warning && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl">
          <p className="text-sm font-medium text-amber-400">{baseAssessment.warning}</p>
        </div>
      )}

      {/* Tab Switcher & Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 mb-10">
        <div className="flex items-center gap-2 p-1.5 bg-zinc-900/40 backdrop-blur-2xl border border-white/10 rounded-2xl md:rounded-[2rem] w-fit shadow-2xl">
          <button 
            onClick={() => setActiveView('ASSETS')}
            className={`px-8 md:px-10 py-4 md:py-5 rounded-xl md:rounded-[1.5rem] text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] md:tracking-[0.3em] transition-all relative overflow-hidden ${activeView === 'ASSETS' ? 'bg-emerald-500 text-black shadow-2xl shadow-emerald-500/20 scale-105 z-10' : 'text-zinc-500 hover:text-white hover:bg-white/5'}`}
          >
            Ativos
          </button>
          <button 
            onClick={() => setActiveView('TRANSACTIONS')}
            className={`px-8 md:px-10 py-4 md:py-5 rounded-xl md:rounded-[1.5rem] text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] md:tracking-[0.3em] transition-all relative overflow-hidden ${activeView === 'TRANSACTIONS' ? 'bg-emerald-500 text-black shadow-2xl shadow-emerald-500/20 scale-105 z-10' : 'text-zinc-500 hover:text-white hover:bg-white/5'}`}
          >
            Transações
          </button>
        </div>

        <div className="flex flex-col md:flex-row items-center gap-4 flex-1 lg:max-w-3xl">
          <div className="relative group flex-1 w-full">
            <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500/20 to-blue-500/20 rounded-2xl md:rounded-3xl blur opacity-0 group-focus-within:opacity-100 transition duration-500" />
            <div className="relative">
              <Search className="absolute left-5 md:left-6 top-1/2 -translate-y-1/2 text-zinc-500 group-focus-within:text-emerald-500 transition-colors" size={20} />
              <input 
                type="text" 
                placeholder="Buscar ativo por ticker ou nome..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-zinc-900/40 backdrop-blur-2xl border border-white/10 rounded-2xl md:rounded-3xl py-4 md:py-6 pl-14 md:pl-16 pr-6 md:pr-8 text-white focus:outline-none focus:border-emerald-500/50 transition-all font-black text-xs md:text-sm uppercase tracking-widest placeholder:text-zinc-600 shadow-2xl"
              />
            </div>
          </div>
          <div className="flex gap-2 md:gap-3 p-1.5 md:p-2 bg-zinc-900/40 backdrop-blur-2xl border border-white/10 rounded-2xl md:rounded-3xl shadow-2xl overflow-x-auto no-scrollbar">
            {['ALL', 'STOCK', 'FII'].map((type) => (
              <button
                key={type}
                onClick={() => setFilterType(type as any)}
                className={`px-6 md:px-10 py-3 md:py-4 rounded-xl md:rounded-2xl text-[9px] md:text-[10px] font-black uppercase tracking-[0.2em] md:tracking-[0.3em] transition-all relative overflow-hidden whitespace-nowrap ${
                  filterType === type 
                  ? 'bg-white text-black shadow-2xl scale-105 z-10' 
                  : 'text-zinc-500 hover:text-zinc-300 hover:bg-white/5'
                }`}
              >
                {type === 'ALL' ? 'Todos' : type === 'STOCK' ? 'Ações' : 'FIIs'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Assets Grid / Transactions View */}
      {activeView === 'ASSETS' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {filteredAssets.map((asset, i) => {
          const qty = safeQty(asset);
          const totalValue = roundMoney(qty * (Number.isFinite(asset.currentPrice) && asset.currentPrice > 0 ? asset.currentPrice : 0));
          const totalCost = roundMoney(Math.max(0, qty * (Number.isFinite(asset.averagePrice) ? asset.averagePrice : 0)));
          const profit = roundMoney(totalValue - totalCost);

          // Proventos recebidos do ativo: soma do amount (total), sem
          // dupla multiplicação; YoC local só com base completa/12m.
          const totalDividends = dividends.length > 0
            ? (receivedBySymbol.get(asset.symbol.toUpperCase()) ?? 0)
            : (asset.totalDividends || 0);
          const assetYoc = yieldOnCost({
            dividends, transactions, totalCost, today, symbol: asset.symbol,
          });
          // DY ao vivo com o mesmo portão do YoC (base completa + 12m);
          // o DY gravado no asset pode estar velho/de base parcial.
          const assetDy = dividendYield12m({
            dividends,
            transactions,
            currentPrice: Number.isFinite(asset.currentPrice) ? asset.currentPrice : 0,
            today,
            symbol: asset.symbol,
          });
          // % de lucro só quando a base do ativo é completa (abertura
          // pelo fechamento mede variação desde a referência, não lucro).
          const assetBase = assessDividendBase({
            dividends: dividends.filter(
              (d) => d.symbol.toUpperCase() === asset.symbol.toUpperCase(),
            ),
            transactions: transactions.filter(
              (t) => t.symbol.toUpperCase() === asset.symbol.toUpperCase(),
            ),
            today,
          });
          const profitPercent =
            assetBase.complete && asset.currentPrice > 0
              ? safePercent(profit, totalCost)
              : null;
          const isOversold = oversoldSymbols.has(asset.symbol.toUpperCase());

          const upcomingDividend = dedupeDividends(
            dividends.filter(d => d.symbol === asset.symbol && isAnnouncedStatus(d.status)),
          )
            .filter(d => d.date.slice(0, 10) >= today)
            .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];

          return (
            <motion.div 
              key={asset.id}
              initial={{ opacity: 0, y: 30 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05, duration: 0.5 }}
              className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-3xl hover:border-white/20 transition-all group relative overflow-hidden shadow-2xl"
            >
              <div className={`absolute top-0 right-0 w-80 h-80 ${asset.type === 'STOCK' ? 'bg-emerald-500/5' : 'bg-blue-500/5'} blur-[120px] rounded-full -mr-40 -mt-40 group-hover:opacity-100 transition-opacity`} />
              
              <div className="flex justify-between items-start mb-8 relative z-10">
                <div className="flex items-center gap-6">
                  <div className={`w-14 h-14 rounded-2xl flex items-center justify-center font-black text-lg border border-white/10 shadow-2xl ${asset.type === 'STOCK' ? 'bg-emerald-500/10 text-emerald-500' : 'bg-blue-500/10 text-blue-500'}`}>
                    {asset.symbol.slice(0, 2)}
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-white tracking-tighter leading-none">{asset.symbol}</h3>
                    <p className="text-[9px] text-zinc-500 font-black uppercase tracking-[0.3em] mt-1.5">{asset.name !== asset.symbol ? asset.name : (asset.type === 'STOCK' ? 'Ação' : 'Fundo Imobiliário')}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <button 
                    onClick={() => handleEditAsset(asset)}
                    className="p-3 bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10 rounded-xl transition-all border border-white/5"
                  >
                    <Edit2 size={16} />
                  </button>
                  <button 
                    onClick={() => setDeletingAsset(asset)}
                    className="p-3 bg-white/5 text-zinc-400 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-all border border-white/5"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              {asset.quoteMissing && (
                <p className="mb-6 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-[11px] font-bold text-amber-400 relative z-10">
                  Sem cotação nova na fonte — usando a última cotação salva{asset.lastQuoteAt ? ` de ${formatDateOnly(asset.lastQuoteAt)}` : ''} ({formatBRL(asset.currentPrice)}); posição e lucro abaixo são dessa data.
                </p>
              )}
              {isOversold && (
                <p className="mb-6 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-[11px] font-bold text-amber-400 relative z-10">
                  Venda maior que a posição registrada — custo limitado a zero aqui; confira o histórico/importe a posição completa.
                </p>
              )}
              <div className="grid grid-cols-1 xs:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 mb-8 relative z-10">
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Quantidade</p>
                  <p className="text-base font-black text-white tracking-tight">{asset.quantity}</p>
                </div>
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Preço Médio</p>
                  <p className="text-base font-black text-white tracking-tight">{formatBRL(asset.averagePrice)}</p>
                </div>
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Preço Atual</p>
                  <p className="text-base font-black text-white tracking-tight">{formatBRL(asset.currentPrice)}</p>
                  {asset.quoteMissing && <p className="text-[9px] font-bold text-amber-400">última cotação{asset.lastQuoteAt ? ` · ${formatDateOnly(asset.lastQuoteAt)}` : ''}</p>}
                </div>
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Total Proventos</p>
                  <p className="text-base font-black text-emerald-500 tracking-tight">{formatBRL(totalDividends)}</p>
                </div>
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Yield on Cost</p>
                  <p className="text-base font-black text-emerald-400 tracking-tight">{assetYoc.pct != null ? formatPct2(assetYoc.pct) : '—'}</p>
                </div>
                <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">DY (Carteira)</p>
                  <p className="text-base font-black text-blue-400 tracking-tight">{assetDy.pct != null ? formatPct2(assetDy.pct) : '—'}</p>
                </div>
                {asset.targetPrice && (
                  <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                    <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Preço Teto</p>
                    <p className={`text-base font-black tracking-tight ${asset.currentPrice < asset.targetPrice ? 'text-emerald-500' : 'text-zinc-400'}`}>{formatBRL(asset.targetPrice)}</p>
                  </div>
                )}
                {asset.profitGoal != null && profitPercent != null && (
                  <div className="p-4 bg-zinc-950/40 rounded-2xl border border-white/5">
                    <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Meta Lucro</p>
                    <p className={`text-base font-black tracking-tight ${profitPercent >= asset.profitGoal ? 'text-emerald-500' : 'text-zinc-400'}`}>{asset.profitGoal}%</p>
                  </div>
                )}
              </div>

              {/* Fundamentalist Indicators */}
              <div className="mb-8 p-5 bg-zinc-950/50 rounded-2xl border border-zinc-800/50 relative z-10">
                <div className="flex items-center justify-between mb-5">
                  <div className="flex items-center gap-2.5">
                    <div className="p-1.5 bg-blue-500/10 rounded-lg">
                      <ShieldCheck size={14} className="text-blue-500" />
                    </div>
                    <span className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em]">Indicadores Fundamentalistas (Mercado) — Indicativo</span>
                  </div>
                  <button 
                    onClick={() => handleUpdateIndicators(asset)}
                    disabled={isUpdatingIndicators === asset.symbol}
                    className="p-2 bg-white/5 hover:bg-white/10 rounded-lg text-[9px] font-black text-zinc-400 hover:text-white transition-all flex items-center gap-2"
                  >
                    <RefreshCw size={10} className={isUpdatingIndicators === asset.symbol ? 'animate-spin' : ''} />
                    {isUpdatingIndicators === asset.symbol ? 'ATUALIZANDO...' : 'ATUALIZAR'}
                  </button>
                </div>

                {asset.indicators ? (
                  <>
                    <div className="grid grid-cols-2 xs:grid-cols-4 gap-3 text-center">
                      <div className="space-y-1" title={asset.type === 'FII' ? undefined : (asset.indicators.pl != null ? `P/L = preço ÷ LPA dos últimos 12 meses${asset.indicators.fundamentalsAsOf ? `, balanço de ${asset.indicators.fundamentalsAsOf.split('-').reverse().join('/')}` : ''}. Calculado aqui, não copiado da fonte de dados.` : 'P/L = preço ÷ LPA dos últimos 12 meses. Sem lucro no período, não há P/L.')}>
                        <p className="text-[9px] text-zinc-600 font-black uppercase tracking-wider">P/L</p>
                        {/* Ação sem lucro (EPS ≤ 0): "n/d", nunca P/L negativo.
                            FII não tem P/L: "-". */}
                        <p className="text-xs font-black text-zinc-300">{asset.type === 'FII' ? '-' : (asset.indicators.pl != null ? formatNumber2(asset.indicators.pl) : 'n/d')}</p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-[9px] text-zinc-600 font-black uppercase tracking-wider">P/VP</p>
                        <p className="text-xs font-black text-zinc-300">{asset.indicators.pvp != null ? formatNumber2(asset.indicators.pvp) : '-'}</p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-[9px] text-zinc-600 font-black uppercase tracking-wider">DY</p>
                        <p className="text-xs font-black text-emerald-500">{asset.indicators.dy != null ? formatPct2(asset.indicators.dy) : '-'}</p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-[9px] text-zinc-600 font-black uppercase tracking-wider">ROE</p>
                        <p className="text-xs font-black text-zinc-300">{asset.indicators.roe != null ? formatPct2(asset.indicators.roe) : '-'}</p>
                      </div>
                    </div>
                    {asset.indicators.plOutlier && (
                      <p className="mt-3 text-[10px] text-amber-500 font-medium">
                        P/L acima de 50 — o lucro pode estar deprimido por eventos pontuais (baixa não recorrente, impairment). Não use este P/L isolado para decidir.
                      </p>
                    )}
                    <p className="mt-3 text-[9px] text-zinc-600 font-medium">
                      Indicativo — ferramenta educativa e de cálculo, não é recomendação de investimento.
                      {asset.indicators.fundamentalsAsOf ? ` Fundamentos com base no balanço de ${asset.indicators.fundamentalsAsOf.split('-').reverse().join('/')}.` : ''}
                    </p>
                    {asset.type === 'FII' && (
                      <p className="mt-2 text-[9px] text-zinc-500 font-medium">
                        Checklist de FII parcial — P/VP, DY e nº de cotistas. Vacância não avaliada (exige outra fonte de dados).
                      </p>
                    )}
                    {asset.indicators.ceilingPrice && (
                      <div className="mt-5 pt-5 border-t border-zinc-800/50 flex items-center justify-between">
                        <div>
                          <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1">Preço Teto (Bazin)</p>
                          <p className="text-base font-black text-white">{formatBRL(asset.indicators.ceilingPrice)}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1">Margem Seg.</p>
                          <p className={`text-base font-black ${asset.indicators.ceilingPrice > asset.currentPrice ? 'text-emerald-500' : 'text-red-500'}`}>
                            {asset.currentPrice > 0 ? formatPct2((asset.indicators.ceilingPrice / asset.currentPrice - 1) * 100) : '—'}
                          </p>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="py-4 text-center">
                    <p className="text-[10px] text-zinc-600 font-medium italic">Indicadores não disponíveis. Clique em atualizar para buscar via IA.</p>
                  </div>
                )}
              </div>

              <div className="pt-6 border-t border-zinc-800/50 flex items-center justify-between relative z-10">
                <div>
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Posição Atual</p>
                  <p className="text-2xl font-black text-white tracking-tight">
                    {formatBRL(totalValue)}
                  </p>
                </div>
                <div className={`text-right ${profit >= 0 ? 'text-emerald-500' : 'text-red-500'}`}>
                  <p className="text-[9px] text-zinc-600 font-black uppercase tracking-[0.2em] mb-1.5">Lucro/Prejuízo</p>
                  <div className="flex items-center justify-end gap-1.5 font-black text-base">
                    {profit >= 0 ? <ArrowUpRight size={18} /> : <ArrowDownRight size={18} />}
                    <span>{profitPercent != null ? formatPct2(profitPercent) : '—'}</span>
                  </div>
                  <p className="text-xs font-black opacity-80">
                    {`${profit >= 0 ? '+' : ''}${formatBRL(profit)}`}{asset.quoteMissing ? ' (última cotação)' : ''}
                  </p>
                </div>
              </div>

              {upcomingDividend && (
                <div className="mt-6 p-4 bg-emerald-500/5 border border-emerald-500/10 rounded-2xl flex items-center justify-between relative z-10 group/div">
                  <div className="flex items-center gap-2.5">
                    <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse shadow-[0_0_10px_rgba(16,185,129,0.5)]" />
                    <span className="text-[9px] font-black text-emerald-500 uppercase tracking-[0.2em]">Próximo Provento</span>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-black text-white">{formatBRL(dividendTotal(upcomingDividend))}</p>
                    <p className="text-[9px] text-zinc-500 font-black uppercase tracking-widest mt-0.5">
                      {formatBRL(upcomingDividend.amountPerShare || (upcomingDividend.quantity > 0 ? dividendTotal(upcomingDividend) / upcomingDividend.quantity : 0))} / cota • paga em {formatDateOnly(upcomingDividend.date)} (anunciado, ainda não pago)
                    </p>
                  </div>
                </div>
              )}
            </motion.div>
          );
        })}
      </div>
      ) : (
        <div className="space-y-4">
          {/* Desktop Table View */}
          <div className="hidden md:block bg-zinc-900/40 backdrop-blur-xl border border-white/10 rounded-[2rem] overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/5">
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Data</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Ativo</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Tipo</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Qtd</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Preço</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Status IA</th>
                    <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Hash Blockchain</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTransactions.map((t) => (
                    <tr key={t.id} className="border-b border-white/5 hover:bg-white/5 transition-colors group">
                      <td className="px-8 py-6">
                        <p className="text-sm font-black text-white">{formatDateOnly(t.date)}</p>
                      </td>
                      <td className="px-8 py-6">
                        <div className="flex items-center gap-3">
                          <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-[10px] font-black ${assets.find(a => a.symbol === t.symbol)?.type === 'STOCK' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-blue-500/20 text-blue-400'}`}>
                            {t.symbol.substring(0, 2)}
                          </div>
                          <p className="text-sm font-black text-white">{t.symbol}</p>
                        </div>
                      </td>
                      <td className="px-8 py-6">
                        <span className={`text-[10px] font-black px-3 py-1 rounded-full uppercase tracking-widest ${t.type === 'BUY' ? 'bg-emerald-500/10 text-emerald-500' : 'bg-red-500/10 text-red-500'}`}>
                          {t.type === 'BUY' ? 'Compra' : 'Venda'}
                        </span>
                      </td>
                      <td className="px-8 py-6">
                        <p className="text-sm font-black text-zinc-300">{t.quantity}</p>
                      </td>
                      <td className="px-8 py-6">
                        <p className="text-sm font-black text-white">{formatBRL(t.price)}</p>
                      </td>
                      <td className="px-8 py-6">
                        <div className="flex items-center gap-2">
                          {t.isAIVerified ? (
                            <div className="flex items-center gap-1.5 text-emerald-500" title={t.verificationReason}>
                              <ShieldCheck size={14} />
                              <span className="text-[10px] font-black uppercase tracking-widest">Auditado</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-zinc-500">
                              <Loader2 size={14} className="animate-spin" />
                              <span className="text-[10px] font-black uppercase tracking-widest">Pendente</span>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-8 py-6">
                        <p className="text-[10px] font-mono text-zinc-600 truncate max-w-[120px]" title={t.hash}>
                          {t.hash || 'Gerando...'}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden space-y-4">
            {filteredTransactions.map((t) => (
              <div key={t.id} className="bg-zinc-900/40 backdrop-blur-xl border border-white/10 p-6 rounded-3xl space-y-4 shadow-xl">
                <div className="flex justify-between items-start">
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-xs font-black ${assets.find(a => a.symbol === t.symbol)?.type === 'STOCK' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-blue-500/20 text-blue-400'}`}>
                      {t.symbol.substring(0, 2)}
                    </div>
                    <div>
                      <p className="text-base font-black text-white leading-none">{t.symbol}</p>
                      <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mt-1.5">{formatDateOnly(t.date)}</p>
                    </div>
                  </div>
                  <span className={`text-[9px] font-black px-3 py-1.5 rounded-lg uppercase tracking-widest ${t.type === 'BUY' ? 'bg-emerald-500/10 text-emerald-500' : 'bg-red-500/10 text-red-500'}`}>
                    {t.type === 'BUY' ? 'Compra' : 'Venda'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 pt-4 border-t border-white/5">
                  <div>
                    <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-1">Quantidade</p>
                    <p className="text-sm font-black text-white">{t.quantity}</p>
                  </div>
                  <div>
                    <p className="text-[9px] font-black text-zinc-500 uppercase tracking-widest mb-1">Preço Unitário</p>
                    <p className="text-sm font-black text-white">{formatBRL(t.price)}</p>
                  </div>
                </div>

                <div className="pt-4 border-t border-white/5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {t.isAIVerified ? (
                      <div className="flex items-center gap-1.5 text-emerald-500">
                        <ShieldCheck size={14} />
                        <span className="text-[9px] font-black uppercase tracking-widest">IA Auditado</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-zinc-500">
                        <Loader2 size={14} className="animate-spin" />
                        <span className="text-[9px] font-black uppercase tracking-widest">Pendente</span>
                      </div>
                    )}
                  </div>
                  <p className="text-[9px] font-mono text-zinc-600 truncate max-w-[100px]">
                    {t.hash ? t.hash.substring(0, 12) + '...' : 'Gerando...'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Transaction Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-lg bg-zinc-900/90 backdrop-blur-2xl border border-zinc-800/50 rounded-[3rem] p-10 shadow-2xl overflow-hidden"
            >
              <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 blur-[100px] rounded-full -mr-32 -mt-32" />
              
              <div className="flex justify-between items-center mb-10 relative z-10">
                <div className="flex items-center gap-4">
                  <div className={`p-4 rounded-2xl border ${type === 'BUY' ? 'bg-emerald-500/10 border-emerald-500/10' : 'bg-red-500/10 border-red-500/10'}`}>
                    <Plus size={28} className={type === 'BUY' ? 'text-emerald-500' : 'text-red-500'} />
                  </div>
                  <div>
                    <h2 className="text-2xl font-black text-white tracking-tight">Nova Transação</h2>
                    <p className="text-zinc-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">Registro de Ativos</p>
                  </div>
                </div>
                <button 
                  onClick={() => setIsModalOpen(false)} 
                  className="p-3 bg-zinc-800/50 hover:bg-zinc-800 rounded-2xl text-zinc-500 hover:text-white transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleAddTransaction} className="space-y-8 relative z-10">
                <div className="grid grid-cols-2 gap-3 p-1.5 bg-zinc-950/50 border border-zinc-800/50 rounded-[1.5rem]">
                  {['BUY', 'SELL'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setType(t as any)}
                      className={`py-3.5 rounded-xl font-black text-xs uppercase tracking-[0.2em] transition-all ${
                        type === t 
                        ? (t === 'BUY' ? 'bg-emerald-500 text-black shadow-lg shadow-emerald-500/20' : 'bg-red-500 text-white shadow-lg shadow-red-500/20')
                        : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {t === 'BUY' ? 'Compra' : 'Venda'}
                    </button>
                  ))}
                </div>

                <div className="space-y-5">
                  <div className="group">
                    <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Ativo (Ticker)</label>
                    <AssetAutocomplete
                      required
                      value={symbol}
                      onChange={setSymbol}
                      onSelect={handleSelectAsset}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-5">
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Quantidade</label>
                      <input 
                        required
                        type="number" 
                        placeholder="0"
                        value={quantity}
                        onChange={(e) => setQuantity(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Preço Unitário</label>
                      <input 
                        required
                        type="number" 
                        step="0.01"
                        placeholder="0,00"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                  </div>

                  <div className="group">
                    <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Data da Operação</label>
                    <input 
                      required
                      type="date" 
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                    />
                  </div>
                </div>

                <button 
                  type="submit"
                  className={`w-full py-5 rounded-[2rem] font-black text-xs uppercase tracking-[0.2em] transition-all shadow-xl active:scale-[0.98] ${
                    type === 'BUY' ? 'bg-emerald-500 text-black shadow-emerald-500/20 hover:bg-emerald-400' : 'bg-red-500 text-white shadow-red-500/20 hover:bg-red-400'
                  }`}
                >
                  Confirmar {type === 'BUY' ? 'Compra' : 'Venda'}
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Asset Modal */}
      <AnimatePresence>
        {editingAsset && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-lg bg-zinc-900/90 backdrop-blur-2xl border border-zinc-800/50 rounded-[3rem] p-10 shadow-2xl overflow-hidden"
            >
              <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 blur-[100px] rounded-full -mr-32 -mt-32" />
              
              <div className="flex justify-between items-center mb-10 relative z-10">
                <div className="flex items-center gap-4">
                  <div className="p-4 bg-emerald-500/10 rounded-2xl border border-emerald-500/10">
                    <Edit2 size={28} className="text-emerald-500" />
                  </div>
                  <div>
                    <h2 className="text-2xl font-black text-white tracking-tight">Editar Ativo</h2>
                    <p className="text-zinc-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">{editingAsset.symbol}</p>
                  </div>
                </div>
                <button 
                  onClick={() => setEditingAsset(null)} 
                  className="p-3 bg-zinc-800/50 hover:bg-zinc-800 rounded-2xl text-zinc-500 hover:text-white transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleUpdateAsset} className="space-y-8 relative z-10">
                <div className="space-y-5">
                  <div className="group">
                    <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Nome do Ativo</label>
                    <input 
                      required
                      type="text" 
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-5">
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Quantidade</label>
                      <input 
                        required
                        type="number" 
                        value={editQuantity}
                        onChange={(e) => setEditQuantity(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Preço Médio</label>
                      <input 
                        required
                        type="number" 
                        step="0.01"
                        value={editAveragePrice}
                        onChange={(e) => setEditAveragePrice(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-5">
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Preço Teto (Manual)</label>
                      <input 
                        type="number" 
                        step="0.01"
                        value={editTargetPrice}
                        onChange={(e) => setEditTargetPrice(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                    <div className="group">
                      <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Meta de Lucro (%)</label>
                      <input 
                        type="number" 
                        step="0.1"
                        value={editProfitGoal}
                        onChange={(e) => setEditProfitGoal(e.target.value)}
                        className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                      />
                    </div>
                  </div>
                  <div className="group">
                    <label className="block text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 ml-1">Preço Atual (Manual)</label>
                    <input 
                      required
                      type="number" 
                      step="0.01"
                      value={editPrice}
                      onChange={(e) => setEditPrice(e.target.value)}
                      className="w-full bg-zinc-950/50 border border-zinc-800/50 rounded-2xl py-4 px-6 text-white focus:outline-none focus:border-emerald-500/50 transition-all group-hover:border-zinc-700/50 font-black"
                    />
                  </div>
                </div>

                <button 
                  type="submit"
                  className="w-full py-5 bg-emerald-500 text-black rounded-[2rem] font-black text-xs uppercase tracking-[0.2em] transition-all shadow-xl shadow-emerald-500/20 hover:bg-emerald-400 active:scale-[0.98]"
                >
                  Salvar Alterações
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deletingAsset && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
            <motion.div 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-md bg-zinc-900/90 backdrop-blur-2xl border border-red-500/20 rounded-[3rem] p-10 shadow-2xl overflow-hidden"
            >
              <div className="absolute top-0 right-0 w-48 h-48 bg-red-500/5 blur-[80px] rounded-full -mr-24 -mt-24" />
              
              <div className="flex flex-col items-center text-center space-y-8 relative z-10">
                <div className="p-8 bg-red-500/10 rounded-full border border-red-500/10">
                  <AlertTriangle className="text-red-500" size={48} />
                </div>
                <div>
                  <h2 className="text-2xl font-black text-white tracking-tight mb-3">Excluir {deletingAsset.symbol}?</h2>
                  <p className="text-zinc-500 text-sm font-medium leading-relaxed">
                    Isso excluirá permanentemente o ativo e todas as suas transações relacionadas. Esta ação não pode ser desfeita.
                  </p>
                </div>
                <div className="flex flex-col w-full gap-4">
                  <button 
                    onClick={handleDeleteAsset}
                    className="w-full py-5 bg-red-500 text-white font-black text-xs uppercase tracking-[0.2em] rounded-2xl hover:bg-red-600 transition-all shadow-xl shadow-red-500/20 active:scale-[0.98]"
                  >
                    Sim, Excluir Ativo
                  </button>
                  <button 
                    onClick={() => setDeletingAsset(null)}
                    className="w-full py-5 bg-zinc-800/50 text-zinc-400 font-black text-xs uppercase tracking-[0.2em] rounded-2xl hover:bg-zinc-800 hover:text-white transition-all"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
