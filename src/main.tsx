import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installGlobalErrorReporting } from './lib/errorReport';
import './index.css';

installGlobalErrorReporting();

// ---------------------------------------------------------------------------
// PWA — registro do service worker (só em produção).
//
// Em dev (vite middleware) o registro é pulado: o SW serviria o bundle
// velho do cache e atrapalharia o HMR. Em produção o Express serve o dist
// (inclui /sw.js e /manifest.webmanifest).
//
// Quando um worker novo está esperando (nova versão publicada), dispara o
// evento `fluxy-sw-update` com a registration — o PwaUpdateBanner mostra
// "Nova versão disponível" e só troca de versão quando o usuário toca em
// "Atualizar" (SKIP_WAITING + reload). Sem esse fluxo, o usuário ficaria
// preso na versão antiga até fechar todas as abas.
// ---------------------------------------------------------------------------
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        const notify = (reg: ServiceWorkerRegistration) => {
          window.dispatchEvent(new CustomEvent('fluxy-sw-update', { detail: reg }));
        };
        // Já existe um worker novo esperando (ex.: instalado numa visita
        // anterior sem o usuário atualizar).
        if (registration.waiting) notify(registration);
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              notify(registration);
            }
          });
        });
      })
      .catch((e) => console.warn('Service worker não registrado:', e));
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
