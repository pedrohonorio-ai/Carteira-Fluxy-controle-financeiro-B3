// server/app.ts — app Express do Fluxy (só as rotas /api/*).
//
// Extraído de server.ts para o deploy de TESTE na Vercel (decisão do
// Pedro em 2026-12-11): o mesmo app roda (a) no servidor Node clássico
// (server.ts: Vite em dev, dist/ estático em produção, listen) e
// (b) como função serverless (server/vercel.ts → api/index.js via
// esbuild, ver vercel.json e o script build:api).
//
// Produção continua sendo Cloud Run/Render/Fly (recomendação do Claude):
// em serverless o cache em memória (cotações brapi, rate limit, contador
// de cota) é por instância e pode resetar a cada cold start.

import express from "express";
import { getFirestore } from "firebase-admin/firestore";
import {
  fetchDividendsWithMeta,
  fetchQuoteBundlesInBatches,
  normalizeSymbols,
} from "./brapi";
import {
  aiRateLimit,
  firebaseServerConfig,
  getAdminApp,
  marketRateLimit,
  requireAuth,
} from "./auth";
import { hasAdminCredential, withTimeout } from "./adminCredential";
import { aiHandler } from "./ai";
import {
  waitlistConfirmHandler,
  waitlistCors,
  waitlistHandler,
  waitlistRateLimit,
  waitlistUnsubscribeHandler,
} from "./waitlist";
import { linkPendingPurchases, webhookHandler } from "./entitlements";
import { clientErrorHandler, clientErrorRateLimit } from "./monitoring";
import { benchmarksHandler } from "./benchmark";

