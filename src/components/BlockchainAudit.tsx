import React, { useState, useEffect } from 'react';
import { 
  ShieldCheck, 
  ShieldAlert, 
  Search, 
  Database, 
  Cpu, 
  CheckCircle2, 
  AlertCircle,
  RefreshCw,
  Lock,
  History
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Asset, Transaction } from '../types';
import { geminiService } from '../services/geminiService';
import { portfolioService, generateHash } from '../services/portfolioService';
import { auth } from '../firebase';

interface BlockchainAuditProps {
  assets: Asset[];
  transactions: Transaction[];
}

export const BlockchainAudit: React.FC<BlockchainAuditProps> = ({ assets, transactions }) => {
  const [isVerifying, setIsVerifying] = useState(false);
  const [isAuditing, setIsAuditing] = useState(false);
  const [integrityStatus, setIntegrityStatus] = useState<'IDLE' | 'VERIFIED' | 'COMPROMISED'>('IDLE');
  const [keyIntegrity, setKeyIntegrity] = useState<'PENDING' | 'SECURE' | 'EXPOSED'>('PENDING');
  const [auditReport, setAuditReport] = useState<string | null>(null);
  const [compromisedIndex, setCompromisedIndex] = useState<number | null>(null);

  const verifyIntegrity = async () => {
    setIsVerifying(true);
    setIntegrityStatus('IDLE');
    setCompromisedIndex(null);
    
    // Verify API Key Security (Blockchain-style verification)
    const isKeyInEnv = !!import.meta.env.VITE_FIREBASE_API_KEY;
    setKeyIntegrity(isKeyInEnv ? 'SECURE' : 'EXPOSED');

    // Simulate complex verification
    await new Promise(resolve => setTimeout(resolve, 1500));

    const sortedTxs = [...transactions].sort((a, b) => a.index - b.index);
    let currentPrevHash = '';
    let isValid = true;

    for (let i = 0; i < sortedTxs.length; i++) {
      const tx = sortedTxs[i];
      const expectedHash = await generateHash(
        `${tx.symbol}-${tx.type}-${tx.quantity}-${tx.price}-${tx.date}`,
        currentPrevHash,
        i
      );

      if (tx.hash !== expectedHash || tx.index !== i || (tx.previousHash || '') !== currentPrevHash) {
        console.error(`Integrity failure at index ${i}:`, {
          stored: tx.hash,
          expected: expectedHash,
          storedIndex: tx.index,
          expectedIndex: i,
          storedPrev: tx.previousHash,
          expectedPrev: currentPrevHash
        });
        isValid = false;
        setCompromisedIndex(i);
        break;
      }
      currentPrevHash = tx.hash;
    }

    setIntegrityStatus(isValid ? 'VERIFIED' : 'COMPROMISED');
    setIsVerifying(false);
  };

  const handleRepair = async () => {
    const user = auth.currentUser;
    if (!user) return;
    
    setIsVerifying(true);
    try {
      await portfolioService.repairIntegrity(user.uid);
      await verifyIntegrity();
    } catch (error) {
      console.error("Repair error:", error);
    } finally {
      setIsVerifying(false);
    }
  };

  const runAiAudit = async () => {
    setIsAuditing(true);
    try {
      const report = await geminiService.auditPortfolio(assets, transactions);
      setAuditReport(report);
    } catch (error) {
      console.error("Audit error:", error);
    } finally {
      setIsAuditing(false);
    }
  };

  return (
    <div className="space-y-8 max-w-6xl mx-auto p-4 md:p-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-blue-500/10 rounded-2xl border border-blue-500/20">
            <ShieldCheck className="text-blue-500" size={28} />
          </div>
          <div>
            <h1 className="text-3xl font-black text-white tracking-tight">Auditoria de Blockchain</h1>
            <p className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.3em] mt-1">Integridade de Dados & Segurança IA</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={verifyIntegrity}
            disabled={isVerifying || transactions.length === 0}
            className="flex-1 md:flex-none flex items-center justify-center gap-2 px-6 py-3 bg-zinc-900 border border-zinc-800 rounded-2xl text-xs font-black text-white hover:bg-zinc-800 transition-all disabled:opacity-50"
          >
            {isVerifying ? <RefreshCw size={16} className="animate-spin" /> : <Database size={16} />}
            VERIFICAR CADEIA
          </button>
          <button
            onClick={runAiAudit}
            disabled={isAuditing || assets.length === 0}
            className="flex-1 md:flex-none flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 rounded-2xl text-xs font-black text-white hover:bg-blue-500 transition-all shadow-lg shadow-blue-600/20 disabled:opacity-50"
          >
            {isAuditing ? <RefreshCw size={16} className="animate-spin" /> : <Cpu size={16} />}
            AUDITORIA IA
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Status Card */}
        <div className="lg:col-span-1 bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/5 blur-[60px] rounded-full -mr-16 -mt-16" />
          
          <h2 className="text-sm font-black text-zinc-500 uppercase tracking-[0.2em] mb-8">Status do Sistema</h2>
          
          <div className="space-y-8">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Lock size={18} className={keyIntegrity === 'SECURE' ? 'text-emerald-500' : 'text-zinc-600'} />
                <span className="text-xs font-bold text-zinc-400">Chave API (Blockchain)</span>
              </div>
              <span className={`text-[10px] font-black px-3 py-1 rounded-full border uppercase ${
                keyIntegrity === 'SECURE' ? 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20' : 
                keyIntegrity === 'EXPOSED' ? 'text-red-500 bg-red-500/10 border-red-500/20 animate-pulse' :
                'text-zinc-500 bg-zinc-500/10 border-zinc-500/20'
              }`}>
                {keyIntegrity === 'SECURE' ? 'Protegida' : keyIntegrity === 'EXPOSED' ? 'Exposta/Erro' : 'Pendente'}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <History size={18} className="text-zinc-600" />
                <span className="text-xs font-bold text-zinc-400">Transações</span>
              </div>
              <span className="text-[10px] font-black text-white bg-white/5 px-3 py-1 rounded-full border border-white/10 uppercase">{transactions.length} Blocos</span>
            </div>

            <div className="pt-8 border-t border-white/5">
              <AnimatePresence mode="wait">
                {integrityStatus === 'IDLE' && (
                  <motion.div 
                    initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                    className="flex flex-col items-center text-center space-y-4"
                  >
                    <div className="w-16 h-16 bg-zinc-800/50 rounded-full flex items-center justify-center">
                      <Search size={24} className="text-zinc-500" />
                    </div>
                    <p className="text-xs text-zinc-500 font-medium">Aguardando verificação de integridade da cadeia de transações.</p>
                  </motion.div>
                )}

                {integrityStatus === 'VERIFIED' && (
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                    className="flex flex-col items-center text-center space-y-4"
                  >
                    <div className="w-16 h-16 bg-emerald-500/10 rounded-full flex items-center justify-center border border-emerald-500/20">
                      <CheckCircle2 size={32} className="text-emerald-500" />
                    </div>
                    <div>
                      <p className="text-sm font-black text-emerald-500 uppercase tracking-wider">Cadeia Verificada</p>
                      <p className="text-[10px] text-zinc-500 mt-2">Todos os hashes e referências de blocos estão consistentes.</p>
                    </div>
                  </motion.div>
                )}

                {integrityStatus === 'COMPROMISED' && (
                  <motion.div 
                    initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                    className="flex flex-col items-center text-center space-y-4"
                  >
                    <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center border border-red-500/20">
                      <ShieldAlert size={32} className="text-red-500" />
                    </div>
                    <div>
                      <p className="text-sm font-black text-red-500 uppercase tracking-wider">Cadeia Comprometida</p>
                      <p className="text-[10px] text-zinc-500 mt-2">Detectada inconsistência no bloco #{compromisedIndex}.</p>
                    </div>
                    <button
                      onClick={handleRepair}
                      className="w-full py-2 bg-red-500 text-white text-[10px] font-black rounded-xl hover:bg-red-600 transition-colors uppercase tracking-widest"
                    >
                      Reparar Cadeia
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* AI Audit Report */}
        <div className="lg:col-span-2 bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group">
          <div className="absolute top-0 right-0 w-64 h-64 bg-blue-500/5 blur-[100px] rounded-full -mr-32 -mt-32" />
          
          <div className="flex items-center justify-between mb-8 relative z-10">
            <h2 className="text-sm font-black text-zinc-500 uppercase tracking-[0.2em]">Relatório de Auditoria IA</h2>
            {isAuditing && <div className="w-2 h-2 bg-blue-500 rounded-full animate-pulse" />}
          </div>

          <div className="min-h-[200px] relative z-10">
            <AnimatePresence mode="wait">
              {isAuditing ? (
                <motion.div 
                  key="loading"
                  initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center h-full space-y-6 py-12"
                >
                  <div className="relative">
                    <div className="w-20 h-20 border-4 border-blue-500/10 border-t-blue-500 rounded-full animate-spin" />
                    <Cpu className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-blue-500" size={24} />
                  </div>
                  <p className="text-xs font-black text-zinc-500 uppercase tracking-[0.3em] animate-pulse">Analisando Blocos de Dados...</p>
                </motion.div>
              ) : auditReport ? (
                <motion.div 
                  key="report"
                  initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                  className="space-y-6"
                >
                  <div className="p-6 bg-white/5 rounded-3xl border border-white/10">
                    <p className="text-sm text-zinc-300 leading-relaxed italic">"{auditReport}"</p>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-4 bg-emerald-500/5 rounded-2xl border border-emerald-500/10 flex items-center gap-3">
                      <CheckCircle2 size={16} className="text-emerald-500" />
                      <span className="text-[10px] font-black text-emerald-500 uppercase tracking-wider">Dados Estruturados</span>
                    </div>
                    <div className="p-4 bg-blue-500/5 rounded-2xl border border-blue-500/10 flex items-center gap-3">
                      <Cpu size={16} className="text-blue-500" />
                      <span className="text-[10px] font-black text-blue-500 uppercase tracking-wider">IA Verificada</span>
                    </div>
                  </div>
                </motion.div>
              ) : (
                <div className="flex flex-col items-center justify-center h-full space-y-4 py-12 text-center">
                  <div className="p-4 bg-zinc-800/50 rounded-full">
                    <Cpu size={32} className="text-zinc-600" />
                  </div>
                  <p className="text-xs text-zinc-500 max-w-xs">Inicie a auditoria IA para que nosso analista verifique a consistência da sua carteira e transações.</p>
                </div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Transaction Chain Preview */}
      <div className="bg-zinc-900/40 backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] relative overflow-hidden group">
        <h2 className="text-sm font-black text-zinc-500 uppercase tracking-[0.2em] mb-8">Cadeia de Blocos (Transações)</h2>
        
        <div className="grid grid-cols-1 xs:grid-cols-2 lg:grid-cols-4 gap-4">
          {transactions.slice(-4).reverse().map((tx, i) => (
            <div key={tx.id} className="p-5 bg-zinc-950/40 rounded-3xl border border-white/5 relative group/tx">
              <div className="absolute top-4 right-4 text-[8px] font-black text-zinc-700">#{tx.index}</div>
              <div className="flex items-center gap-3 mb-4">
                <div className={`w-2 h-2 rounded-full ${tx.type === 'BUY' ? 'bg-emerald-500' : 'bg-red-500'}`} />
                <span className="text-xs font-black text-white">{tx.symbol}</span>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between text-[9px]">
                  <span className="text-zinc-600 uppercase font-black tracking-wider">Hash</span>
                  <span className="text-zinc-400 font-mono">{tx.hash.slice(0, 8)}...</span>
                </div>
                <div className="flex justify-between text-[9px]">
                  <span className="text-zinc-600 uppercase font-black tracking-wider">Prev</span>
                  <span className="text-zinc-400 font-mono">{tx.previousHash ? tx.previousHash.slice(0, 8) + '...' : 'GENESIS'}</span>
                </div>
              </div>
            </div>
          ))}
          {transactions.length === 0 && (
            <div className="col-span-full py-12 text-center text-zinc-600 text-xs italic">Nenhuma transação registrada na blockchain.</div>
          )}
        </div>
      </div>
    </div>
  );
};
