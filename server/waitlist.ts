/**
 * Endpoint da lista de espera — POST /api/waitlist (PÚBLICO, sem login).
 *
 * É o único endpoint público do servidor: quem se inscreve ainda não tem
 * conta. Por isso as defesas são outras:
 * 1. Rate limit por IP (5 req / 10 min) — ver waitlistRateLimit abaixo.
 * 2. Corpo JSON limitado a 2 KB na rota (server.ts): acima disso, 413
 *    antes de validar ou tocar o banco.
 * 3. Honeypot + tempo mínimo de preenchimento: envio automatizado recebe
 *    o mesmo { ok: true } de uma inscrição aceita, sem gravar nada.
 * 4. Teto global de 100 inscrições/hora por instância, como disjuntor
 *    contra enxurrada distribuída (muitos IPs). Acima dele, 429 genérico
 *    — igual para qualquer e-mail, sem virar oráculo de enumeração.
 * 5. Validação estrita do payload ANTES de tocar o banco (400 em payload
 *    inválido): e-mail normalizado, interesse/oferta só dos valores que a
 *    landing oferece e consentimento LGPD obrigatório (sem ele, 400).
 * 6. Escrita só via Admin SDK na coleção `waitlist`. O cliente nunca lê
 *    nem escreve nela: as regras do Firestore têm default-deny
 *    (match /{path=**} allow read, write: if false), então coleção não
 *    listada já nasce negada — nenhuma regra nova foi necessária.
 *
 * Double opt-in (follow-up 4 + provedor Brevo): inscrição nova nasce
 * 'pendente-confirmacao' e só vira 'confirmado' ao clicar no link do
 * e-mail (token aleatório guardado só como hash, validade 7 dias).
 * Reinscrição de pendente reenvia a confirmação (cooldown de 10 min por
 * e-mail contra bombardeio); confirmado/convidado não recebe de novo.
 * A resposta continua idêntica para novo e duplicado. Todo e-mail leva
 * link de descadastro (token próprio); descadastrar apaga o e-mail do
 * documento e marca status 'descadastrado'. Se a Brevo estiver fora/sem
 * chave, a inscrição fica pendente e a reinscrição tenta de novo — o
 * endpoint não falha por causa do provedor de e-mail.
 *
 * Dados mínimos (LGPD): e-mail, interesse, disposição a pagar
 * (vitalício fundador vs. anual — o teste que o Claude pediu), origem e
 * a prova do consentimento (consentimento + consentimentoEm do servidor).
 * Nada além disso. Retenção e exclusão: ver landing/privacidade.html e
 * landing/README.md.
 *
 * Duplicado: o id do documento é o SHA-256 do e-mail normalizado —
 * determinístico (reenviar não cria segundo registro) e sem expor o
 * e-mail como id (id aparece em log/console; hash não identifica).
 * Reinscrição atualiza interesse/oferta e atualizadoEm, mas preserva
 * criadoEm, consentimentoEm e status (quem já foi convidado não volta
 * para 'novo'). A resposta é a mesma para novo e duplicado ({ ok: true })
 * para não virar oráculo de "este e-mail está na lista?".
 *
 * Credenciais: o Admin SDK é inicializado só com projectId
 * (server/auth.ts). Para ESCREVER no Firestore ele precisa de credencial:
 * no Cloud Run vem de graça via ADC (service account do serviço — ver
 * docs/decisoes.md); localmente, sem credencial, a escrita falha e o
 * endpoint devolve 503 gracioso (mesmo padrão do /api/ai sem chave),
 * sem derrubar o servidor.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { firebaseServerConfig, getAdminApp, rateLimit } from './auth';
import { hasAdminCredential, withTimeout } from './adminCredential';
import { sendEmail, waitlistConfirmEmail, waitlistWelcomeEmail } from './email';

const INTERESSES = ['dividendos', 'crescimento', 'fiis', 'tudo'] as const;
const OFERTAS = ['vitalicio', 'anual', 'nenhuma'] as const;
// "Que ativos você tem que o Fluxy ainda não cobre?" (múltipla escolha,
// opcional) — dado para decidir a próxima classe a suportar (Onda C),
// não dado de perfil. Valores fechados, sem texto livre.
export const ATIVOS_NAO_COBERTOS = [
  'tesouro-renda-fixa',
  'fundos',
  'cripto',
  'exterior',
  'outros',
] as const;
export type AtivoNaoCoberto = (typeof ATIVOS_NAO_COBERTOS)[number];

// Mesmo formato de e-mail das regras do Firestore (isValidEmail), já sobre
// o e-mail normalizado (trim + lowercase).
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const ORIGEM_RE = /^[a-z0-9_-]{1,40}$/i;

/**
 * IP do cliente para o rate limit. Atrás do Cloud Run, req.ip é o IP do
 * balanceador (igual para todo mundo) e o IP real vem no
 * X-Forwarded-For: o balanceador do Google ACRESCENTA o IP real ao fim
 * da lista, então o último item é o confiável (o primeiro pode ser
 * forjado pelo cliente). Sem X-Forwarded-For (dev local), usa req.ip.
 * É mitigação de abuso, não fronteira de segurança.
 */
