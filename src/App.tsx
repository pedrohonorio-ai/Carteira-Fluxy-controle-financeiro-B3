import React, { useState, useEffect } from 'react';
import { Layout } from './components/Layout';
import { Dashboard } from './components/Dashboard';
import { Portfolio } from './components/Portfolio';
import { Dividends } from './components/Dividends';
import { Transactions } from './components/Transactions';
import { BlockchainAudit } from './components/BlockchainAudit';
import { AdminPanel } from './components/AdminPanel';
import { Support } from './components/Support';
import { portfolioService } from './services/portfolioService';
import { auth } from './firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { Asset, Transaction, Dividend } from './types';
import { assetService } from './services/assetService';

export default function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dividends, setDividends] = useState<Dividend[]>([]);
  const [userStats, setUserStats] = useState({ online: 0, ativos: 0, inativos: 0 });
  const [isLoading, setIsLoading] = useState(true);

  const isAdmin = auth.currentUser?.email === 'dashfire@gmail.com';

  useEffect(() => {
    let unsubAssets: () => void = () => {};
    let unsubTransactions: () => void = () => {};
    let unsubDividends: () => void = () => {};
    let unsubStats: () => void = () => {};

    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      // Cleanup previous subscriptions if they exist
      unsubAssets();
      unsubTransactions();
      unsubDividends();
      unsubStats();

      if (user) {
        // Pre-load B3 assets for autocomplete when authenticated
        assetService.loadAssets();

        unsubAssets = portfolioService.subscribeToAssets(user.uid, setAssets);
        unsubTransactions = portfolioService.subscribeToTransactions(user.uid, setTransactions);
        unsubDividends = portfolioService.subscribeToDividends(user.uid, setDividends);
        unsubStats = portfolioService.subscribeToUserStats(setUserStats);
        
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

  return (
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
      {activeTab === 'dividends' && <Dividends assets={assets} dividends={dividends} />}
      {activeTab === 'blockchain' && <BlockchainAudit assets={assets} transactions={transactions} />}
      {activeTab === 'support' && <Support />}
      {activeTab === 'admin' && isAdmin && (
        <AdminPanel 
          assets={assets} 
          dividends={dividends} 
          transactions={transactions}
          userStats={userStats}
        />
      )}
    </Layout>
  );
}
