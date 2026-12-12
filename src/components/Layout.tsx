import React, { useState, useEffect, useRef } from 'react';
import { 
  LayoutDashboard, 
  Briefcase, 
  ArrowLeftRight, 
  CircleDollarSign, 
  LogOut, 
  Menu, 
  X,
  TrendingUp,
  TrendingDown,
  Plus,
  Search,
  Calendar,
  Sparkles,
  FileText,
  Shield,
  ShieldCheck,
  Heart,
  MessageSquare,
  ArrowUpDown,
  Target,
  Gauge
} from 'lucide-react';
import { auth, googleProvider, db } from '../firebase';
import { signInWithPopup, signOut, onAuthStateChanged, User } from 'firebase/auth';
import { doc, addDoc, collection, serverTimestamp, updateDoc, increment } from 'firebase/firestore';
import { motion, AnimatePresence } from 'motion/react';
import { portfolioService } from '../services/portfolioService';
import { UserProfile } from '../types';
import { LEGAL_VERSION, needsTermsAcceptance } from '../lib/legal';
import { TermsAcceptance } from './Legal';

interface LayoutProps {
  children: React.ReactNode;
  activeTab: string;
  setActiveTab: (tab: string) => void;
}

export const Layout: React.FC<LayoutProps> = ({ children, activeTab, setActiveTab }) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  // Admin = role 'admin' no perfil do usuário (Firestore), não o e-mail fixo.
  const [isAdmin, setIsAdmin] = useState(false);
  // Rodada 6: perfil p/ o aceite dos termos (versão/data) e consentimento
  // de medição. profileChecked evita mostrar o app antes de saber se o
  // aceite da versão atual já existe.
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileChecked, setProfileChecked] = useState(false);
  const [termsBusy, setTermsBusy] = useState(false);
  const sessionStart = useRef<number | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        // Falha ao ler o perfil: não trava na tela de carregamento nem
        // sobrescreve o doc — cai no aceite (fail-closed) e o usuário
        // pode sair/tentar de novo.
        const profile = await portfolioService.getUserProfile(u.uid).catch(() => undefined);
        if (profile === undefined) {
          setProfileChecked(true);
          return;
        }
        setIsAdmin(profile?.role === 'admin');
        if (!profile) {
          const newProfile: UserProfile = {
            uid: u.uid,
            displayName: u.displayName || 'Investidor',
            email: u.email || '',
            photoURL: u.photoURL || '',
            createdAt: new Date().toISOString(),
            totalLogins: 1,
            ultimoAcesso: Date.now(),
            tempoUso: 0,
            premium: false
          };
          await portfolioService.saveUserProfile(newProfile);
          setProfile(newProfile);
        } else {
          const updated = {
            ...profile,
            totalLogins: (profile.totalLogins || 0) + 1,
            ultimoAcesso: Date.now()
          };
          await portfolioService.saveUserProfile(updated);
          setProfile(updated);
        }
        setProfileChecked(true);
        sessionStart.current = Date.now();

        // Evento de login só com consentimento de medição (rodada 6).
        if (profile?.medicaoConsentimento === true) {
          await portfolioService.registrarEvento(u.uid, 'login');
        }
      } else {
        if (user && sessionStart.current) {
          const duration = Math.floor((Date.now() - sessionStart.current) / 60000);
          if (duration > 0) {
            try {
              await updateDoc(doc(db, 'users', user.uid), {
                tempoUso: increment(duration)
              });
            } catch (e) {
              console.error("Error updating usage time:", e);
            }
          }
        }
        sessionStart.current = null;
        setProfile(null);
        setProfileChecked(false);
      }
    });
    return () => unsubscribe();
  }, []);

  // Handle session end on visibility change or beforeunload
  useEffect(() => {
    const handleUnload = () => {
      if (user && sessionStart.current) {
        const duration = Math.floor((Date.now() - sessionStart.current) / 60000);
        if (duration > 0) {
          const userRef = doc(db, 'users', user.uid);
          updateDoc(userRef, { tempoUso: increment(duration) });
        }
      }
    };

    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, [user]);

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      console.error("Login error:", error);
    }
  };

  const handleLogout = () => signOut(auth);

  // Aceite dos termos (rodada 6): grava versão + data e o consentimento
  // opcional de medição no perfil. Nova versão dos termos = novo aceite.
  const handleAcceptTerms = async (medicaoConsentimento: boolean) => {
    if (!user || termsBusy) return;
    setTermsBusy(true);
    try {
      const aceite = {
        termosAceitosVersao: LEGAL_VERSION,
        termosAceitosEm: new Date().toISOString(),
        medicaoConsentimento,
      };
      await portfolioService.updateProfileSettings(user.uid, aceite);
      setProfile((p) => (p ? { ...p, ...aceite } : p));
    } catch (error) {
      console.error('Erro ao registrar aceite dos termos:', error);
    } finally {
      setTermsBusy(false);
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center p-6 relative overflow-hidden">
        {/* Background Elements */}
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-[-20%] left-[-20%] w-[60%] h-[60%] bg-emerald-500/10 blur-[160px] rounded-full animate-pulse" />
          <div className="absolute bottom-[-20%] right-[-20%] w-[60%] h-[60%] bg-blue-500/10 blur-[160px] rounded-full animate-pulse delay-1000" />
          <div className="absolute top-[30%] right-[10%] w-[30%] h-[30%] bg-purple-500/5 blur-[120px] rounded-full animate-pulse delay-500" />
        </div>

        <motion.div 
          initial={{ opacity: 0, scale: 0.95, y: 40 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.8, ease: "easeOut" }}
          className="max-w-lg md:max-w-xl w-full bg-zinc-900/40 backdrop-blur-3xl border border-white/10 p-8 md:p-16 rounded-[3rem] md:rounded-[4rem] text-center relative z-10 shadow-[0_0_100px_rgba(0,0,0,0.5)] overflow-hidden group"
        >
          <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-emerald-500 via-blue-500 to-purple-500 opacity-50" />
          
          <div className="w-24 h-24 bg-emerald-500/10 rounded-[2.5rem] border border-white/10 flex items-center justify-center mx-auto mb-10 shadow-2xl group-hover:scale-110 transition-transform duration-700">
            <TrendingUp className="text-emerald-500 w-12 h-12" />
          </div>
          
          <div className="space-y-6 mb-12">
            <div className="flex items-center justify-center gap-4 mb-2">
              <div className="h-px w-8 bg-emerald-500/50" />
              <span className="text-[10px] font-black text-emerald-500 uppercase tracking-[0.5em]">Financial Intelligence</span>
              <div className="h-px w-8 bg-emerald-500/50" />
            </div>
            <h1 className="text-4xl md:text-6xl font-black text-white tracking-tighter leading-none">
              FLUXY<span className="text-emerald-500">.</span>
            </h1>
            <p className="text-zinc-400 text-lg font-medium leading-relaxed max-w-md mx-auto">
              Seu hub financeiro inteligente: investimentos e controle pessoal com o poder da IA.
            </p>
          </div>

          <button 
            onClick={handleLogin}
            className="group relative w-full bg-white text-black font-black text-sm uppercase tracking-[0.2em] py-7 rounded-[2rem] hover:bg-zinc-100 transition-all flex items-center justify-center gap-5 shadow-2xl active:scale-[0.98] overflow-hidden"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-black/5 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-1000" />
            <img src="https://www.google.com/favicon.ico" className="w-6 h-6 group-hover:rotate-12 transition-transform" alt="Google" />
            <span>Acessar Terminal</span>
          </button>

          <div className="mt-12 flex items-center justify-center gap-8 opacity-40">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Secure</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse delay-300" />
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">Encrypted</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-1.5 bg-purple-500 rounded-full animate-pulse delay-700" />
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-[0.2em]">AI Powered</span>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  // Logado, mas perfil ainda carregando: não mostra o app antes de saber
  // se o aceite da versão atual dos termos já existe.
  if (!profileChecked) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center">
        <div className="w-12 h-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin" />
      </div>
    );
  }

  // Primeiro login ou nova versão dos termos: aceite antes de usar o app.
  if (needsTermsAcceptance(profile)) {
    return (
      <TermsAcceptance busy={termsBusy} onAccept={handleAcceptTerms} onLogout={handleLogout} />
    );
  }

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'portfolio', label: 'Carteira', icon: Briefcase },
    { id: 'transactions', label: 'Histórico', icon: ArrowLeftRight },
    { id: 'importar', label: 'Importar/Exportar', icon: ArrowUpDown },
    { id: 'dividends', label: 'Dividendos', icon: CircleDollarSign },
    { id: 'metas', label: 'Metas e aporte', icon: Target },
    { id: 'impostos', label: 'IR estimado', icon: Gauge },
    { id: 'blockchain', label: 'Blockchain', icon: ShieldCheck },
    { id: 'support', label: 'Apoiar', icon: Heart },
    { id: 'legal', label: 'Termos e privacidade', icon: FileText },
  ];

  if (isAdmin) {
    navItems.push({ id: 'admin', label: 'Admin', icon: Shield });
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col md:flex-row relative overflow-hidden">
      {/* Background Glow */}
      <div className="fixed top-0 left-0 w-full h-full pointer-events-none z-0">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-emerald-500/5 blur-[120px] rounded-full" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/5 blur-[120px] rounded-full" />
      </div>

      {/* Sidebar Desktop */}
      <aside className="hidden md:flex flex-col w-64 md:w-72 bg-zinc-900/20 backdrop-blur-3xl border-r border-white/5 p-6 md:p-8 relative z-10 shadow-2xl">
        <div className="flex items-center gap-5 mb-12 px-2 group cursor-pointer" onClick={() => setActiveTab('dashboard')}>
          <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10 shadow-2xl group-hover:scale-110 transition-transform duration-500">
            <TrendingUp className="text-emerald-500 w-7 h-7" />
          </div>
          <div className="flex flex-col">
            <span className="text-2xl font-black tracking-tighter text-white leading-none">FLUXY<span className="text-emerald-500">.</span></span>
            <span className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.4em] mt-1">Intelligence</span>
          </div>
        </div>
        
        <nav className="flex-1 space-y-3">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`w-full flex items-center gap-4 px-5 py-4 rounded-2xl transition-all relative group overflow-hidden ${
                activeTab === item.id 
                ? 'bg-emerald-500/10 text-emerald-500 border border-white/10 shadow-2xl' 
                : 'text-zinc-500 hover:text-zinc-200 hover:bg-white/5'
              }`}
            >
              {activeTab === item.id && (
                <motion.div 
                  layoutId="activeTabGlow"
                  className="absolute inset-0 bg-emerald-500/5 blur-xl"
                />
              )}
              <item.icon size={20} className={activeTab === item.id ? 'text-emerald-500' : 'text-zinc-500 group-hover:text-zinc-300 transition-colors'} />
              <span className="font-black text-[10px] uppercase tracking-[0.3em] relative z-10">{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="pt-8 border-t border-white/5">
          <button 
            onClick={() => setActiveTab('support')}
            className="w-full flex items-center gap-4 px-5 py-3 mb-2 text-zinc-500 hover:text-emerald-500 hover:bg-emerald-500/5 rounded-2xl transition-all group"
          >
            <Heart size={18} className="group-hover:scale-110 transition-transform" />
            <span className="font-black text-[9px] uppercase tracking-[0.2em]">Apoiar Projeto</span>
          </button>

          <button 
            onClick={() => window.location.href = 'mailto:dashfire@gmail.com'}
            className="w-full flex items-center gap-4 px-5 py-3 mb-2 text-zinc-500 hover:text-blue-500 hover:bg-blue-500/5 rounded-2xl transition-all group"
          >
            <MessageSquare size={18} className="group-hover:scale-110 transition-transform" />
            <span className="font-black text-[9px] uppercase tracking-[0.2em]">Fale Conosco</span>
          </button>
          
          <div className="flex items-center gap-4 px-2 mb-6 p-4 bg-white/5 rounded-2xl border border-white/5 shadow-2xl group hover:border-white/10 transition-all">
            <img src={user.photoURL || ''} className="w-10 h-10 rounded-xl border border-white/10 shadow-2xl group-hover:scale-105 transition-transform" alt="Avatar" />
            <div className="flex-1 min-w-0">
              <p className="text-[10px] font-black text-white truncate uppercase tracking-wider">{user.displayName?.split(' ')[0]}</p>
              <p className="text-[9px] text-zinc-500 truncate font-medium opacity-60">{user.email}</p>
            </div>
          </div>
          <button 
            onClick={handleLogout}
            className="w-full flex items-center gap-4 px-5 py-4 text-zinc-500 hover:text-red-400 hover:bg-red-400/5 rounded-2xl transition-all group"
          >
            <LogOut size={20} className="group-hover:rotate-12 transition-transform" />
            <span className="font-black text-[10px] uppercase tracking-[0.3em]">Encerrar Sessão</span>
          </button>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="md:hidden flex items-center justify-between p-8 bg-zinc-950/50 backdrop-blur-2xl border-b border-white/5 relative z-20">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-emerald-500/10 rounded-xl border border-white/10">
            <TrendingUp className="text-emerald-500 w-6 h-6" />
          </div>
          <span className="font-black text-2xl tracking-tighter text-white">FLUXY<span className="text-emerald-500">.</span></span>
        </div>
        <button onClick={() => setIsMenuOpen(!isMenuOpen)} className="p-3 bg-white/5 rounded-2xl text-zinc-400 border border-white/5 shadow-2xl">
          {isMenuOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </header>

      {/* Mobile Nav */}
      <AnimatePresence>
        {isMenuOpen && (
          <motion.div 
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-3xl p-10 md:hidden flex flex-col"
          >
            <div className="flex justify-between items-center mb-16">
              <div className="flex items-center gap-4">
                <div className="p-2 bg-emerald-500/10 rounded-xl border border-white/10">
                  <TrendingUp className="text-emerald-500 w-8 h-8" />
                </div>
                <span className="text-3xl font-black tracking-tighter text-white">FLUXY<span className="text-emerald-500">.</span></span>
              </div>
              <button onClick={() => setIsMenuOpen(false)} className="p-3 bg-white/5 rounded-2xl border border-white/5">
                <X size={28} />
              </button>
            </div>
            <nav className="space-y-6 flex-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveTab(item.id);
                    setIsMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-6 px-8 py-6 rounded-[2.5rem] text-xl font-black uppercase tracking-[0.2em] transition-all ${
                    activeTab === item.id 
                    ? 'bg-emerald-500/10 text-emerald-500 border border-white/10' 
                    : 'text-zinc-500 border border-transparent'
                  }`}
                >
                  <item.icon size={28} />
                  <span>{item.label}</span>
                </button>
              ))}
              
              <button
                onClick={() => window.location.href = 'mailto:dashfire@gmail.com'}
                className="w-full flex items-center gap-6 px-8 py-6 rounded-[2.5rem] text-xl font-black uppercase tracking-[0.2em] text-blue-500 bg-blue-500/5 border border-white/5"
              >
                <MessageSquare size={28} />
                <span>Fale Conosco</span>
              </button>
            </nav>
            <div className="pt-10 border-t border-white/5">
              <button 
                onClick={handleLogout}
                className="w-full flex items-center gap-6 px-8 py-6 text-red-500 bg-red-500/5 rounded-[2.5rem] font-black uppercase tracking-[0.2em]"
              >
                <LogOut size={28} />
                <span>Sair da Conta</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <main className="flex-1 min-w-0 overflow-y-auto p-4 md:p-8">
        {children}
      </main>
    </div>
  );
};
