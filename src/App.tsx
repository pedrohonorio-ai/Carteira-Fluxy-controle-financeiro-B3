import React, { useState, useEffect } from 'react';
import { Layout } from './components/Layout';
import { Dashboard } from './components/Dashboard';
import { Portfolio } from './components/Portfolio';
import { Dividends } from './components/Dividends';
import { Goals } from './components/Goals';
import { TaxPanel } from './components/TaxPanel';
import { Transactions } from './components/Transactions';
import { ImportExport } from './components/ImportExport';
import { BlockchainAudit } from './components/BlockchainAudit';
import { AdminPanel } from './components/AdminPanel';
import { Support } from './components/Support';
import { Legal } from './components/Legal';
import { portfolioService } from './services/portfolioService';
import { auth, isFirebaseConfigured } from './firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { Asset, Transaction, Dividend } from './types';
import { assetService } from './services/assetService';
import { PwaUpdateBanner } from './components/PwaUpdateBanner';
import { ShieldAlert, Settings, ExternalLink, Lock, RefreshCw } from 'lucide-react';

export default function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dividends, setDividends] = useState<Dividend[]>([]);
  const [userStats, setUserStats] = useState({ online: 0, ativos: 0, inativos: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [manualKey, setManualKey] = useState('');
  // Admin = role 'admin' no perfil do usuário (Firestore). O e-mail do dono
  // não fica fixo no código — ver src/types.ts (UserProfile.role).
  const [isAdmin, setIsAdmin] = useState(false);

  const handleSaveKey = () => {
    if (manualKey.trim()) {
      localStorage.setItem('FIREBASE_API_KEY_MANUAL', manualKey.trim());
      window.location.reload();
    }
  };

  const handleClearKey = () => {
    localStorage.removeItem('FIREBASE_API_KEY_MANUAL');
    window.location.reload();
  };

  useEffect(() => {
    if (!isFirebaseConfigured) {
      setIsLoading(false);
      return;
    }

    let unsubAssets: () => void = () => {};
    let unsubTransactions: () => void = () => {};
    let unsubDividends: () => void = () => {};
    let unsubStats: () => void = () => {};

    const unsubscribeAuth = onAuthStateChanged(auth, async (user) => {
      // Cleanup previous subscriptions if they exist
      unsubAssets();
      unsubTransactions();
      unsubDividends();
      unsubStats();

      if (user) {
        // Pre-load B3 assets for autocomplete when authenticated
        assetService.loadAssets();

        // Papel do usuário (admin vê o painel e as estatísticas globais)
        const profile = await portfolioService.getUserProfile(user.uid).catch(() => null);
        const admin = profile?.role === 'admin';
        setIsAdmin(admin);

        unsubAssets = portfolioService.subscribeToAssets(user.uid, setAssets);
        unsubTransactions = portfolioService.subscribeToTransactions(user.uid, setTransactions);
        unsubDividends = portfolioService.subscribeToDividends(user.uid, setDividends);
        // Estatísticas globais listam TODOS os usuários: só admin pode
        // assinar (regras do Firestore negam a listagem para os demais).
        if (admin) {
          unsubStats = portfolioService.subscribeToUserStats(setUserStats);
        }
        
        // Update online status
        portfolioService.updateUserStatus(user.uid, true);
        
        // Update offline status on window close
        const handleOffline = () => {
          portfolioService.updateUserStatus(user.uid, false);
        };
        window.addEventListener('beforeunload', handleOffline);
        
        setIsLoading(false);
      } else {
        setAssets([]);
        setTransactions([]);
        setDividends([]);
        setIsAdmin(false);
        setIsLoading(false);
      }
    });

    return () => {
      unsubscribeAuth();
      unsubAssets();
      unsubTransactions();
      unsubDividends();
      unsubStats();
    };
  }, []);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center">
        <div className="w-12 h-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-6">
        <div className="max-w-xl w-full bg-zinc-900/50 border border-white/10 rounded-[2.5rem] p-10 text-center space-y-8 backdrop-blur-2xl relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-red-500/5 blur-[100px] rounded-full -mr-32 -mt-32" />
          
          <div className="relative z-10 flex flex-col items-center space-y-6">
            <div className="w-20 h-20 bg-red-500/10 rounded-3xl flex items-center justify-center border border-red-500/20">
              <ShieldAlert className="text-red-500" size={40} />
            </div>
            
            <div className="space-y-2">
              <h1 className="text-3xl font-black text-white tracking-tight">Configuração Necessária</h1>
              <p className="text-zinc-500 text-sm font-medium">Sua chave API está protegida e não foi encontrada no ambiente.</p>
            </div>

            <div className="w-full p-6 bg-white/5 rounded-3xl border border-white/10 text-left space-y-4">
              <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-widest text-zinc-500 border-b border-white/5 pb-2 mb-2">
                <span>Status do Sistema</span>
                <span className={isFirebaseConfigured ? "text-emerald-500" : "text-red-500"}>
                  {isFirebaseConfigured ? "Configurado" : "Aguardando Chave"}
                </span>
              </div>
              
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Inserir Chave Manualmente</label>
                  <div className="flex gap-2">
                    <input 
                      type="password"
                      value={manualKey}
                      onChange={(e) => setManualKey(e.target.value)}
                      placeholder="Cole sua Firebase API Key aqui..."
                      className="flex-1 bg-black/50 border border-white/10 rounded-xl px-4 py-3 text-xs text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50 transition-all"
                    />
                    <button 
                      onClick={handleSaveKey}
                      disabled={!manualKey.trim()}
                      className="bg-emerald-500 text-black font-black px-6 rounded-xl hover:bg-emerald-400 transition-all text-[10px] uppercase tracking-widest disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Salvar
                    </button>
                  </div>
                </div>

                <div className="flex items-start gap-4 pt-2 border-t border-white/5">
                  <div className="w-8 h-8 bg-zinc-800 rounded-xl flex items-center justify-center shrink-0 text-xs font-black text-white">!</div>
                  <p className="text-[10px] text-zinc-400 leading-relaxed">
                    Se você já configurou via <span className="text-white font-bold">Environment Variables</span> e ainda vê esta tela, tente recarregar ou verifique se o nome da variável está correto: <code className="text-emerald-400">VITE_FIREBASE_API_KEY</code>.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col w-full gap-3">
              <button 
                onClick={() => window.location.reload()}
                className="w-full bg-white text-black font-black py-4 rounded-2xl hover:bg-zinc-200 transition-all flex items-center justify-center gap-2 text-xs uppercase tracking-widest shadow-xl shadow-white/5 active:scale-95"
              >
                <RefreshCw size={14} />
                Verificar Configuração
              </button>
              {localStorage.getItem('FIREBASE_API_KEY_MANUAL') && (
                <button 
                  onClick={handleClearKey}
                  className="text-[10px] font-black text-red-500 uppercase tracking-widest hover:text-red-400 transition-all"
                >
                  Limpar Chave Manual
                </button>
              )}
              <div className="flex items-center gap-2 justify-center text-[10px] font-black text-emerald-500 uppercase tracking-widest bg-emerald-500/10 py-3 rounded-2xl border border-emerald-500/20">
                <Lock size={12} />
                Segurança Blockchain Ativa
              </div>
              <p className="text-[10px] text-zinc-600 italic">
                Isso garante que sua chave nunca seja exposta no GitHub ou em outros repositórios públicos.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <PwaUpdateBanner />
      <Layout activeTab={activeTab} setActiveTab={setActiveTab}>
      {activeTab === 'dashboard' && (
        <Dashboard 
          assets={assets} 
          dividends={dividends} 
          transactions={transactions} 
          userStats={userStats}
          isAdmin={isAdmin}
        />
      )}
      {activeTab === 'portfolio' && <Portfolio assets={assets} dividends={dividends} transactions={transactions} />}
      {activeTab === 'transactions' && <Transactions transactions={transactions} />}
      {activeTab === 'importar' && (
        <ImportExport assets={assets} transactions={transactions} dividends={dividends} />
      )}
      {activeTab === 'dividends' && <Dividends assets={assets} dividends={dividends} transactions={transactions} />}
      {activeTab === 'metas' && <Goals assets={assets} />}
      {activeTab === 'impostos' && (
        <TaxPanel assets={assets} transactions={transactions} dividends={dividends} />
      )}
      {activeTab === 'blockchain' && <BlockchainAudit assets={assets} transactions={transactions} />}
      {activeTab === 'support' && <Support />}
      {activeTab === 'legal' && <Legal />}
      {activeTab === 'admin' && isAdmin && (
        <AdminPanel 
          assets={assets} 
          dividends={dividends} 
          transactions={transactions}
          userStats={userStats}
        />
      )}
      </Layout>
    </>
  );
}
