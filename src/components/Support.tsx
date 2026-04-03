import React, { useState } from 'react';
import { Mail, Heart, Copy, Check, MessageSquare, Coffee, Rocket } from 'lucide-react';
import { motion } from 'motion/react';

export const Support: React.FC = () => {
  const [copied, setCopied] = useState(false);
  const pixKey = 'dashfire@gmail.com';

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