function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const header = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  if (header) {
    const parts = header.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1]!;
  }
  return req.ip || 'anon';
}

/** Lista de espera: 5 inscrições / 10 min por IP (legítimo envia uma). */
export const waitlistRateLimit = rateLimit(
  { windowMs: 10 * 60 * 1000, max: 5 },
  clientIp,
);

/**
 * CORS só desta rota: a landing é estática e pode ficar em outro domínio
 * que o servidor do app. Sem credenciais envolvidas (endpoint público,
 * com rate limit e validação estrita), liberar qualquer origem é seguro
 * aqui — quando o domínio definitivo da landing existir, vale restringir
 * o Allow-Origin a ele.
 */
export function waitlistCors(req: Request, res: Response, next: NextFunction) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
}

/**
 * Sinais simples de automação vindos do formulário da landing:
 * - `website` é um honeypot oculto (humano não vê nem preenche);
 * - `tempoNaPaginaMs` é o tempo entre abrir a página e enviar. Preencher
 *   e-mail, duas escolhas e o consentimento em menos de 3 s não é um
 *   fluxo humano plausível. Usamos a duração calculada no navegador, e
 *   não um timestamp absoluto, para não punir relógio do cliente
 *   dessincronizado. Ausente/inválido também é tratado como automação:
 *   o único cliente legítimo deste endpoint é o formulário atual.
 *
 * Quem cai aqui recebe exatamente o mesmo { ok: true } de quem foi
 * aceito, mas nada é gravado — responder erro só ensinaria o robô a
 * ajustar o próximo envio.
 */
const MIN_FORM_TIME_MS = 3000;

function isLikelyBot(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;

  const honeypot = b.website;
  if (honeypot !== undefined && honeypot !== null && String(honeypot).trim() !== '') {
    return true;
  }

  const elapsed = b.tempoNaPaginaMs;
  return typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < MIN_FORM_TIME_MS;
}

/**
 * Disjuntor global: no máximo 100 inscrições por hora nesta instância.
 * O rate limit por IP não segura uma enxurrada distribuída; este teto
 * protege a coleção (e a cota do Firestore) mesmo com muitos IPs.
 * É em memória e por instância — com várias instâncias no Cloud Run o
 * teto efetivo multiplica pelo nº de instâncias. Para o beta fechado
 * isso basta como disjuntor; um teto global de verdade pediria contador
 * compartilhado (ex.: documento contador no Firestore).
 *
 * Só consome vaga quem passou por honeypot/tempo, validação e pela
 * checagem de credencial — ou seja, quem de fato vai escrever. A vaga é
 * reservada de forma síncrona antes da escrita assíncrona, então
 * requisições concorrentes não furam o teto dentro da instância.
 */
