/**
 * Pré-checagem de credencial do Admin SDK, compartilhada pelos endpoints
 * que escrevem no Firestore (waitlist, entitlements/webhook).
 *
 * O Admin SDK é inicializado só com projectId (server/auth.ts). Para
 * ESCREVER no Firestore ele precisa de credencial: no Cloud Run vem de
 * graça via ADC (service account do serviço — ver docs/decisoes.md);
 * localmente, sem credencial, os endpoints devolvem 503 gracioso.
 *
 * A pré-checagem é OBRIGATÓRIA antes de criar o cliente Firestore: sem
 * credencial, o cliente lança NO_ADC_FOUND como rejeição NÃO tratada na
 * inicialização assíncrona e derruba o processo inteiro (verificado no
 * smoke test local) — try/catch em volta da escrita não pega isso.
 * applicationDefault().getAccessToken() resolve a cadeia ADC e rejeita de
 * forma capturável quando não há credencial. Resultado em cache: positivo
 * para sempre (credencial não some em runtime); negativo por 60 s (não
 * repetir a busca a cada requisição).
 */

import { applicationDefault } from 'firebase-admin/app';

/**
 * Timeout para operações do Admin: sem credencial local, a busca de
 * credencial pode demorar (metadata server) — o endpoint responde 503 em
 * vez de segurar a requisição.
 */
export function withTimeout<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return Promise.race([
    fn(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout de ${ms}ms na operação do Admin SDK`)), ms),
    ),
  ]);
}

let credentialCheck: { ok: boolean; checkedAt: number } | null = null;

export async function hasAdminCredential(): Promise<boolean> {
  if (credentialCheck?.ok) return true;
  if (credentialCheck && Date.now() - credentialCheck.checkedAt < 60_000) return false;
  try {
    await withTimeout(5000, () => applicationDefault().getAccessToken());
    credentialCheck = { ok: true, checkedAt: Date.now() };
    return true;
  } catch {
    credentialCheck = { ok: false, checkedAt: Date.now() };
    return false;
  }
}