export function createApp() {
  const app = express();

// ===============================================================
// Dados de mercado (brapi.dev) — proxy no servidor.
// A chave BRAPI_API_KEY fica só no servidor: nunca vai para o bundle
// do cliente (o plano gratuito tem cota mensal compartilhada).
// Sem chave, só PETR4, MGLU3, VALE3 e ITUB4 respondem (sandbox da brapi)
// e dividendos/indicadores v2 não respondem — ver server/brapi.ts.
//
// Login obrigatório (requireAuth): sem ele, qualquer anônimo esgotaria a
// cota da brapi. Rate limit por usuário (60 req/min) em server/auth.ts.
// ===============================================================

// IA (Gemini) — POST /api/ai { action, payload }.
// A GEMINI_API_KEY fica só no servidor (variável de ambiente); o endpoint
// valida o ID token, checa o flag premium e impõe o paywall no servidor.
// Sem chave configurada, devolve 503 com erro claro — o app não quebra.
// express.json() próprio aqui: esta rota é registrada ANTES do parser
// global (que só entra depois da waitlist, com limite próprio de 2 KB);
// sem ele req.body vinha undefined e toda ação caía em 400.
app.post("/api/ai", express.json(), requireAuth, aiRateLimit, aiHandler);

// Lista de espera — POST /api/waitlist (PÚBLICO, sem login: quem se
// inscreve ainda não tem conta). Rate limit por IP, validação estrita
// com consentimento LGPD obrigatório e escrita só via Admin SDK na
// coleção `waitlist` (cliente negado pelo default-deny das regras).
// Sem credencial do Admin (dev local), devolve 503 gracioso — no
// Cloud Run a credencial vem via ADC. Ver server/waitlist.ts.
//
// Registrada ANTES do express.json() global com parser próprio de
// 2 KB: o payload legítimo tem poucas centenas de bytes, então corpo
// maior é abuso/erro e morre aqui com 413, sem validar nem gravar.
// JSON malformado vira 400 em JSON (não a página HTML de erro padrão).
const waitlistJson = express.json({ limit: "2kb" });
app.options("/api/waitlist", waitlistCors);
app.post(
  "/api/waitlist",
  waitlistCors,
  waitlistRateLimit,
  (req, res, next) => {
    waitlistJson(req, res, (err) => {
      if (err) {
        const tooLarge =
          typeof err === "object" &&
          err !== null &&
          "type" in err &&
          (err as { type?: unknown }).type === "entity.too.large";
        return res.status(tooLarge ? 413 : 400).json({
          error: tooLarge
            ? "Inscrição grande demais — confira os dados e tente novamente."
            : "Envie os dados da inscrição em JSON válido.",
        });
      }
      next();
    });
  },
  waitlistHandler,
);

// Double opt-in da lista de espera: links clicados a partir do e-mail
// (Brevo). Públicos por natureza — a segurança é o token aleatório
// guardado só como hash no documento. Ver server/waitlist.ts.
app.get("/api/waitlist/confirm", waitlistConfirmHandler);
app.get("/api/waitlist/unsubscribe", waitlistUnsubscribeHandler);

app.use(express.json());

// Webhook de pagamento (Hotmart/Kiwify) — entitlements. Sem segredo ou
// sem credencial do Admin responde 503, nunca 200 (a plataforma reenvia).
// Ver server/entitlements.ts e docs/entitlements.md.
app.post("/api/webhooks/:source", webhookHandler);

// Vínculo de compras pendentes no login (só e-mail verificado).
app.post("/api/entitlements/link", requireAuth, async (req: any, res) => {
  const linked = await linkPendingPurchases(req.uid, req.email ?? null, req.emailVerified === true);
  res.json({ ok: true, linked });
});

// Monitoramento de erros do cliente (log estruturado no servidor).
app.post("/api/client-errors", requireAuth, clientErrorRateLimit, clientErrorHandler);

// Preços + indicadores de um ou mais tickers.
// GET /api/market/quotes?symbols=PETR4,VALE3
// Sem teto de 20 no total: a busca vai em lotes sequenciais de 20
// (fetchQuoteBundlesInBatches) cobrindo carteiras de 26+ tickers — o
// antigo slice(0, 20) cortava o resto em silêncio. O limite de sanidade
// abaixo é alto e EXPLÍCITO (400), só contra abuso da cota da brapi.
const MAX_QUOTE_SYMBOLS = 200;
app.get("/api/market/quotes", requireAuth, marketRateLimit, async (req, res) => {
  const symbols = normalizeSymbols(String(req.query.symbols || "").split(","));

  if (symbols.length === 0) {
    return res.status(400).json({ error: "symbols is required (ex.: ?symbols=PETR4,VALE3)" });
  }
  if (symbols.length > MAX_QUOTE_SYMBOLS) {
    return res.status(400).json({
      error: `Máximo de ${MAX_QUOTE_SYMBOLS} tickers por consulta (recebidos ${symbols.length}).`,
    });
  }

  try {
    const quotes = await fetchQuoteBundlesInBatches(symbols);
    res.json(quotes);
  } catch (e) {
    console.error("market/quotes failed:", e);
    res.status(502).json({ error: "Falha ao consultar a brapi.dev" });
  }
});

// Dividendos (pagos + anunciados) de um ticker, já normalizados para o
// formato do app (symbol, amountPerShare, date, dataCom, dataEx, type,
// status PAID/ANNOUNCED).
// GET /api/market/dividends?symbol=PETR4
app.get("/api/market/dividends", requireAuth, marketRateLimit, async (req, res) => {
  const symbol = String(req.query.symbol || "").trim().toUpperCase();
  if (!symbol) {
    return res.status(400).json({ error: "symbol is required" });
  }

  try {
    const { dividends, updatedAt, stale } = await fetchDividendsWithMeta(symbol);
    // Carimbo "atualizado em" + sinal de cache vencido (degradação por cota).
    if (updatedAt) res.setHeader("X-Data-Updated-At", updatedAt);
    res.setHeader("X-Data-Stale", String(stale));
    res.json(dividends);
  } catch (e) {
    console.error("market/dividends failed:", e);
    res.status(502).json({ error: "Falha ao consultar a brapi.dev" });
  }
});

// Benchmark CDI/IPCA (Banco Central SGS 12/433, cache de 24 h no
// servidor; fonte fora do ar degrada com aviso, nunca inventa número).
// GET /api/market/benchmarks?from=YYYY-MM-DD&to=YYYY-MM-DD
app.get("/api/market/benchmarks", requireAuth, marketRateLimit, benchmarksHandler);

// Compatibilidade com a rota antiga de sincronização de dividendos.
app.get("/api/dividends/sync", requireAuth, marketRateLimit, async (req, res) => {
  const symbol = String(req.query.symbol || "").trim().toUpperCase();
  if (!symbol) {
    return res.status(400).json({ error: "Symbol is required" });
  }
  try {
    const { dividends, updatedAt, stale } = await fetchDividendsWithMeta(symbol);
    if (updatedAt) res.setHeader("X-Data-Updated-At", updatedAt);
    res.setHeader("X-Data-Stale", String(stale));
    res.json(dividends);
  } catch (e) {
    console.error("dividends/sync failed:", e);
    res.status(502).json({ error: "Falha ao consultar a brapi.dev" });
  }
});

// Lista de espera (admin) — GET /api/admin/waitlist.
// A coleção `waitlist` é default-deny para o cliente (só o servidor
// escreve/lê via Admin SDK), então o painel admin lê por aqui.
// Autorização: login (requireAuth) + role 'admin' no perfil — a mesma
// definição das regras do Firestore e do App.tsx, lida do documento do
// próprio usuário via REST com o token dele (padrão do isPremiumUser em
// server/auth.ts; o servidor nunca confia num flag vindo do cliente).
// Resposta sem hashes de token: só os campos que o painel exibe.
app.get("/api/admin/waitlist", requireAuth, marketRateLimit, async (req: any, res) => {
  if (!(await isAdminUser(req.uid, req.idToken))) {
    return res.status(403).json({ error: "Acesso restrito ao administrador." });
  }
  const adminApp = getAdminApp();
  if (!adminApp || !(await hasAdminCredential())) {
    return res.status(503).json({
      error: "Lista de espera indisponível no momento (credencial do servidor ausente).",
    });
  }
  try {
    const col = getFirestore(adminApp, firebaseServerConfig.databaseId).collection(
      "waitlist",
    );
    // Total EXATO via count() — antes o total era o tamanho da lista
    // cortada em 1000 e subcontava a partir daí. A lista em si: se cabe
    // no limite, busca tudo sem orderBy (orderBy excluiria documento
    // sem criadoEm); se não cabe, busca os 1000 mais recentes.
    const total = await withTimeout(8000, async () => {
      const agg = await col.count().get();
      return agg.data().count;
    });
    const snap = await withTimeout(8000, () =>
      total > WAITLIST_ADMIN_LIMIT
        ? col.orderBy("criadoEm", "desc").limit(WAITLIST_ADMIN_LIMIT).get()
        : col.get(),
    );
    res.json(
      buildWaitlistAdminResponse(
        total,
        snap.docs.map((doc) => doc.data() as Record<string, unknown>),
        WAITLIST_ADMIN_LIMIT,
      ),
    );
  } catch (e) {
    console.error("admin/waitlist failed:", e instanceof Error ? e.message : "erro");
    res.status(502).json({ error: "Falha ao ler a lista de espera." });
  }
});

  return app;
}