const GLOBAL_MAX_PER_HOUR = 100;
const GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const globalSlots: number[] = [];
let globalCapAlerted = false;

function reserveGlobalSlot(now = Date.now()): { ok: true } | { ok: false; retryAfterSecs: number } {
  while (globalSlots.length > 0 && globalSlots[0]! <= now - GLOBAL_WINDOW_MS) {
    globalSlots.shift();
  }
  if (globalSlots.length < GLOBAL_MAX_PER_HOUR) {
    globalCapAlerted = false;
  }
  if (globalSlots.length >= GLOBAL_MAX_PER_HOUR) {
    if (!globalCapAlerted) {
      console.warn(
        `waitlist: teto global de ${GLOBAL_MAX_PER_HOUR} inscrições/hora atingido — novas inscrições recusadas até a janela liberar.`,
      );
      globalCapAlerted = true;
    }
    const retryAfterSecs = Math.max(
      1,
      Math.ceil((globalSlots[0]! + GLOBAL_WINDOW_MS - now) / 1000),
    );
    return { ok: false, retryAfterSecs };
  }
  globalSlots.push(now);
  if (globalSlots.length === GLOBAL_MAX_PER_HOUR && !globalCapAlerted) {
    console.warn(
      `waitlist: teto global de ${GLOBAL_MAX_PER_HOUR} inscrições/hora atingido — novas inscrições recusadas até a janela liberar.`,
    );
    globalCapAlerted = true;
  }
  return { ok: true };
}

interface WaitlistInput {
  email: string;
  interesse: (typeof INTERESSES)[number];
  oferta: (typeof OFERTAS)[number];
  ativosNaoCobertos: AtivoNaoCoberto[];
  origem: string;
}

/** Valida o payload. Devolve { input } ou { error } (mensagem para o 400). */
export function validateWaitlist(body: unknown): { input: WaitlistInput } | { error: string } {
  if (!body || typeof body !== 'object') {
    return { error: 'Envie os dados da inscrição em JSON.' };
  }
  const b = body as Record<string, unknown>;

  // Consentimento primeiro: sem ele não guardamos nada (LGPD).
  if (b.consentimento !== true) {
    return { error: 'É preciso concordar em receber os e-mails do Fluxy (consentimento LGPD).' };
  }

  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return { error: 'Informe um e-mail válido.' };
  }

  const interesse = b.interesse as (typeof INTERESSES)[number];
  if (!INTERESSES.includes(interesse)) {
    return { error: 'Escolha o que você mais quer acompanhar.' };
  }

  const oferta = b.oferta as (typeof OFERTAS)[number];
  if (!OFERTAS.includes(oferta)) {
    return { error: 'Escolha qual oferta te interessa mais.' };
  }

  // Múltipla escolha opcional: ausente vira lista vazia (não trava a
  // inscrição), mas valor fora do enum é 400 — nada de texto livre aqui.
  let ativosNaoCobertos: AtivoNaoCoberto[] = [];
  if (b.ativosNaoCobertos !== undefined) {
    if (
      !Array.isArray(b.ativosNaoCobertos) ||
      b.ativosNaoCobertos.length > ATIVOS_NAO_COBERTOS.length ||
      !b.ativosNaoCobertos.every((v) =>
        ATIVOS_NAO_COBERTOS.includes(v as AtivoNaoCoberto),
      )
    ) {
      return { error: 'Escolha apenas as opções de ativos listadas.' };
    }
    ativosNaoCobertos = [...new Set(b.ativosNaoCobertos as AtivoNaoCoberto[])];
  }

  // Origem é só metadado de campanha: inválida/ausente vira 'landing',
  // sem derrubar a inscrição por causa dela.
  const origem =
    typeof b.origem === 'string' && ORIGEM_RE.test(b.origem.trim())
      ? b.origem.trim().toLowerCase()
      : 'landing';

  return { input: { email, interesse, oferta, ativosNaoCobertos, origem } };
}

