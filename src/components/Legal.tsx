import React, { useState } from 'react';
import { FileText, Mail, ShieldCheck } from 'lucide-react';
import {
  CONTACT_EMAIL,
  LEGAL_DOCS,
  LEGAL_UPDATED_LABEL,
  LEGAL_VERSION,
} from '../lib/legal';

type LegalDocId = (typeof LEGAL_DOCS)[number]['id'];

/**
 * Documentos legais dentro do app (rodada 6): termos de uso, política de
 * privacidade (LGPD) e aviso de não-recomendação. O conteúdo vem de
 * src/lib/legal.ts (mesma versão das páginas da landing).
 */
export const LegalDocs: React.FC<{ initialDoc?: LegalDocId }> = ({ initialDoc = 'termos' }) => {
  const [active, setActive] = useState<LegalDocId>(initialDoc);
  const doc = LEGAL_DOCS.find((d) => d.id === active) ?? LEGAL_DOCS[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {LEGAL_DOCS.map((d) => (
          <button
            key={d.id}
            onClick={() => setActive(d.id)}
            className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-[0.2em] border transition-all ${
              active === d.id
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-white/5 text-zinc-400 border-white/10 hover:text-zinc-200'
            }`}
          >
            {d.titulo}
          </button>
        ))}
      </div>

      <article className="bg-zinc-900/40 backdrop-blur-xl border border-white/5 rounded-[2rem] p-6 md:p-8 space-y-6 text-left">
        <header className="space-y-2">
          <h2 className="text-2xl font-black text-white tracking-tight">{doc.titulo}</h2>
          <p className="text-xs text-zinc-500 font-medium">
            Versão {LEGAL_VERSION} · atualizado em {LEGAL_UPDATED_LABEL}
          </p>
          <p className="text-sm text-zinc-300 leading-relaxed">{doc.resumo}</p>
        </header>

        {doc.secoes.map((secao) => (
          <section key={secao.titulo} className="space-y-2">
            <h3 className="text-sm font-black text-white uppercase tracking-wider">
              {secao.titulo}
            </h3>
            {secao.paragrafos.map((p, i) => (
              <p key={i} className="text-sm text-zinc-400 leading-relaxed">
                {p}
              </p>
            ))}
            {secao.itens && secao.itens.length > 0 && (
              <ul className="list-disc pl-5 space-y-1">
                {secao.itens.map((item, i) => (
                  <li key={i} className="text-sm text-zinc-400 leading-relaxed">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <footer className="pt-4 border-t border-white/5 flex items-center gap-2 text-xs text-zinc-500">
          <Mail size={14} />
          <span>
            Dúvidas ou exercício de direitos (LGPD):{' '}
            <a href={`mailto:${CONTACT_EMAIL}`} className="text-emerald-400 font-bold">
              {CONTACT_EMAIL}
            </a>
          </span>
        </footer>
      </article>
    </div>
  );
};

export const Legal: React.FC = () => (
  <div className="max-w-4xl mx-auto space-y-8 pb-20">
    <header className="flex items-center gap-4">
      <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10 shadow-2xl">
        <FileText className="text-emerald-500 w-8 h-8" />
      </div>
      <div>
        <h1 className="text-4xl font-black text-white tracking-tighter">Termos e privacidade</h1>
        <p className="text-zinc-500 font-medium">
          Em português claro: o que o Fluxy faz, o que não faz e como trata seus dados.
        </p>
      </div>
    </header>
    <LegalDocs />
  </div>
);

/**
 * Tela de aceite (primeiro login e quando a versão dos termos muda).
 * Registra versão/data no perfil (quem chama grava). O consentimento de
 * medição de ativação é OPCIONAL e separado (opt-in desmarcado): sem ele,
 * nenhum evento de ativação é registrado.
 */
export const TermsAcceptance: React.FC<{
  busy: boolean;
  onAccept: (medicaoConsentimento: boolean) => void;
  onLogout: () => void;
}> = ({ busy, onAccept, onLogout }) => {
  const [aceitou, setAceitou] = useState(false);
  const [medicao, setMedicao] = useState(false);
  const [mostrarDocs, setMostrarDocs] = useState(false);

  return (
    <div className="min-h-screen bg-zinc-950 flex items-start md:items-center justify-center p-4 md:p-6 relative overflow-hidden">
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-20%] w-[60%] h-[60%] bg-emerald-500/10 blur-[160px] rounded-full" />
      </div>
      <div className="max-w-2xl w-full bg-zinc-900/40 backdrop-blur-3xl border border-white/10 p-6 md:p-10 rounded-[2.5rem] relative z-10 shadow-2xl space-y-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-emerald-500/10 rounded-2xl border border-white/10">
            <ShieldCheck className="text-emerald-500 w-7 h-7" />
          </div>
          <div>
            <h1 className="text-2xl font-black text-white tracking-tight">
              Antes de começar
            </h1>
            <p className="text-xs text-zinc-500 font-medium">
              Termos de uso, privacidade e aviso importante · versão {LEGAL_VERSION} (
              {LEGAL_UPDATED_LABEL})
            </p>
          </div>
        </div>

        <div className="space-y-3 text-sm text-zinc-300 leading-relaxed">
          <p>
            O Fluxy é uma <strong className="text-white">ferramenta de organização e cálculo</strong>{' '}
            para acompanhar sua carteira da B3 — importando o arquivo oficial, sem pedir sua senha
            da corretora ou da B3.
          </p>
          <p>
            Ele <strong className="text-white">não é recomendação de investimento</strong> nem
            serviço contábil: os números de IR e rentabilidade são{' '}
            <strong className="text-white">estimativas</strong>, e as decisões, o DARF e a
            declaração são responsabilidade sua.
          </p>
          <p>
            Seus dados de carteira ficam na sua conta e servem para o app funcionar. Não vendemos
            seus dados. Você pode exportar tudo e pedir a exclusão pelo e-mail{' '}
            <span className="text-emerald-400 font-bold">{CONTACT_EMAIL}</span>.
          </p>
        </div>

        <button
          onClick={() => setMostrarDocs((v) => !v)}
          className="text-xs font-black uppercase tracking-[0.2em] text-emerald-400 hover:text-emerald-300"
        >
          {mostrarDocs ? 'Ocultar documentos completos' : 'Ler termos, privacidade e aviso completos'}
        </button>
        {mostrarDocs && <LegalDocs />}

        <label className="flex items-start gap-3 bg-white/5 border border-white/10 rounded-2xl p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={aceitou}
            onChange={(e) => setAceitou(e.target.checked)}
            className="mt-1 accent-emerald-500 w-4 h-4"
          />
          <span className="text-sm text-zinc-300 leading-relaxed">
            Li e aceito os <strong className="text-white">termos de uso</strong>, a{' '}
            <strong className="text-white">política de privacidade</strong> e o{' '}
            <strong className="text-white">aviso de não-recomendação</strong> do Fluxy.
          </span>
        </label>

        <label className="flex items-start gap-3 bg-white/5 border border-white/10 rounded-2xl p-4 cursor-pointer">
          <input
            type="checkbox"
            checked={medicao}
            onChange={(e) => setMedicao(e.target.checked)}
            className="mt-1 accent-emerald-500 w-4 h-4"
          />
          <span className="text-sm text-zinc-300 leading-relaxed">
            <strong className="text-white">Opcional:</strong> autorizo registrar marcos mínimos de
            uso (importou, conferiu, viu proventos, recebeu o resumo mensal) para melhorar o beta.
            Sem rastreamento invasivo, sem conteúdo da carteira nesses eventos — e posso desligar
            quando quiser na tela de apoio.
          </span>
        </label>

        <button
          disabled={!aceitou || busy}
          onClick={() => onAccept(medicao)}
          className="w-full bg-emerald-500 text-black font-black text-xs uppercase tracking-[0.2em] py-4 rounded-2xl hover:bg-emerald-400 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy ? 'Registrando aceite…' : 'Aceitar e entrar'}
        </button>
        <button
          onClick={onLogout}
          className="w-full text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 hover:text-zinc-300"
        >
          Sair sem aceitar
        </button>
      </div>
    </div>
  );
};