// ---------------------------------------------------------------------------
// Admin: lista de espera
// ---------------------------------------------------------------------------

const WAITLIST_ADMIN_LIMIT = 1000;

/**
 * Resposta do admin da waitlist: `total` é a contagem exata da coleção
 * (count()), `inscritos` é a lista (cortada no limite, mais recentes
 * primeiro; sem criadoEm vai para o fim) e `truncado` avisa o corte.
 */
export function buildWaitlistAdminResponse(
  total: number,
  docs: Array<Record<string, unknown>>,
  limit: number,
): { total: number; truncado: boolean; inscritos: WaitlistEntry[] } {
  const inscritos = docs
    .map((data) => sanitizeWaitlistDoc(data))
    .sort((a, b) => (b.criadoEm ?? "").localeCompare(a.criadoEm ?? ""))
    .slice(0, limit);
  return { total, truncado: total > inscritos.length, inscritos };
}

export interface WaitlistEntry {
  email: string | null;
  status: string;
  interesse: string | null;
  oferta: string | null;
  ativosNaoCobertos: string[];
  origem: string | null;
  criadoEm: string | null;
  atualizadoEm: string | null;
  confirmadoEm: string | null;
}

function timestampToIso(value: unknown): string | null {
  if (value && typeof value === "object") {
    const v = value as { toDate?: unknown; toMillis?: unknown };
    if (typeof v.toDate === "function") {
      const d = (v.toDate as () => Date)();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
    }
    if (typeof v.toMillis === "function") {
      return new Date((v.toMillis as () => number)()).toISOString();
    }
  }
  return typeof value === "string" ? value : null;
}

/**
 * Projeção segura de um documento da waitlist para o painel admin:
 * NUNCA inclui confirmTokenHash/unsubTokenHash nem o id (hash do e-mail).
 */
export function sanitizeWaitlistDoc(data: Record<string, unknown>): WaitlistEntry {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    email: str(data.email),
    status: str(data.status) ?? "novo",
    interesse: str(data.interesse),
    oferta: str(data.oferta),
    ativosNaoCobertos: Array.isArray(data.ativosNaoCobertos)
      ? data.ativosNaoCobertos.filter((v): v is string => typeof v === "string")
      : [],
    origem: str(data.origem),
    criadoEm: timestampToIso(data.criadoEm),
    atualizadoEm: timestampToIso(data.atualizadoEm),
    confirmadoEm: timestampToIso(data.confirmadoEm),
  };
}

/** role == 'admin' no perfil, lido via REST com o token do próprio usuário. */
async function isAdminUser(uid: string, idToken: string): Promise<boolean> {
  const { projectId, databaseId } = firebaseServerConfig;
  if (!projectId || !uid || !idToken) return false;
  try {
    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(uid)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return false;
    const doc = await res.json();
    return doc?.fields?.role?.stringValue === "admin";
  } catch (e) {
    console.error("isAdminUser falhou:", e instanceof Error ? e.message : "erro");
    return false;
  }
}
