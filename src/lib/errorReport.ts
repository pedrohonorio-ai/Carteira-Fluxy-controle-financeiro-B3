/**
 * Reporte de erros do cliente para POST /api/client-errors (servidor
 * registra em log estruturado). Best-effort e silencioso: monitorar nunca
 * pode quebrar o app. Só erro técnico (mensagem/stack/url) — nenhum dado
 * da carteira. Teto local de 5 relatos por sessão contra loop de erro.
 */

import { auth } from '../firebase';

let sent = 0;
const MAX_PER_SESSION = 5;

export function reportClientError(kind: string, error: unknown): void {
  try {
    if (sent >= MAX_PER_SESSION) return;
    sent++;
    const err = error instanceof Error ? error : new Error(String(error));
    void (async () => {
      const user = auth.currentUser;
      if (!user) return; // endpoint exige login; sem login, só console
      const token = await user.getIdToken().catch(() => null);
      if (!token) return;
      await fetch('/api/client-errors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          kind,
          message: err.message,
          stack: err.stack ?? '',
          url: window.location.pathname,
        }),
        keepalive: true,
      }).catch(() => {});
    })();
  } catch {
    // nunca propaga
  }
}

/** Handlers globais: erro não tratado e promise rejeitada. */
export function installGlobalErrorReporting(): void {
  window.addEventListener('error', (event) => {
    reportClientError('window-error', event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    reportClientError('unhandled-rejection', event.reason);
  });
}
