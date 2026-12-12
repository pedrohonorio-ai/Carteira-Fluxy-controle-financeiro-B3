import React, { useEffect, useState } from 'react';
import { Mail, Heart, Copy, Check, MessageSquare, Coffee, Rocket, Send } from 'lucide-react';
import { motion } from 'motion/react';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import { UserProfile } from '../types';

const FEEDBACK_TIPOS = [
  { id: 'duvida', label: 'Dúvida' },
  { id: 'sugestao', label: 'Sugestão' },
  { id: 'problema', label: 'Problema' },
  { id: 'outro', label: 'Outro' },
] as const;

export const Support: React.FC = () => {
  const [copied, setCopied] = useState(false);
  // Feedback dentro do app (rodada 6) + consentimento de medição (opt-out).
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [feedbackTipo, setFeedbackTipo] = useState<string>('sugestao');
  const [feedbackMsg, setFeedbackMsg] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [feedbackState, setFeedbackState] = useState<'idle' | 'ok' | 'erro'>('idle');

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  async function handleSendFeedback() {
    const user = auth.currentUser;
    if (!user || feedbackBusy) return;
    setFeedbackBusy(true);
    setFeedbackState('idle');
    const ok = await portfolioService.registrarFeedback(user.uid, {
      tipo: feedbackTipo,
      mensagem: feedbackMsg,
    });
    setFeedbackBusy(false);
    if (ok) {
      setFeedbackMsg('');
      setFeedbackState('ok');
    } else {
      setFeedbackState('erro');
    }
  }

  async function handleToggleMedicao() {
    const user = auth.currentUser;
    if (!user || !profile) return;
    const next = profile.medicaoConsentimento !== true;
    await portfolioService
      .updateProfileSettings(user.uid, { medicaoConsentimento: next })
      .catch(() => {});
  }
  // Chave Pix para apoiar o projeto (precisa ser visível para quem paga).
  // Configurável por VITE_PIX_KEY; o valor atual é só o padrão.
  const pixKey = import.meta.env.VITE_PIX_KEY || 'dashfire@gmail.com';

  const copyToClipboard = () => {
    navigator.clipboard.writeText(pixKey);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8 pb-20">
      <header className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10 shadow-2xl">
            <Heart className="text-emerald-500 w-8 h-8" />
          </div>
          <div>
            <h1 className="text-4xl font-black text-white tracking-tighter">Apoiar & Contato</h1>
            <p className="text-zinc-500 font-medium">Ajude a manter o Fluxy evoluindo</p>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Fale Conosco */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-zinc-900/40 backdrop-blur-xl border border-white/5 p-8 rounded-[2.5rem] shadow-2xl space-y-6"
        >
          <div className="flex items-center gap-4">
            <div className="p-3 bg-blue-500/10 rounded-2xl border border-white/10">
              <MessageSquare className="text-blue-500 w-6 h-6" />
            </div>
            <h2 className="text-xl font-black text-white uppercase tracking-wider">Fale Conosco</h2>
          </div>
          
          <p className="text-zinc-400 leading-relaxed">
            Estamos sempre trabalhando para melhorar sua experiência. Envie sugestões, dúvidas ou feedback diretamente para o desenvolvedor.
          </p>

          <div className="p-4 bg-white/5 rounded-2xl border border-white/5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Mail className="text-zinc-500 w-5 h-5" />
              <span className="text-sm font-medium text-zinc-300">{pixKey}</span>
            </div>
          </div>

          <a 
            href={`mailto:${pixKey}`}
            className="flex items-center justify-center gap-3 w-full py-4 bg-white text-black font-black text-xs uppercase tracking-[0.2em] rounded-2xl hover:bg-zinc-100 transition-all active:scale-[0.98]"
          >
            <Mail size={18} />
            Enviar E-mail
          </a>
        </motion.div>

        {/* Apoiar o Projeto */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="bg-zinc-900/40 backdrop-blur-xl border border-white/5 p-8 rounded-[2.5rem] shadow-2xl space-y-6 relative overflow-hidden group"
        >
          <div className="absolute top-0 right-0 p-8 opacity-5 group-hover:opacity-10 transition-opacity">
            <Coffee size={120} className="rotate-12" />
          </div>

          <div className="flex items-center gap-4">
            <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10">
              <Heart className="text-emerald-500 w-6 h-6" />
            </div>
            <h2 className="text-xl font-black text-white uppercase tracking-wider">Apoiar o Projeto</h2>
          </div>
          
          <p className="text-zinc-400 leading-relaxed">
            Seu apoio ajuda no desenvolvimento de novas funcionalidades e melhorias do app. Contribua com qualquer valor via PIX.
          </p>

          <div className="p-4 bg-white/5 rounded-2xl border border-white/5 flex items-center justify-between group/pix">
            <div className="flex flex-col">
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-1">Chave PIX (E-mail)</span>
              <span className="text-sm font-medium text-zinc-300">{pixKey}</span>
            </div>
            <button 
              onClick={copyToClipboard}
              className="p-3 bg-white/5 hover:bg-white/10 rounded-xl transition-all text-zinc-400 hover:text-white"
            >
              {copied ? <Check size={20} className="text-emerald-500" /> : <Copy size={20} />}
            </button>
          </div>

          <button 
            onClick={copyToClipboard}
            className="flex items-center justify-center gap-3 w-full py-4 bg-emerald-500 text-black font-black text-xs uppercase tracking-[0.2em] rounded-2xl hover:bg-emerald-400 transition-all active:scale-[0.98] shadow-[0_0_20px_rgba(16,185,129,0.3)]"
          >
            {copied ? <Check size={18} /> : <Copy size={18} />}
            {copied ? 'Copiado!' : 'Copiar Chave PIX'}
          </button>
        </motion.div>
      </div>

      {/* Feedback dentro do app + medição de ativação (rodada 6) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15 }}
        className="bg-zinc-900/40 backdrop-blur-xl border border-white/5 p-8 rounded-[2.5rem] shadow-2xl space-y-6"
      >
        <div className="flex items-center gap-4">
          <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10">
            <Send className="text-emerald-500 w-6 h-6" />
          </div>
          <h2 className="text-xl font-black text-white uppercase tracking-wider">
            Feedback do beta
          </h2>
        </div>
        <p className="text-zinc-400 leading-relaxed">
          Conte o que funcionou, o que travou e o que falta. Sua mensagem vai só para a equipe do
          Fluxy — nenhum outro usuário vê.
        </p>
        <div className="flex flex-wrap gap-2">
          {FEEDBACK_TIPOS.map((t) => (
            <button
              key={t.id}
              onClick={() => setFeedbackTipo(t.id)}
              className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] border transition-all ${
                feedbackTipo === t.id
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                  : 'bg-white/5 text-zinc-400 border-white/10 hover:text-zinc-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <textarea
          value={feedbackMsg}
          onChange={(e) => setFeedbackMsg(e.target.value)}
          maxLength={2000}
          rows={4}
          placeholder="Escreva aqui (mínimo 3 caracteres)…"
          className="w-full bg-black/50 border border-white/10 rounded-2xl px-4 py-3 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50 transition-all resize-y"
        />
        <button
          onClick={handleSendFeedback}
          disabled={feedbackBusy || feedbackMsg.trim().length < 3}
          className="flex items-center justify-center gap-3 w-full py-4 bg-emerald-500 text-black font-black text-xs uppercase tracking-[0.2em] rounded-2xl hover:bg-emerald-400 transition-all active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Send size={16} />
          {feedbackBusy ? 'Enviando…' : 'Enviar feedback'}
        </button>
        {feedbackState === 'ok' && (
          <p className="text-sm text-emerald-400 font-medium">
            Recebido, obrigado! Seu feedback ajuda a decidir o que construir em seguida.
          </p>
        )}
        {feedbackState === 'erro' && (
          <p className="text-sm text-red-400 font-medium">
            Não consegui enviar agora. Confira a conexão e tente de novo — ou escreva para{' '}
            {pixKey}.
          </p>
        )}

        <div className="pt-6 border-t border-white/5 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-bold text-white">Medição de ativação do beta</p>
            <p className="text-xs text-zinc-500 leading-relaxed">
              Marcos mínimos (importou, conferiu, viu proventos, recebeu o resumo) para melhorar o
              produto. Sem conteúdo da carteira e sem rastreamento invasivo. Você pode desligar a
              qualquer momento.
            </p>
          </div>
          <button
            onClick={handleToggleMedicao}
            disabled={!profile}
            aria-pressed={profile?.medicaoConsentimento === true}
            className={`shrink-0 px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] border transition-all disabled:opacity-40 ${
              profile?.medicaoConsentimento === true
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-white/5 text-zinc-400 border-white/10 hover:text-zinc-200'
            }`}
          >
            {profile?.medicaoConsentimento === true ? 'Ligada' : 'Desligada'}
          </button>
        </div>
      </motion.div>

      {/* Sobre o App */}
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
        className="bg-zinc-900/40 backdrop-blur-xl border border-white/5 p-8 rounded-[2.5rem] shadow-2xl"
      >
        <div className="flex items-center gap-4 mb-6">
          <div className="p-3 bg-purple-500/10 rounded-2xl border border-white/10">
            <Rocket className="text-purple-500 w-6 h-6" />
          </div>
          <h2 className="text-xl font-black text-white uppercase tracking-wider">Sobre o Fluxy</h2>
        </div>
        
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          <div className="space-y-2">
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Versão</span>
            <p className="text-white font-medium">2.5.0-stable</p>
          </div>
          <div className="space-y-2">
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Tecnologia</span>
            <p className="text-white font-medium">React + Firebase + Gemini AI</p>
          </div>
          <div className="space-y-2">
            <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Desenvolvimento</span>
            <p className="text-white font-medium">Dashfire Labs</p>
          </div>
        </div>

        <div className="mt-8 pt-8 border-t border-white/5 text-center">
          <p className="text-zinc-500 text-xs font-medium">
            © 2026 Fluxy Intelligence. Todos os direitos reservados.
          </p>
        </div>
      </motion.div>
    </div>
  );
};
