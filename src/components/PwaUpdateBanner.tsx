import { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';

/**
 * Banner de atualização do PWA.
 *
 * Como funciona: o registro do service worker (src/main.tsx) dispara o
 * evento `fluxy-sw-update` quando um worker novo está instalado e esperando
 * (registration.waiting). Este banner aparece e, ao tocar em "Atualizar",
 * envia SKIP_WAITING ao worker novo e recarrega a página quando ele assume
 * (controllerchange). Sem este fluxo, o usuário ficaria preso na versão
 * antiga até fechar todas as abas — o navegador não troca o worker ativo
 * sozinho.
 *
 * Dispensar (X) só esconde o aviso desta sessão: na próxima abertura, se
 * o worker novo ainda estiver esperando, o banner volta.
 */
export function PwaUpdateBanner() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<ServiceWorkerRegistration>).detail;
      if (detail) setRegistration(detail);
    };
    window.addEventListener('fluxy-sw-update', onUpdate);
    return () => window.removeEventListener('fluxy-sw-update', onUpdate);
  }, []);

  if (!registration) return null;

  const update = () => {
    const waiting = registration.waiting;
    if (!waiting) return;
    // Quando o worker novo assumir, recarrega para servir a versão nova.
    const onControllerChange = () => window.location.reload();
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange, { once: true });
    waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  return (
    <div className="fixed bottom-4 left-4 right-4 z-50 mx-auto max-w-md">
      <div className="flex items-center gap-3 rounded-2xl border border-amber-500/30 bg-zinc-900 px-4 py-3 shadow-2xl shadow-black/50">
        <RefreshCw size={16} className="shrink-0 text-amber-400" />
        <p className="flex-1 text-xs font-medium text-zinc-200">
          Nova versão do Fluxy disponível.
        </p>
        <button
          onClick={update}
          className="shrink-0 rounded-xl bg-amber-400 px-3 py-1.5 text-[11px] font-black uppercase tracking-wider text-black hover:bg-amber-300"
        >
          Atualizar
        </button>
        <button
          onClick={() => setRegistration(null)}
          aria-label="Dispensar"
          className="shrink-0 rounded-lg p-1 text-zinc-500 hover:text-zinc-300"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
