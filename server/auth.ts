/**
 * Autenticação do servidor (Fluxy) — firebase-admin, sem service account.
 *
 * Como funciona:
 * - O cliente envia o Firebase ID token no header Authorization: Bearer.
 * - O token é verificado LOCALMENTE com o firebase-admin, configurado só
 *   com o projectId (sem credencial, sem service account): o Admin SDK
 *   baixa as chaves públicas do Google e verifica a assinatura do JWT,
 *   o emissor (iss = https://securetoken.google.com/<projectId>), a
 *   audiência (aud = projectId) e a expiração. Nenhuma chamada de rede por
 *   requisição — só a renovação periódica das chaves públicas.
 *
 * POR QUE NÃO tokeninfo: o endpoint oauth2.googleapis.com/tokeninfo foi
 * feito para tokens OAuth do Google. Um ID token do Firebase tem iss e aud
 * próprios; verificar só "o Google diz que é válido" sem conferir iss/aud
 * aceitaria token de outro projeto. O verifyIdToken do Admin SDK confere
 * os três (assinatura, iss, aud) de uma vez.
 *
 * - O flag `premium` é lido do Firestore via REST API, usando o PRÓPRIO
 *   token do usuário (as regras permitem que o dono leia o próprio perfil)
 *   — o servidor nunca confia num flag enviado pelo cliente.
 *   (Futuro: ler o direito da visão derivada `entitlements/{uid}`,
 *   recalculada a cada evento a partir do registro de compras
 *   `purchases/{id}` — ver docs/entitlements.md. Até a migração, o flag
 *   no perfil continua sendo a fonte, com leitura dupla e log.)
 *
 * - O projectId é definido EXPLICITAMENTE em firebase-applet-config.json
 *   (arquivo versionado, sem segredos) e passado direto em
 *   initializeApp({ projectId }) — nunca em variável de ambiente do host
 *   e nunca via ADC/GOOGLE_APPLICATION_CREDENTIALS. Sem projectId, o Admin
 *   SDK não é inicializado e nenhum token é aceito (falha fechada).
 *
 * - Aquecimento das chaves públicas no boot (warmUpPublicKeys, chamado em
 *   server.ts): o SDK verifica o JWT localmente contra as chaves públicas
 *   do Google, guardadas em cache em memória pelo max-age do cabeçalho
 *   (ordem de horas). Se o fetch falhar e não houver chave válida em
 *   cache, TODA verificação falha fechada (null) — intencional e seguro.
 *   O aquecimento só evita que o primeiro login pague o fetch; não protege
 *   contra falha de rede depois que o cache expirou.
 *
 * O projectId e o databaseId vêm de firebase-applet-config.json (o mesmo
 * arquivo que o cliente usa). Quando o projeto Firebase novo for criado,
 * basta trocar esse arquivo — nada aqui muda.
 */