// ---------------------------------------------------------------------------
// Double opt-in: tokens, confirmação e descadastro
// ---------------------------------------------------------------------------

export type WaitlistStatus =
  | 'pendente-confirmacao'
  | 'confirmado'
  | 'convidado'
  | 'descadastrado'
  | 'novo'; // legado pré-double-opt-in: tratado como pendente

const CONFIRM_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 10 * 60 * 1000;

/** Token aleatório (vai no link) + hash SHA-256 (é o que fica gravado). */
export function newToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function tokenMatches(token: string, tokenHash: string | undefined): boolean {
  if (!token || !tokenHash) return false;
  const a = Buffer.from(hashToken(token));
  const b = Buffer.from(tokenHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Decide se uma reinscrição deve (re)enviar o e-mail de confirmação. */
export function shouldSendConfirmation(
  status: string | undefined,
  lastSentAtMs: number | null,
  nowMs: number,
): boolean {
  if (status === 'confirmado' || status === 'convidado') {
    return false;
  }
  // 'pendente-confirmacao', 'novo' (legado), documento novo ou
  // 'descadastrado' se reinscrevendo com novo consentimento: sem
  // reenviar a confirmação, ele voltava a 'pendente' sem token válido
  // e nunca confirmava (bug corrigido na parte C, 2026-12-12).
  if (lastSentAtMs !== null && nowMs - lastSentAtMs < RESEND_COOLDOWN_MS) return false;
  return true;
}

/**
 * Base pública para os links dos e-mails. PUBLIC_BASE_URL quando houver
 * domínio; senão, o host da requisição (beta). Definir a variável em
 * produção evita link forjado via header Host.
 */
function publicBaseUrl(req: Request): string {
  const fromEnv = process.env.PUBLIC_BASE_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

function waitlistDoc(email: string) {
  const app = getAdminApp();
  if (!app) return null;
  const docId = createHash('sha256').update(email).digest('hex');
  return getFirestore(app, firebaseServerConfig.databaseId).collection('waitlist').doc(docId);
}

/**
 * POST /api/waitlist — body { email, interesse, oferta,
 * ativosNaoCobertos[], consentimento, origem, website (honeypot),
 * tempoNaPaginaMs }.
 */
export async function waitlistHandler(req: Request, res: Response) {
  // Robô provável: sucesso silencioso, sem validar nem gravar.
  if (isLikelyBot(req.body)) {
    return res.json({ ok: true });
  }

  const validated = validateWaitlist(req.body);
  if ('error' in validated) {
    return res.status(400).json({ error: validated.error });
  }
  const { email, interesse, oferta, ativosNaoCobertos, origem } = validated.input;

  const ref = waitlistDoc(email);
  if (!ref || !(await hasAdminCredential())) {
    return res.status(503).json({
      error: 'Lista de espera indisponível no momento — tente novamente em alguns minutos.',
    });
  }

  // Disjuntor global (ver reserveGlobalSlot). O 429 é genérico e igual
  // para qualquer e-mail: não revela se o endereço já está na lista.
  const slot = reserveGlobalSlot();
  if (slot.ok === false) {
    res.setHeader('Retry-After', String(slot.retryAfterSecs));
    return res.status(429).json({
      error: 'Muitas inscrições agora — tente novamente mais tarde.',
    });
  }

  try {
    const now = Date.now();
    const confirm = newToken();
    const unsub = newToken();
    let sendConfirmation = false;

    await withTimeout(8000, async () => {
      const snap = await ref.get();
      if (!snap.exists) {
        sendConfirmation = true;
        await ref.set({
          email,
          interesse,
          oferta,
          ativosNaoCobertos,
          consentimento: true,
          consentimentoEm: FieldValue.serverTimestamp(),
          origem,
          status: 'pendente-confirmacao',
          confirmTokenHash: confirm.tokenHash,
          confirmTokenExpiraEm: new Date(now + CONFIRM_TOKEN_TTL_MS),
          unsubTokenHash: unsub.tokenHash,
          confirmacaoEnviadaEm: null,
          criadoEm: FieldValue.serverTimestamp(),
          atualizadoEm: FieldValue.serverTimestamp(),
        });
      } else {
        const data = snap.data() as Record<string, unknown>;
        const lastSent =
          data.confirmacaoEnviadaEm && typeof (data.confirmacaoEnviadaEm as { toMillis?: unknown }).toMillis === 'function'
            ? (data.confirmacaoEnviadaEm as { toMillis: () => number }).toMillis()
            : null;
        sendConfirmation = shouldSendConfirmation(data.status as string, lastSent, now);
        // Reinscrição: atualiza as respostas, preserva criadoEm,
        // consentimentoEm (prova original) e status confirmado/convidado.
        // Pendente (ou legado 'novo') ganha token novo a cada reenvio;
        // descadastrado que se reinscreve volta a pendente (novo consentimento).
        const patch: Record<string, unknown> = {
          email,
          interesse,
          oferta,
          ativosNaoCobertos,
          origem,
          atualizadoEm: FieldValue.serverTimestamp(),
        };
        if (data.status === 'descadastrado' || data.status === 'novo' || !data.status) {
          patch.status = 'pendente-confirmacao';
          patch.consentimento = true;
          patch.consentimentoEm = FieldValue.serverTimestamp();
        }
        if (sendConfirmation) {
          patch.confirmTokenHash = confirm.tokenHash;
          patch.confirmTokenExpiraEm = new Date(now + CONFIRM_TOKEN_TTL_MS);
          patch.unsubTokenHash = unsub.tokenHash;
        }
        await ref.update(patch);
      }
    });

    if (sendConfirmation) {
      const base = publicBaseUrl(req);
      const confirmUrl = `${base}/api/waitlist/confirm?email=${encodeURIComponent(email)}&token=${confirm.token}`;
      const unsubscribeUrl = `${base}/api/waitlist/unsubscribe?email=${encodeURIComponent(email)}&token=${unsub.token}`;
      const sent = await sendEmail(email, waitlistConfirmEmail(confirmUrl, unsubscribeUrl));
      if (sent.ok) {
        await ref.update({ confirmacaoEnviadaEm: FieldValue.serverTimestamp() }).catch(() => {});
      } else {
        // Sem e-mail no log (LGPD). Fica pendente; reinscrição reenvia.
        const reason = 'reason' in sent ? sent.reason : 'desconhecido';
        console.error(`waitlist: e-mail de confirmação não enviado (${reason}).`);
      }
    }
  } catch (e) {
    console.error('waitlist: escrita falhou:', e instanceof Error ? e.message : 'erro desconhecido');
    return res.status(503).json({
      error: 'Lista de espera indisponível no momento — tente novamente em alguns minutos.',
    });
  }

  res.json({ ok: true });
}

function htmlPage(title: string, message: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Fluxy</title></head><body style="font-family:system-ui,Arial,sans-serif;color:#1a1a1a;max-width:520px;margin:40px auto;padding:24px"><h1 style="font-size:22px">${title}</h1><p>${message}</p></body></html>`;
}

function parseTokenQuery(req: Request): { email: string; token: string } | null {
  const email = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!email || !token || token.length > 200) return null;
  return { email, token };
}

/** GET /api/waitlist/confirm?email=&token= — clique do double opt-in. */
export async function waitlistConfirmHandler(req: Request, res: Response) {
  const parsed = parseTokenQuery(req);
  const invalid = () =>
    res
      .status(400)
      .type('html')
      .send(htmlPage('Link inválido ou expirado', 'Este link de confirmação não vale mais. Volte à página do Fluxy e inscreva-se de novo para receber um link novo.'));
  if (!parsed) return invalid();
  const ref = waitlistDoc(parsed.email);
  if (!ref || !(await hasAdminCredential())) {
    return res.status(503).type('html').send(htmlPage('Indisponível no momento', 'Tente abrir o link de novo em alguns minutos.'));
  }
  try {
    const snap = await withTimeout(8000, () => ref.get());
    if (!snap.exists) return invalid();
    const data = snap.data() as Record<string, unknown>;
    if (data.status === 'confirmado' || data.status === 'convidado') {
      return res.type('html').send(htmlPage('Inscrição já confirmada', 'Você já está na lista de espera do Fluxy. Quando o beta abrir, o convite chega neste e-mail.'));
    }
    const expires =
      data.confirmTokenExpiraEm && typeof (data.confirmTokenExpiraEm as { toMillis?: unknown }).toMillis === 'function'
        ? (data.confirmTokenExpiraEm as { toMillis: () => number }).toMillis()
        : null;
    if (!tokenMatches(parsed.token, data.confirmTokenHash as string | undefined) || (expires !== null && expires < Date.now())) {
      return invalid();
    }
    await ref.update({
      status: 'confirmado',
      confirmadoEm: FieldValue.serverTimestamp(),
      confirmTokenHash: FieldValue.delete(),
      confirmTokenExpiraEm: FieldValue.delete(),
      atualizadoEm: FieldValue.serverTimestamp(),
    });
    // Boas-vindas (best-effort: falhar aqui não desfaz a confirmação).
    const unsub = newToken();
    await ref.update({ unsubTokenHash: unsub.tokenHash }).catch(() => {});
    const unsubscribeUrl = `${publicBaseUrl(req)}/api/waitlist/unsubscribe?email=${encodeURIComponent(parsed.email)}&token=${unsub.token}`;
    await sendEmail(parsed.email, waitlistWelcomeEmail(unsubscribeUrl)).catch(() => null);
    return res.type('html').send(htmlPage('Inscrição confirmada!', 'Você está na lista de espera do Fluxy. Quando o beta fechado abrir, o convite chega neste e-mail.'));
  } catch (e) {
    console.error('waitlist confirm: falhou:', e instanceof Error ? e.message : 'erro');
    return res.status(503).type('html').send(htmlPage('Indisponível no momento', 'Tente abrir o link de novo em alguns minutos.'));
  }
}

/** GET /api/waitlist/unsubscribe?email=&token= — descadastro (LGPD). */
export async function waitlistUnsubscribeHandler(req: Request, res: Response) {
  const parsed = parseTokenQuery(req);
  const done = () =>
    res.type('html').send(htmlPage('Descadastro feito', 'Você saiu da lista de espera do Fluxy e não receberá mais e-mails dela.'));
  if (!parsed) return done(); // resposta igual: não vira oráculo
  const ref = waitlistDoc(parsed.email);
  if (!ref || !(await hasAdminCredential())) return done();
  try {
    const snap = await withTimeout(8000, () => ref.get());
    if (snap.exists) {
      const data = snap.data() as Record<string, unknown>;
      if (tokenMatches(parsed.token, data.unsubTokenHash as string | undefined)) {
        await ref.update({
          status: 'descadastrado',
          email: FieldValue.delete(),
          confirmTokenHash: FieldValue.delete(),
          confirmTokenExpiraEm: FieldValue.delete(),
          unsubTokenHash: FieldValue.delete(),
          descadastradoEm: FieldValue.serverTimestamp(),
          atualizadoEm: FieldValue.serverTimestamp(),
        });
      }
    }
  } catch (e) {
    console.error('waitlist unsubscribe: falhou:', e instanceof Error ? e.message : 'erro');
  }
  return done();
}
