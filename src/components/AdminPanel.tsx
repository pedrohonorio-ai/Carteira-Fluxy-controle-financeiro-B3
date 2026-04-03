import React, { useState, useEffect } from 'react';
import { 
  Users, 
  Crown, 
  Clock, 
  LogIn, 
  Shield,
  Search,
  ArrowUpRight,
  Activity,
  User as UserIcon,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Trash2,
  Settings,
  Cpu,
  Lock,
  Zap,
  AlertCircle
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { db, auth } from '../firebase';
import { collection, getDocs, query, orderBy } from 'firebase/firestore';
import { UserProfile, Asset, Dividend, Transaction } from '../types';
import { handleFirestoreError, OperationType, portfolioService } from '../services/portfolioService';
import { geminiService } from '../services/geminiService';

interface AdminPanelProps {
  assets: Asset[];
  dividends: Dividend[];
  transactions: Transaction[];
  userStats: { online: number; ativos: number; inativos: number };
}

export const AdminPanel: React.FC<AdminPanelProps> = ({ assets, dividends, transactions, userStats }) => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [isUpdatingPrices, setIsUpdatingPrices] = useState(false);
  const [isUpdatingIndicators, setIsUpdatingIndicators] = useState(false);
  const [isPredictingDividends, setIsPredictingDividends] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);

  const [modulos, setModulos] = useState({
    alertas: true,
    IA: true,
    carteira: true,
    dividendos: true
  });

  const toggleModulo = (modulo: keyof typeof modulos) => {
    setModulos(prev => ({ ...prev, [modulo]: !prev[modulo] }));
  };

  useEffect(() => {
    const fetchUsers = async () => {
      const path = 'users';
      try {
        const q = query(collection(db, path), orderBy('ultimoAcesso', 'desc'));
        const snap = await getDocs(q);
        const userData = snap.docs.map(doc => doc.data() as UserProfile);
        setUsers(userData);
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, path);
      } finally {
        setIsLoading(false);
      }
    };
    fetchUsers();
  }, []);

  const stats = {
    total: users.length,
    premium: users.filter(u => u.premium).length,
    totalUsage: users.reduce((acc, u) => acc + (u.tempoUso || 0), 0),
    totalLogins: users.reduce((acc, u) => acc + (u.totalLogins || 0), 0)
  };

  const filteredUsers = users.filter(u => 
    u.displayName.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleUpdatePrices = async () => {
    const user = auth.currentUser;
    if (!user || assets.length === 0) return;
    setIsUpdatingPrices(true);
    try {
      const prices = await geminiService.fetchCurrentPrices(assets);
      if (prices.length > 0) {
        await portfolioService.updateAssetPrices(user.uid, prices);
      }
    } catch (error) {
      console.error("Error updating prices:", error);
    } finally {
      setIsUpdatingPrices(false);
    }
  };

  const handleUpdateIndicators = async () => {
    const user = auth.currentUser;
    if (!user || assets.length === 0) return;
    setIsUpdatingIndicators(true);
    try {
      const indicators = await geminiService.fetchAssetIndicators(assets);
      if (indicators.length > 0) {
        await portfolioService.updateAssetIndicators(user.uid, indicators);
      }
      setIsQuotaExceeded(false);
    } catch (error: any) {
      console.error("Error updating indicators:", error);
      if (error.message === 'QUOTA_EXCEEDED') setIsQuotaExceeded(true);
    } finally {
      setIsUpdatingIndicators(false);
    }
  };

  const handlePredictDividends = async () => {
    const user = auth.currentUser;
    if (!user || assets.length === 0) return;
    setIsPredictingDividends(true);
    try {
      const predictions = await geminiService.predictDividends(assets);
      const formattedPredictions = predictions.map(p => {
        const asset = assets.find(a => a.symbol === p.symbol);
        return {
          ...p,
          amount: (p.amountPerShare || 0) * (asset?.quantity || 0),
          quantity: asset?.quantity || 0
        };
      });
      await portfolioService.syncDividends(user.uid, formattedPredictions as any);
      setIsQuotaExceeded(false);
      alert('Dividendos previstos e sincronizados com sucesso!');
    } catch (error: any) {
      console.error('Erro ao prever dividendos:', error);
      if (error.message === 'QUOTA_EXCEEDED') setIsQuotaExceeded(true);
    } finally {
      setIsPredictingDividends(false);
    }
  };

  const handleRecalculateAll = async () => {
    const user = auth.currentUser;
    if (!user || assets.length === 0) return;
    setIsRecalculating(true);
    try {
      await portfolioService.repairIntegrity(user.uid);
      for (const asset of assets) {
        await portfolioService.recalculateAsset(user.uid, asset.symbol);
      }
      alert('Carteira e integridade recalculadas com sucesso!');
    } catch (error) {
      console.error("Error recalculating:", error);
    } finally {
      setIsRecalculating(false);
    }
  };

  const handleClearPortfolio = async () => {
    if (!auth.currentUser) return;
    setIsClearing(true);
    try {
      await portfolioService.clearPortfolio(auth.currentUser.uid);
      setShowClearConfirm(false);
    } catch (error) {
      console.error("Error clearing portfolio:", error);
    } finally {
      setIsClearing(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-20">
        <div className="w-12 h-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-12 pb-20">
      <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-8">
        <div className="space-y-6">
          <div className="flex items-center gap-4">
            <div className="h-1 w-12 bg-purple-500 rounded-full" />
            <span className="text-[10px] font-black text-purple-500 uppercase tracking-[0.4em]">System Administration</span>
          </div>
          <h1 className="text-4xl md:text-6xl font-black text-white tracking-tighter leading-none">
            CONTROL<span className="text-purple-500">.</span>
          </h1>
          <p className="text-zinc-500 font-medium text-xl max-w-2xl leading-relaxed">
            Painel de controle centralizado para monitoramento de métricas, usuários e integridade do ecossistema Fluxy.
          </p>
        </div>

        <div className="relative group w-full lg:w-[450px]">
          <div className="absolute -inset-1 bg-gradient-to-r from-purple-500/20 to-blue-500/20 rounded-[2rem] blur opacity-0 group-focus-within:opacity-100 transition duration-500"></div>
          <div className="relative flex items-center bg-zinc-900/40 backdrop-blur-3xl border border-white/10 rounded-[2rem] px-8 py-6 shadow-2xl">
            <Search className="text-zinc-500 mr-5 group-focus-within:text-purple-500 transition-colors" size={28} />
            <input 
              type="text" 
              placeholder="PESQUISAR USUÁRIO..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="bg-transparent w-full text-white placeholder:text-zinc-700 focus:outline-none font-black text-sm uppercase tracking-[0.3em]"
            />
          </div>
        </div>
      </header>

      {/* System Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl">
          <div className="flex items-center gap-4 mb-8">
            <div className="p-3 bg-blue-500/10 rounded-xl border border-blue-500/10">
              <Settings size={20} className="text-blue-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Ações do Sistema</span>
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button 
              onClick={handleRecalculateAll}
              disabled={isRecalculating || assets.length === 0}
              className="flex items-center gap-4 px-6 py-5 bg-white/5 hover:bg-white/10 rounded-2xl transition-all group disabled:opacity-50"
            >
              <RefreshCw size={18} className={isRecalculating ? 'animate-spin' : 'group-hover:rotate-180 transition-transform duration-500'} />
              <span className="font-black text-[10px] uppercase tracking-widest">Recalcular Tudo</span>
            </button>
            <button 
              onClick={handleUpdatePrices}
              disabled={isUpdatingPrices || assets.length === 0}
              className="flex items-center gap-4 px-6 py-5 bg-white/5 hover:bg-white/10 rounded-2xl transition-all group disabled:opacity-50"
            >
              <Activity size={18} className={isUpdatingPrices ? 'animate-pulse' : ''} />
              <span className="font-black text-[10px] uppercase tracking-widest">Atualizar Preços</span>
            </button>
            <button 
              onClick={handleUpdateIndicators}
              disabled={isUpdatingIndicators || assets.length === 0}
              className="flex items-center gap-4 px-6 py-5 bg-white/5 hover:bg-white/10 rounded-2xl transition-all group disabled:opacity-50"
            >
              <Sparkles size={18} className={isUpdatingIndicators ? 'animate-spin' : ''} />
              <span className="font-black text-[10px] uppercase tracking-widest">Indicadores IA</span>
            </button>
            <button 
              onClick={handlePredictDividends}
              disabled={isPredictingDividends || assets.length === 0}
              className="flex items-center gap-4 px-6 py-5 bg-white/5 hover:bg-white/10 rounded-2xl transition-all group disabled:opacity-50"
            >
              <TrendingUp size={18} className={isPredictingDividends ? 'animate-bounce' : ''} />
              <span className="font-black text-[10px] uppercase tracking-widest">Prever Proventos</span>
            </button>
            <button 
              onClick={async () => {
                await handleUpdatePrices();
                await handleUpdateIndicators();
                await handlePredictDividends();
                await handleRecalculateAll();
              }}
              disabled={isUpdatingPrices || isUpdatingIndicators || isPredictingDividends || isRecalculating || assets.length === 0}
              className="flex items-center gap-4 px-6 py-5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 rounded-2xl transition-all group disabled:opacity-50 sm:col-span-2"
            >
              <Zap size={18} className="group-hover:scale-125 transition-transform" />
              <span className="font-black text-[10px] uppercase tracking-widest">Sincronização Global</span>
            </button>
          </div>

          <div className="mt-8 pt-8 border-t border-white/5">
            <button 
              onClick={() => setShowClearConfirm(true)}
              disabled={isClearing || assets.length === 0}
              className="w-full flex items-center justify-center gap-4 px-6 py-5 bg-red-500/5 hover:bg-red-500/10 text-red-500 rounded-2xl transition-all group disabled:opacity-50"
            >
              <Trash2 size={18} className="group-hover:shake" />
              <span className="font-black text-[10px] uppercase tracking-widest">Limpar Banco de Dados</span>
            </button>
          </div>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl">
          <div className="flex items-center gap-4 mb-8">
            <div className="p-3 bg-emerald-500/10 rounded-xl border border-emerald-500/10">
              <Cpu size={20} className="text-emerald-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Controle de Módulos</span>
          </div>

          <div className="space-y-4">
            {Object.entries(modulos).map(([key, active]) => (
              <div key={key} className="flex items-center justify-between p-5 bg-white/5 rounded-2xl border border-white/5">
                <div className="flex items-center gap-4">
                  <div className={`w-2 h-2 rounded-full ${active ? 'bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.5)]' : 'bg-zinc-600'}`} />
                  <span className="font-black text-[10px] uppercase tracking-[0.2em] text-zinc-300">{key}</span>
                </div>
                <button 
                  onClick={() => toggleModulo(key as keyof typeof modulos)}
                  className={`px-6 py-2 rounded-xl text-[8px] font-black uppercase tracking-widest transition-all ${
                    active ? 'bg-emerald-500/20 text-emerald-500' : 'bg-zinc-800 text-zinc-500'
                  }`}
                >
                  {active ? 'ATIVO' : 'DESATIVADO'}
                </button>
              </div>
            ))}
          </div>

          <div className="mt-8 pt-8 border-t border-white/5 flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1.5">
                <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
                <span className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">{userStats.online} Online</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-1.5 h-1.5 bg-blue-500 rounded-full" />
                <span className="text-[10px] font-black text-blue-500 uppercase tracking-widest">{userStats.ativos} Ativos</span>
              </div>
            </div>
            <div className="flex items-center gap-2 text-zinc-500">
              <Lock size={14} />
              <span className="text-[8px] font-black uppercase tracking-widest">Acesso Restrito</span>
            </div>
          </div>
        </div>
      </div>

      {/* Admin Stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-purple-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-purple-500/10 rounded-xl border border-purple-500/10">
              <Users size={20} className="text-purple-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Total Usuários</span>
          </div>
          <p className="text-2xl font-black text-white tracking-tighter">{stats.total}</p>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-amber-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-amber-500/10 rounded-xl border border-amber-500/10">
              <Crown size={20} className="text-amber-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Premium</span>
          </div>
          <p className="text-2xl font-black text-white tracking-tighter">{stats.premium}</p>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-emerald-500/10 rounded-xl border border-emerald-500/10">
              <Clock size={20} className="text-emerald-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Tempo de Uso</span>
          </div>
          <p className="text-2xl font-black text-white tracking-tighter">{Math.floor(stats.totalUsage / 60)}h {stats.totalUsage % 60}m</p>
        </div>

        <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group shadow-2xl">
          <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-blue-500/10 rounded-xl border border-blue-500/10">
              <LogIn size={20} className="text-blue-500" />
            </div>
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Total Logins</span>
          </div>
          <p className="text-2xl font-black text-white tracking-tighter">{stats.totalLogins}</p>
        </div>
      </div>

      <div className="relative group">
        <div className="absolute -inset-1 bg-gradient-to-b from-white/5 to-transparent rounded-[4rem] blur-3xl opacity-25"></div>
        <div className="relative bg-zinc-900/40 backdrop-blur-3xl border border-white/10 rounded-[4rem] overflow-hidden shadow-[0_0_100px_rgba(0,0,0,0.5)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/5 bg-white/5">
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Usuário</th>
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Status</th>
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Logins</th>
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Tempo Uso</th>
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em]">Último Acesso</th>
                  <th className="px-8 py-6 text-[10px] font-black text-zinc-500 uppercase tracking-[0.4em] text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredUsers.map((u, i) => (
                  <motion.tr 
                    key={u.uid}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.03 }}
                    className="hover:bg-white/5 transition-all group/row"
                  >
                    <td className="px-8 py-6">
                      <div className="flex items-center gap-4">
                        <div className="w-12 h-12 rounded-full overflow-hidden border-2 border-white/10 shadow-2xl group-hover/row:scale-110 transition-transform">
                          {u.photoURL ? (
                            <img src={u.photoURL} alt={u.displayName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                          ) : (
                            <div className="w-full h-full bg-zinc-800 flex items-center justify-center">
                              <UserIcon size={20} className="text-zinc-600" />
                            </div>
                          )}
                        </div>
                        <div className="flex flex-col">
                          <span className="font-black text-white text-lg tracking-tighter leading-none">{u.displayName}</span>
                          <span className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.3em] mt-1">{u.email}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-8 py-6">
                      <span className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-[8px] font-black uppercase tracking-[0.2em] shadow-2xl border ${
                        u.premium 
                        ? 'bg-amber-500/10 text-amber-500 border-amber-500/20' 
                        : 'bg-zinc-500/10 text-zinc-500 border-zinc-500/20'
                      }`}>
                        <div className={`w-1.5 h-1.5 rounded-full ${u.premium ? 'bg-amber-500 animate-pulse' : 'bg-zinc-500'}`} />
                        {u.premium ? 'Premium' : 'Free'}
                      </span>
                    </td>
                    <td className="px-8 py-6">
                      <div className="flex flex-col">
                        <span className="text-zinc-300 font-black text-lg tracking-tight">{u.totalLogins || 0}</span>
                        <span className="text-[8px] font-black text-zinc-600 uppercase tracking-widest mt-1">Sessões</span>
                      </div>
                    </td>
                    <td className="px-8 py-6">
                      <div className="flex flex-col">
                        <span className="text-zinc-300 font-black text-lg tracking-tight">{u.tempoUso || 0}m</span>
                        <span className="text-[8px] font-black text-zinc-600 uppercase tracking-widest mt-1">Duração</span>
                      </div>
                    </td>
                    <td className="px-8 py-6">
                      <div className="flex flex-col">
                        <span className="text-zinc-400 font-black text-sm tracking-widest">
                          {u.ultimoAcesso ? new Date(u.ultimoAcesso).toLocaleDateString('pt-BR') : 'N/A'}
                        </span>
                        <span className="text-[8px] font-black text-zinc-600 uppercase tracking-widest mt-1">Data</span>
                      </div>
                    </td>
                    <td className="px-8 py-6">
                      <div className="flex items-center justify-end gap-3 opacity-0 group-hover/row:opacity-100 transition-all translate-x-6 group-hover/row:translate-x-0">
                        <button className="p-3 rounded-xl bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10 transition-all border border-white/5 shadow-2xl">
                          <Shield size={16} />
                        </button>
                        <button className="p-3 rounded-xl bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10 transition-all border border-white/5 shadow-2xl">
                          <Activity size={16} />
                        </button>
                      </div>
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