import type { NextFunction, Request, Response } from 'express';
import { initializeApp, getApps, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
// Import estático (não leitura de arquivo em runtime): o mesmo
// firebase-applet-config.json versionado, embutido no bundle — funciona
// igual no servidor Node, no tsx de dev e na função serverless da
// Vercel, onde o arquivo solto não acompanha a função.
import firebaseAppletConfig from '../firebase-applet-config.json';

export interface FirebaseServerConfig {
  projectId: string;
  databaseId: string;
}

function loadFirebaseConfig(): FirebaseServerConfig {
  // projectId SÓ do arquivo versionado. Sem ele, projectId fica vazio e
  // nenhum token é aceito (falha fechada) — ver getAdminApp().
  const raw = firebaseAppletConfig as { projectId?: unknown; firestoreDatabaseId?: unknown };
  const config = {
    projectId: typeof raw.projectId === 'string' ? raw.projectId : '',
    databaseId: typeof raw.firestoreDatabaseId === 'string' ? raw.firestoreDatabaseId : '(default)',
  };
  if (!config.projectId) {
    console.error(
      'auth: firebase-applet-config.json sem projectId — nenhum ID token será aceito.',
    );
  }
  return config;
}

export const firebaseServerConfig = loadFirebaseConfig();

// ---------------------------------------------------------------------------
// Verificação do ID token
// ---------------------------------------------------------------------------

interface CachedToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();
const TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;

// App do Admin SDK: só o projectId. Sem credencial — verifyIdToken só
// precisa das chaves públicas do Google (baixadas pelo SDK). Inicializado
// uma vez; se o projectId estiver vazio, nenhum token é aceito.
// Exportado também para quem ESCREVE via Admin (server/waitlist.ts): sem
// credencial explícita, o SDK usa ADC — no Cloud Run é a service account
// do serviço (de graça, ver docs/decisoes.md); localmente, sem credencial,
// a escrita falha e quem chama devolve 503 gracioso.
let adminApp: App | null = null;
let adminInitWarned = false;

export function getAdminApp(): App | null {
  if (adminApp) return adminApp;
  if (getApps().length > 0) {
    adminApp = getApps()[0]!;
    return adminApp;
  }
  const projectId = firebaseServerConfig.projectId;
  if (!projectId) {
    if (!adminInitWarned) {
      adminInitWarned = true;
      console.error(
        'auth: sem projectId (firebase-applet-config.json) — nenhum ID token será aceito.',
      );
    }
    return null;
  }
  adminApp = initializeApp({ projectId });
  return adminApp;
}

/**
 * Verifica o Firebase ID token localmente (firebase-admin).
 * Confere assinatura (chaves públicas do Google), iss
 * (https://securetoken.google.com/<projectId>), aud (projectId) e exp.
 * Devolve o uid ou null. Resultado em cache por 5 min.
 *
 * FALHA FECHADA: se o fetch das chaves públicas falhar e não houver chave
 * válida no cache em memória do SDK, a verificação devolve null (login
 * negado) — nunca aceita um token sem verificar a assinatura. Ver
 * warmUpPublicKeys() abaixo.
 */
export interface TokenClaims {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export async function verifyIdToken(idToken: string): Promise<string | null> {
  const claims = await verifyIdTokenClaims(idToken);
  return claims?.uid ?? null;
}

/** Igual a verifyIdToken, mas devolve também e-mail e email_verified
 * (vínculo de compras pendentes exige e-mail verificado — entitlements). */
export async function verifyIdTokenClaims(idToken: string): Promise<TokenClaims | null> {
  const cached = tokenCache.get(idToken);
  if (cached && Date.now() < cached.expiresAt) {
    return { uid: cached.uid, email: cached.email, emailVerified: cached.emailVerified };
  }
  if (cached) tokenCache.delete(idToken);

  const app = getAdminApp();
  if (!app) return null;

  try {
    // verifyIdToken rejeita: assinatura inválida, iss diferente de
    // securetoken.google.com/<projectId>, aud diferente do projeto,
    // token expirado e token que não é ID token do Firebase (ex.: um
    // access token OAuth do Google — o tokeninfo antigo o aceitaria).
    const decoded = await getAuth(app).verifyIdToken(idToken);
    const claims: TokenClaims = {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      emailVerified: decoded.email_verified === true,
    };
    tokenCache.set(idToken, { ...claims, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
    return claims;
  } catch (e) {
    // Token inválido é esperado (sessão expirada, token forjado, token de
    // outro projeto) — log curto, sem o token e sem stack.
    console.warn('verifyIdToken rejeitou o token:', e instanceof Error ? e.message : 'erro desconhecido');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Aquecimento do cache de chaves públicas (boot do servidor)
// ---------------------------------------------------------------------------

/**
 * Monta um JWT estruturalmente válido, mas com assinatura falsa, para
 * aquecer o cache de chaves públicas do firebase-admin.
 *
 * Por que um token "falso" funciona: o Admin SDK (v14, verificado no código
 * instalado em node_modules/firebase-admin/lib/auth/token-verifier.js e
 * lib/utils/jwt.js) verifica o token em 3 passos — (1) decodifica o JWT,
 * (2) confere o conteúdo (kid presente, alg RS256, aud == projectId,
 * iss == https://securetoken.google.com/<projectId>, sub presente),
 * (3) busca as chaves públicas do Google e confere a assinatura. Um token
 * malformado morre no passo 1 e NÃO aquece nada; este token passa nos
 * passos 1 e 2 (aud/iss/sub corretos) e só falha no passo 3 (assinatura
 * inválida) — depois que as chaves já foram buscadas e guardadas no cache
 * em memória do SDK (UrlKeyFetcher, max-age do Cache-Control, ordem de
 * horas; sem reutilização de chave expirada).
 *
 * O token NUNCA é aceito: a assinatura é literalmente a string
 * "fluxy-warmup" e o `kid` não existe no conjunto de chaves do Google.
 */
function buildWarmUpToken(projectId: string): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: 'fluxy-warmup', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'fluxy-warmup',
    iat: now,
    exp: now + 60,
  };
  return `${b64(header)}.${b64(payload)}.fluxy-warmup`;
}

/**
 * Aquece o cache de chaves públicas do Google no boot do servidor.
 *
 * Chamar uma vez, sem await (não bloqueia o boot). Qualquer erro é só log:
 * se o fetch falhar aqui (rede/proxy), o cache continua vazio e o primeiro
 * login real tenta o fetch — e falha fechado (401) se não conseguir. Em
 * produção (Cloud Run etc.) o fetch é direto; na VM de desenvolvimento o
 * proxy de egresso pode dar timeout — é esperado e não derruba nada.
 *
 * O aquecimento NÃO substitui o teste real com token válido em staging
 * (ver docs/firebase-novo-projeto-passo-a-passo.md, seção 8).
 */
export function warmUpPublicKeys(): void {
  const app = getAdminApp();
  if (!app) return; // sem projectId: o erro já foi logado em getAdminApp().
  getAuth(app)
    .verifyIdToken(buildWarmUpToken(firebaseServerConfig.projectId))
    .then(
      () => {
        // Não deveria acontecer: o token de warm-up tem assinatura falsa.
        console.error(
          'auth: aquecimento INESPERADO — token de warm-up aceito. Investigar antes de qualquer deploy.',
        );
      },
      (e) => {
        const msg = e instanceof Error ? e.message : '';
        if (/invalid signature|does not correspond to a known public key/i.test(msg)) {
          // O fetch das chaves aconteceu e a assinatura foi rejeitada, como
          // esperado — as chaves estão no cache em memória do SDK.
          console.log('auth: chaves públicas aquecidas no boot.');
        } else {
          // Fetch falhou (rede/proxy) ou outro erro: o cache continua vazio.
          // Log curto, sem stack e sem o token.
          console.warn('auth: aquecimento das chaves públicas falhou no boot:', msg || 'erro desconhecido');
        }
      },
    );
}

/** Lê o flag premium do perfil do usuário no Firestore (REST, com o token dele). */
export async function isPremiumUser(uid: string, idToken: string): Promise<boolean> {
  const { projectId, databaseId } = firebaseServerConfig;
  if (!projectId) return false;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(uid)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return false; // sem perfil ou sem acesso = não premium
    const doc = await res.json();
    return doc?.fields?.premium?.booleanValue === true;
  } catch (e) {
    console.error('isPremiumUser falhou:', e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Middlewares
// ---------------------------------------------------------------------------

export interface AuthedRequest extends Request {
  uid?: string;
  idToken?: string;
  email?: string | null;
  emailVerified?: boolean;
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** Exige login: sem ID token válido, 401. Anexa req.uid e req.idToken. */
export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Login necessário — envie o ID token do Firebase.' });
  }
  const claims = await verifyIdTokenClaims(token);
  if (!claims) {
    return res.status(401).json({ error: 'Sessão inválida ou expirada — faça login novamente.' });
  }
  req.uid = claims.uid;
  req.idToken = token;
  req.email = claims.email;
  req.emailVerified = claims.emailVerified;
  next();
}

/**
 * Rate limit simples por usuário (em memória, por processo).
 * Sem login não há limite que funcione — por isso só existe depois do
 * requireAuth. Quando houver mais de uma instância do servidor, trocar por
 * cache externo (o mesmo motivo pelo qual o deploy não é Vercel serverless).
 */
export function rateLimit(
  options: { windowMs: number; max: number },
  keyFn?: (req: AuthedRequest) => string,
) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    // Padrão: por usuário logado. Endpoint público (lista de espera) passa
    // um keyFn próprio (IP do cliente) — ver server/waitlist.ts.
    const key = keyFn ? keyFn(req) : req.uid || req.ip || 'anon';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > options.max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: `Muitas requisições — tente novamente em ${retryAfter}s.`,
      });
    }
    next();
  };
}

/** Cotações/dividendos: 60 req/min por usuário (o cache de 20 min absorve o resto). */
export const marketRateLimit = rateLimit({ windowMs: 60 * 1000, max: 60 });

/** IA: 10 req/min por usuário (cada chamada custa cota do Gemini). */
export const aiRateLimit = rateLimit({ windowMs: 60 * 1000, max: 10 });
