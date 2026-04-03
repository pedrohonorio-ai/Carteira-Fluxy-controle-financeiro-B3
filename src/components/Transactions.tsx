import React, { useState } from 'react';
import { 
  Search, 
  ArrowUpRight, 
  ArrowDownRight, 
  Edit2, 
  Trash2, 
  X,
  TrendingUp,
  Activity,
  History,
  Filter
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Transaction, TransactionType } from '../types';
import { portfolioService } from '../services/portfolioService';
import { AssetAutocomplete } from './AssetAutocomplete';
import { B3Asset } from '../services/assetService';
import { auth } from '../firebase';

interface TransactionsPageProps {
  transactions: Transaction[];
}

export const Transactions: React.FC<TransactionsPageProps> = ({ transactions }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [deletingTransaction, setDeletingTransaction] = useState<Transaction | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  
  // Form state for editing
  const [symbol, setSymbol] = useState('');
  const [type, setType] = useState<TransactionType>('BUY');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const [date, setDate] = useState('');

  const filtered = transactions.filter(t => 
    t.symbol.toLowerCase().includes(searchTerm.toLowerCase())
  ).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const handleEdit = (t: Transaction) => {
    setEditingTransaction(t);
    setSymbol(t.symbol);
    setType(t.type);
    setQuantity(t.quantity.toString());
    setPrice(t.price.toString());
    setDate(new Date(t.date).toISOString().split('T')[0]);
  };

  const handleDelete = async () => {
    const user = auth.currentUser;
    if (!user || !deletingTransaction) return;
    const uid = user.uid;
    setIsDeleting(true);
    try {
      await portfolioService.deleteTransaction(uid, deletingTransaction.id, deletingTransaction.symbol);
      setDeletingTransaction(null);
    } catch (error) {
      console.error("Error deleting transaction:", error);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleSelectAsset = (asset: B3Asset) => {
    setSymbol(asset.ticker);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user || !editingTransaction) return;
    const uid = user.uid;

    await portfolioService.updateTransaction(uid, editingTransaction.id, {
      symbol: symbol.toUpperCase(),
      type,
      quantity: Number(quantity),
      price: Number(price),
      date: new Date(date).toISOString()
    });

    setEditingTransaction(null);
  };

  const stats = {
    total: transactions.length,
    buys: transactions.filter(t => t.type === 'BUY').length,
    sells: transactions.filter(t => t.type === 'SELL').length,
    volume: transactions.reduce((acc, t) => acc + (t.quantity * t.price), 0)
  };

  return (
    <div className="space-y-6 md:space-y-12 pb-20">
      <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 md:gap-8">
        <div className="space-y-6">
          <div className="flex items-center gap-4">
            <div className="h-1 w-12 bg-emerald-500 rounded-full" />
            <span className="text-[10px] font-black text-emerald-500 uppercase tracking-[0.4em]">Operations Ledger</span>
          </div>
          <h1 className="text-4xl md:text-6xl font-black text-white tracking-tighter leading-none">
            TERMINAL<span className="text-emerald-500">.</span>
          </h1>
          <p className="text-zinc-500 font-medium text-xl max-w-2xl leading-relaxed">
            Registro cronológico e auditável de todas as movimentações de capital no mercado financeiro.
          </p>
        </div>
        
        <div className="relative group w-full lg:w-[450px]">
          <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500/20 to-blue-500/20 rounded-[2rem] blur opacity-0 group-focus-within:opacity-100 transition duration-500"></div>
          <div className="relative flex items-center bg-zinc-900/40 backdrop-blur-3xl border border-white/10 rounded-[2rem] px-8 py-6 shadow-2xl">
            <Search className="text-zinc-500 mr-5 group-focus-within:text-emerald-500 transition-colors" size={28} />
            <input 
              type="text" 
              placeholder="FILTRAR POR TICKER..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="bg-transparent w-full text-white placeholder:text-zinc-700 focus:outline-none font-black text-sm uppercase tracking-[0.3em]"
            />
            <div className="p-2 bg-white/5 rounded-xl border border-white/5">
              <Filter size={18} className="text-zinc-500" />
            </div>
          </div>
        </div>
      </header>

      {/* Stats Section */}
      <div className="grid grid-cols-1 xs:grid-cols-2 lg:grid-cols-4 gap-6 md:gap-8">
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-emerald-500/10 rounded-xl border border-emerald-500/10">
              <History size={20} className="text-emerald-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Total Operações</span>
          </div>
          <p className="text-4xl font-black text-white tracking-tighter">{stats.total}</p>
        </div>
        
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-blue-500/10 rounded-xl border border-blue-500/10">
              <TrendingUp size={20} className="text-blue-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Compras</span>
          </div>
          <p className="text-4xl font-black text-white tracking-tighter">{stats.buys}</p>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-red-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-red-500/10 rounded-xl border border-red-500/10">
              <ArrowDownRight size={20} className="text-red-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Vendas</span>
          </div>
          <p className="text-4xl font-black text-white tracking-tighter">{stats.sells}</p>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-amber-500/10 rounded-xl border border-amber-500/10">
              <Activity size={20} className="text-amber-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Volume Total</span>
          </div>
          <p className="text-4xl font-black text-white tracking-tighter">
            {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact' }).format(stats.volume)}
          </p>
        </div>
      </div>

      <div className="relative group">
        <div className="absolute -inset-1 bg-gradient-to-b from-white/5 to-transparent rounded-[4rem] blur-3xl opacity-25"></div>
        <div className="relative bg-zinc-900/40 backdrop-blur-3xl border border-white/10 rounded-[4rem] overflow-hidden shadow-[0_0_100px_rgba(0,0,0,0.5)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/5 bg-white/5">
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Ativo</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Operação</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Volume</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Preço Médio</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Total</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Data</th>
                  <th className="px-12 py-10 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em] text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-12 py-40 text-center">
                      <div className="flex flex-col items-center gap-8">
                        <div className="w-32 h-32 rounded-[3rem] bg-zinc-800/30 border border-white/5 flex items-center justify-center text-zinc-600 shadow-2xl">
                          <History size={48} />
                        </div>
                        <div className="space-y-2">
                          <p className="text-white font-black text-xl tracking-tight">Nenhum registro encontrado</p>
                          <p className="text-zinc-500 font-black text-[10px] uppercase tracking-[0.3em]">Tente ajustar seus filtros de busca</p>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filtered.map((t, i) => (
                    <motion.tr 
                      key={t.id}
                      initial={{ opacity: 0, x: -20 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: i * 0.02 }}
                      className="hover:bg-white/5 transition-all group/row"
                    >
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex items-center gap-4 md:gap-6">
                          <div className={`w-10 h-10 md:w-16 md:h-16 rounded-xl md:rounded-[1.5rem] flex items-center justify-center font-black text-sm md:text-lg shadow-2xl group-hover/row:scale-110 transition-transform border ${
                            t.type === 'BUY' ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/10' : 'bg-red-500/10 text-red-500 border-red-500/10'
                          }`}>
                            {t.symbol.substring(0, 2)}
                          </div>
                          <div className="flex flex-col">
                            <span className="font-black text-white text-lg md:text-2xl tracking-tighter leading-none">{t.symbol}</span>
                            <span className="text-[8px] md:text-[9px] font-black text-zinc-500 uppercase tracking-[0.3em] mt-1 md:mt-2">B3 Exchange</span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <span className={`inline-flex items-center gap-2 md:gap-3 px-3 md:px-6 py-1.5 md:py-3 rounded-xl md:rounded-2xl text-[8px] md:text-[10px] font-black uppercase tracking-[0.2em] shadow-2xl border ${
                          t.type === 'BUY' 
                          ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' 
                          : 'bg-red-500/10 text-red-500 border-red-500/20'
                        }`}>
                          <div className={`w-1.5 h-1.5 md:w-2 md:h-2 rounded-full ${t.type === 'BUY' ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'}`} />
                          {t.type === 'BUY' ? 'Compra' : 'Venda'}
                        </span>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex flex-col">
                          <span className="text-zinc-300 font-black text-base md:text-xl tracking-tight">{t.quantity}</span>
                          <span className="text-[8px] md:text-[9px] font-black text-zinc-600 uppercase tracking-widest mt-1">unidades</span>
                        </div>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex flex-col">
                          <span className="text-zinc-300 font-black text-base md:text-xl tracking-tight">R$ {t.price.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                          <span className="text-[8px] md:text-[9px] font-black text-zinc-600 uppercase tracking-widest mt-1">Preço Unit.</span>
                        </div>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex flex-col">
                          <span className="text-white font-black text-lg md:text-2xl tracking-tighter leading-none">R$ {(t.quantity * t.price).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                          <span className="text-[8px] md:text-[9px] font-black text-zinc-600 uppercase tracking-widest mt-1 md:mt-2">Valor Total</span>
                        </div>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex flex-col">
                          <span className="text-zinc-400 font-black text-sm md:text-base tracking-widest">{new Date(t.date).toLocaleDateString('pt-BR')}</span>
                          <span className="text-[8px] md:text-[9px] font-black text-zinc-600 uppercase tracking-widest mt-1">Efetivação</span>
                        </div>
                      </td>
                      <td className="px-4 md:px-8 py-4 md:py-6">
                        <div className="flex items-center justify-end gap-2 md:gap-4 opacity-0 group-hover/row:opacity-100 transition-all translate-x-6 group-hover/row:translate-x-0">
                          <button 
                            onClick={() => handleEdit(t)}
                            className="p-3 md:p-5 rounded-xl md:rounded-2xl bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10 transition-all border border-white/5 shadow-2xl"
                          >
                            <Edit2 size={16} />
                          </button>
                          <button 
                            onClick={() => setDeletingTransaction(t)}
                            className="p-3 md:p-5 rounded-xl md:rounded-2xl bg-red-500/5 text-red-500/50 hover:text-red-500 hover:bg-red-500/10 transition-all border border-red-500/10 shadow-2xl"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </motion.tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Edit Modal */}
      <AnimatePresence>
        {editingTransaction && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingTransaction(null)}
              className="absolute inset-0 bg-black/90 backdrop-blur-2xl"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 60 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 60 }}
              className="relative w-full max-w-2xl bg-zinc-900/90 backdrop-blur-3xl border border-white/10 rounded-[3rem] md:rounded-[4rem] p-8 md:p-16 shadow-[0_0_150px_rgba(0,0,0,0.6)] overflow-hidden"
            >
              <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-emerald-500 via-blue-500 to-purple-500 opacity-60"></div>
              
              <div className="flex justify-between items-start mb-8 md:mb-16">
                <div>
                  <div className="flex items-center gap-4 mb-4">
                    <div className="w-3 h-3 bg-emerald-500 rounded-full animate-pulse shadow-[0_0_15px_rgba(16,185,129,0.5)]" />
                    <span className="text-[11px] font-black text-emerald-500 uppercase tracking-[0.5em]">Ledger Modification</span>
                  </div>
                  <h2 className="text-4xl md:text-6xl font-black text-white tracking-tighter leading-none text-balance">EDITAR <span className="text-emerald-500">REGISTRO</span></h2>
                  <p className="text-zinc-500 text-[10px] md:text-sm font-bold uppercase tracking-[0.3em] mt-4 opacity-70">Ajuste os parâmetros da operação financeira selecionada</p>
                </div>
                <button 
                  onClick={() => setEditingTransaction(null)} 
                  className="p-3 md:p-5 rounded-xl md:rounded-[2rem] bg-white/5 text-zinc-500 hover:text-white transition-all border border-white/5 hover:scale-110 active:scale-95"
                >
                  <X size={24} className="md:w-8 md:h-8" />
                </button>
              </div>

              <form onSubmit={handleUpdate} className="space-y-8 md:space-y-12">
                <div className="grid grid-cols-2 gap-4 p-2 bg-black/40 border border-white/5 rounded-2xl md:rounded-[2.5rem] shadow-inner">
                  {['BUY', 'SELL'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setType(t as any)}
                      className={`py-4 md:py-7 rounded-xl md:rounded-[2rem] font-black text-[10px] md:text-xs uppercase tracking-[0.4em] transition-all relative overflow-hidden ${
                        type === t 
                        ? (t === 'BUY' ? 'bg-emerald-500 text-black shadow-2xl shadow-emerald-500/30' : 'bg-red-500 text-white shadow-2xl shadow-red-500/30')
                        : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {t === 'BUY' ? 'Compra' : 'Venda'}
                    </button>
                  ))}
                </div>

                <div className="space-y-8">
                  <div className="group">
                    <label className="block text-[11px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-4 ml-2">Ativo Identificador</label>
                    <AssetAutocomplete
                      required
                      value={symbol}
                      onChange={setSymbol}
                      onSelect={handleSelectAsset}
                    />
                  </div>
                  
                  <div className="grid grid-cols-2 gap-8">
                    <div className="group">
                      <label className="block text-[11px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-4 ml-2">Volume (Qtd)</label>
                      <input 
                        required
                        type="number" 
                        value={quantity}
                        onChange={(e) => setQuantity(e.target.value)}
                        className="w-full bg-black/40 border border-white/10 rounded-[1.5rem] py-6 px-8 text-white font-black text-xl focus:outline-none focus:border-emerald-500/50 transition-all tracking-tight"
                      />
                    </div>
                    <div className="group">
                      <label className="block text-[11px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-4 ml-2">Preço Unitário</label>
                      <input 
                        required
                        type="number" 
                        step="0.01"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        className="w-full bg-black/40 border border-white/10 rounded-[1.5rem] py-6 px-8 text-white font-black text-xl focus:outline-none focus:border-emerald-500/50 transition-all tracking-tight"
                      />
                    </div>
                  </div>

                  <div className="group">
                    <label className="block text-[11px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-4 ml-2">Data da Efetivação</label>
                    <input 
                      required
                      type="date" 
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                      className="w-full bg-black/40 border border-white/10 rounded-[1.5rem] py-6 px-8 text-white font-black text-xl focus:outline-none focus:border-emerald-500/50 transition-all tracking-tight"
                    />
                  </div>
                </div>

                <div className="pt-6">
                  <button 
                    type="submit"
                    className={`w-full py-8 rounded-[2.5rem] font-black text-xl uppercase tracking-[0.3em] transition-all shadow-2xl active:scale-95 ${
                      type === 'BUY' 
                      ? 'bg-emerald-500 text-black shadow-emerald-500/30 hover:bg-emerald-400' 
                      : 'bg-red-500 text-white shadow-red-500/30 hover:bg-red-400'
                    }`}
                  >
                    Confirmar Alterações
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {deletingTransaction && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDeletingTransaction(null)}
              className="absolute inset-0 bg-black/90 backdrop-blur-2xl"
            />
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-md bg-zinc-900/90 backdrop-blur-3xl border border-red-500/20 rounded-[3rem] p-10 shadow-2xl text-center"
            >
              <div className="flex flex-col items-center gap-6">
                <div className="p-6 bg-red-500/10 rounded-full border border-red-500/10">
                  <Trash2 size={48} className="text-red-500" />
                </div>
                <div>
                  <h2 className="text-2xl font-black text-white tracking-tight mb-2">Excluir Transação?</h2>
                  <p className="text-zinc-500 font-medium">
                    Você está prestes a excluir a transação de <span className="text-white font-bold">{deletingTransaction.symbol}</span>. Esta ação irá recalcular sua posição no ativo.
                  </p>
                </div>
                <div className="flex flex-col w-full gap-3">
                  <button 
                    onClick={handleDelete}
                    disabled={isDeleting}
                    className="w-full py-5 bg-red-500 text-white font-black rounded-2xl hover:bg-red-600 transition-all shadow-lg shadow-red-500/20 disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {isDeleting ? (
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <span>Sim, Excluir</span>
                    )}
                  </button>
                  <button 
                    onClick={() => setDeletingTransaction(null)}
                    disabled={isDeleting}
                    className="w-full py-5 bg-zinc-800 text-white font-bold rounded-2xl hover:bg-zinc-700 transition-all"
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
