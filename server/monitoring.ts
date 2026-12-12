/**
 * Monitoramento de erros do cliente — POST /api/client-errors.
 *
 * Antes do primeiro usuário real (follow-up 2/3 do Claude): erro no
 * navegador não pode morrer no console do usuário. O cliente reporta
 * mensagem + stack truncados; o servidor registra em log estruturado
 * (JSON numa linha — Cloud Run/Render/Fly coletam stdout). Sem serviço
 * externo pago por enquanto; quando houver volume, trocar o destino do
 * log por Sentry/equivalente sem mudar o cliente.
 *
 * Defesas: login obrigatório (requireAuth no server.ts), rate limit por
 * usuário, corpo pequeno, campos truncados e sanitizados — nada de dado
 * da carteira aqui (o cliente só manda erro técnico, sem payload).
 */

import type { Response } from 'express';
import { rateLimit, type AuthedRequest } from './auth';

export const clientErrorRateLimit = rateLimit({ windowMs: 60 * 1000, max: 10 });

const MAX_MESSAGE = 500;
const MAX_STACK = 2000;
const MAX_URL = 300;

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // Remove quebras de linha/controle: uma linha de log por erro.
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
}

export interface ClientErrorReport {
  message: string;
  stack: string;
  url: string;
  kind: string;
}

export function sanitizeClientError(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const message = clean(b.message, MAX_MESSAGE);
  if (!message) return null;
  return {
    message,
    stack: clean(b.stack, MAX_STACK),
    url: clean(b.url, MAX_URL),
    kind: clean(b.kind, 40) || 'error',
  };
}

export function clientErrorHandler(req: AuthedRequest, res: Response) {
  const report = sanitizeClientError(req.body);
  if (!report) return res.status(400).json({ error: 'relato inválido' });
  console.error(
    JSON.stringify({
      type: 'client-error',
      at: new Date().toISOString(),
      uid: req.uid ?? null,
      ...report,
    }),
  );
  return res.json({ ok: true });
}
