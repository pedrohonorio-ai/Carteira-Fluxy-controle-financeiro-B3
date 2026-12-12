/**
 * Entitlements em código — implementação do desenho de docs/entitlements.md
 * (follow-up 3 do Claude): a fonte de verdade é o registro de compras
 * (`purchases/{source}:{transactionId}:{eventType}`, id determinístico =
 * idempotência); `entitlements/{uid}` é visão derivada recalculada a cada
 * evento; compra sem conta fica em `pendingPurchases/{email}` e só vincula
 * no login com e-mail VERIFICADO.
 *
 * Webhook (POST /api/webhooks/:source, source = hotmart|kiwify):
 * - Sem segredo configurado (WEBHOOK_SECRET_HOTMART / _KIWIFY) ou sem
 *   credencial do Admin: responde 503 — NUNCA 200 (follow-up 4: 200 sem
 *   processar faz a plataforma não reenviar e a compra se perde).
 * - Autenticação: header `x-fluxy-webhook-secret` comparado em tempo
 *   constante. (Hotmart usa token próprio no payload/header conforme a
 *   versão; quando a conta existir, adaptar a extração do segredo aqui —
 *   a comparação continua em tempo constante.)
 * - Payload mínimo aceito (normalizado): { transactionId, eventType:
 *   'approved'|'refunded'|'chargeback', product, amount, currency?,
 *   buyerEmail, aiQuotaMonthly?, expiresAt? }. O mapeamento do payload
 *   real de cada plataforma entra quando a conta existir; o núcleo
 *   (idempotência, recálculo, pendência) já é o definitivo.
 *
 * Leitura dupla no /api/ai: entitlement ativo OU flag legado do perfil,
 * com log quando o acesso vem só do legado (migração em 3 passos do doc).
 */

import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { firebaseServerConfig, getAdminApp } from './auth';
import { hasAdminCredential } from './adminCredential';

export type Product = 'founder-lifetime' | 'annual' | 'monthly';
export type PurchaseStatus = 'active' | 'refunded' | 'chargeback';

export interface PurchaseRecord {
  id: string;
  source: string;
  sourceRef: string;
  eventType: 'approved' | 'refunded' | 'chargeback';
  product: Product;
  amount: number;
  currency: string;
  status: PurchaseStatus;
  grants: { premium: boolean; aiQuotaMonthly: number; expiresAt: string | null };
  buyerEmail: string;
  uid: string | null;
  createdAt?: unknown;
}

export interface EntitlementView {
  product: Product | 'free';
  status: 'active' | 'inactive';
  source: string;
  sourceRef: string;
  grantedAt: unknown;
  expiresAt: string | null;
  aiQuotaMonthly: number;
  purchaseIds: string[];
}

const PRECEDENCE: Record<Product, number> = {
  'founder-lifetime': 3,
  annual: 2,
  monthly: 1,
};

/**
 * Recálculo puro da visão derivada a partir das compras ATIVAS do usuário.
 * Vitalício vence anual, que vence mensal. Reembolsar a compra A não
 * derruba a B. Compra expirada (expiresAt no passado) não sustenta direito.
 */
export function deriveEntitlement(
  purchases: PurchaseRecord[],
  now: Date = new Date(),
): EntitlementView {
  const active = purchases.filter(
    (p) =>
      p.status === 'active' &&
      p.eventType === 'approved' &&
      // Vitalício fundador NÃO expira: se a plataforma mandar um
      // expiresAt para ele, ignorar (senão o "vitalício" morria na data).
      (p.product === 'founder-lifetime' ||
        !p.grants.expiresAt ||
        new Date(p.grants.expiresAt) > now),
  );
  if (active.length === 0) {
    return {
      product: 'free',
      status: 'inactive',
      source: 'none',
      sourceRef: 'none',
      grantedAt: null,
      expiresAt: null,
      aiQuotaMonthly: 0,
      purchaseIds: [],
    };
  }
  const winner = [...active].sort(
    (a, b) => PRECEDENCE[b.product] - PRECEDENCE[a.product],
  )[0]!;
  return {
    product: winner.product,
    status: 'active',
    source: winner.source,
    sourceRef: winner.sourceRef,
    grantedAt: winner.createdAt ?? null,
    expiresAt: winner.product === 'founder-lifetime' ? null : winner.grants.expiresAt,
    aiQuotaMonthly: winner.grants.aiQuotaMonthly,
    purchaseIds: active.map((p) => p.id),
  };
}

/**
 * Status de um 'approved' quando reembolso/chargeback da MESMA transação
 * já chegou antes (webhooks fora de ordem): a compra nasce derrubada,
 * não ativa — senão o reembolso prévio era ignorado e o acesso voltava.
 */
export function approvedStatusAfter(existingEventTypes: string[]): PurchaseStatus {
  if (existingEventTypes.includes('chargeback')) return 'chargeback';
  if (existingEventTypes.includes('refunded')) return 'refunded';
  return 'active';
}

export function purchaseId(source: string, transactionId: string, eventType: string): string {
  return `${source}:${transactionId}:${eventType}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Comparação em tempo constante (segredos de tamanhos diferentes = false). */
export function secretMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const PRODUCTS: Product[] = ['founder-lifetime', 'annual', 'monthly'];
const EVENT_TYPES = ['approved', 'refunded', 'chargeback'] as const;

export interface WebhookInput {
  transactionId: string;
  eventType: (typeof EVENT_TYPES)[number];
  product: Product;
  amount: number;
  currency: string;
  buyerEmail: string;
  aiQuotaMonthly: number;
  expiresAt: string | null;
}

export function validateWebhookPayload(body: unknown): { input: WebhookInput } | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'payload inválido' };
  const b = body as Record<string, unknown>;
  const transactionId = typeof b.transactionId === 'string' ? b.transactionId.trim() : '';
  if (!transactionId || transactionId.length > 120) return { error: 'transactionId inválido' };
  if (!EVENT_TYPES.includes(b.eventType as (typeof EVENT_TYPES)[number])) {
    return { error: 'eventType inválido' };
  }
  if (!PRODUCTS.includes(b.product as Product)) return { error: 'product inválido' };
  const amount = typeof b.amount === 'number' && Number.isFinite(b.amount) ? b.amount : NaN;
  if (Number.isNaN(amount) || amount < 0) return { error: 'amount inválido' };
  const buyerEmail = typeof b.buyerEmail === 'string' ? normalizeEmail(b.buyerEmail) : '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(buyerEmail)) return { error: 'buyerEmail inválido' };
  const aiQuotaMonthly =
    typeof b.aiQuotaMonthly === 'number' && Number.isFinite(b.aiQuotaMonthly) && b.aiQuotaMonthly >= 0
      ? Math.floor(b.aiQuotaMonthly)
      : 30;
  const expiresAt =
    b.product === 'founder-lifetime'
      ? null // vitalício não expira, mesmo se a plataforma mandar data
      : typeof b.expiresAt === 'string' && !Number.isNaN(Date.parse(b.expiresAt))
        ? new Date(b.expiresAt).toISOString()
        : null;
  return {
    input: {
      transactionId,
      eventType: b.eventType as WebhookInput['eventType'],
      product: b.product as Product,
      amount,
      currency: typeof b.currency === 'string' ? b.currency.slice(0, 3).toUpperCase() : 'BRL',
      buyerEmail,
      aiQuotaMonthly,
      expiresAt,
    },
  };
}

function db(): Firestore | null {
  const app = getAdminApp();
  return app ? getFirestore(app, firebaseServerConfig.databaseId) : null;
}

/** Recalcula e grava entitlements/{uid} a partir das compras do usuário. */
async function recalcEntitlement(firestore: Firestore, uid: string, updatedBy: string): Promise<void> {
  const snap = await firestore.collection('purchases').where('uid', '==', uid).get();
  const purchases = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PurchaseRecord, 'id'>) }));
  const view = deriveEntitlement(purchases);
  const ref = firestore.collection('entitlements').doc(uid);
  const prev = await ref.get();
  const prevData = prev.exists ? (prev.data() as Record<string, unknown>) : {};
  await ref.set({
    ...view,
    grantedAt: view.grantedAt ?? FieldValue.serverTimestamp(),
    // Cota de IA: consumo preservado no recálculo (reembolso de uma compra
    // não zera o consumo da outra) — docs/entitlements.md.
    aiUsedThisPeriod: typeof prevData.aiUsedThisPeriod === 'number' ? prevData.aiUsedThisPeriod : 0,
    aiPeriodStart: prevData.aiPeriodStart ?? FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy,
  });
}

/**
 * POST /api/webhooks/:source — ver cabeçalho. Sem segredo/credencial: 503.
 */
export async function webhookHandler(req: Request, res: Response) {
  const source = String(req.params.source || '').toLowerCase();
  if (source !== 'hotmart' && source !== 'kiwify') {
    return res.status(404).json({ error: 'fonte desconhecida' });
  }
  const secret = process.env[`WEBHOOK_SECRET_${source.toUpperCase()}`];
  if (!secret) {
    // 5xx de propósito: a plataforma reenvia quando o segredo existir.
    console.error(`webhook ${source}: segredo não configurado — 503 (não processado).`);
    return res.status(503).json({ error: 'webhook não configurado' });
  }
  const provided = req.headers['x-fluxy-webhook-secret'];
  if (!secretMatches(typeof provided === 'string' ? provided : undefined, secret)) {
    return res.status(401).json({ error: 'assinatura inválida' });
  }
  const validated = validateWebhookPayload(req.body);
  if ('error' in validated) return res.status(400).json({ error: validated.error });
  const input = validated.input;

  const firestore = db();
  if (!firestore || !(await hasAdminCredential())) {
    console.error(`webhook ${source}: sem credencial do Admin — 503 (não processado).`);
    return res.status(503).json({ error: 'indisponível' });
  }

  const id = purchaseId(source, input.transactionId, input.eventType);
  try {
    const ref = firestore.collection('purchases').doc(id);
    const existing = await ref.get();
    if (existing.exists) {
      // Reenvio da plataforma: idempotente, não reaplica.
      return res.json({ ok: true, duplicated: true });
    }
    let status: PurchaseStatus = input.eventType === 'approved' ? 'active' : input.eventType;
    if (input.eventType === 'approved') {
      const [refundedDoc, chargebackDoc] = await Promise.all([
        firestore.collection('purchases').doc(purchaseId(source, input.transactionId, 'refunded')).get(),
        firestore.collection('purchases').doc(purchaseId(source, input.transactionId, 'chargeback')).get(),
      ]);
      const prior: string[] = [];
      if (refundedDoc.exists) prior.push('refunded');
      if (chargebackDoc.exists) prior.push('chargeback');
      status = approvedStatusAfter(prior);
    }
    await ref.set({
      source,
      sourceRef: input.transactionId,
      eventType: input.eventType,
      product: input.product,
      amount: input.amount,
      currency: input.currency,
      status,
      grants: {
        premium: input.eventType === 'approved' && status === 'active',
        aiQuotaMonthly: input.aiQuotaMonthly,
        expiresAt: input.expiresAt,
      },
      buyerEmail: input.buyerEmail,
      uid: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (input.eventType !== 'approved') {
      // Reembolso/chargeback derruba a compra original aprovada.
      const approvedRef = firestore
        .collection('purchases')
        .doc(purchaseId(source, input.transactionId, 'approved'));
      const approved = await approvedRef.get();
      if (approved.exists) {
        await approvedRef.update({ status, updatedAt: FieldValue.serverTimestamp() });
        const uid = (approved.data() as PurchaseRecord).uid;
        if (uid) await recalcEntitlement(firestore, uid, `webhook:${source}`);
      }
    } else if (status !== 'active') {
      // Approved que chegou depois do reembolso/chargeback: registrado
      // já derrubado, sem pendência de vínculo.
      console.warn(`webhook ${source}: approved após ${status} — compra registrada sem direito.`);
    } else {
      // Compra nova sem uid: pendente até o login com e-mail verificado.
      const pendingRef = firestore.collection('pendingPurchases').doc(input.buyerEmail);
      await firestore.runTransaction(async (tx) => {
        const pending = await tx.get(pendingRef);
        const ids: string[] = pending.exists
          ? ((pending.data()?.purchaseIds as string[]) ?? [])
          : [];
        if (!ids.includes(id)) ids.push(id);
        tx.set(
          pendingRef,
          {
            email: input.buyerEmail,
            purchaseIds: ids,
            createdAt: pending.exists ? pending.data()?.createdAt : FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
      });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error(`webhook ${source}: processamento falhou:`, e instanceof Error ? e.message : 'erro');
    return res.status(503).json({ error: 'falha ao processar — reenvie' });
  }
}

/**
 * Vínculo no login: só com e-mail verificado (senão qualquer um se cadastra
 * com o e-mail de outra pessoa e herda o acesso). Chamado por endpoint
 * autenticado; devolve quantas compras foram vinculadas.
 */
export async function linkPendingPurchases(
  uid: string,
  email: string | null,
  emailVerified: boolean,
): Promise<number> {
  if (!email || !emailVerified) return 0;
  const firestore = db();
  if (!firestore || !(await hasAdminCredential())) return 0;
  const normalized = normalizeEmail(email);
  const pendingRef = firestore.collection('pendingPurchases').doc(normalized);
  const pending = await pendingRef.get();
  if (!pending.exists) return 0;
  const ids = (pending.data()?.purchaseIds as string[]) ?? [];
  let linked = 0;
  for (const id of ids) {
    const ref = firestore.collection('purchases').doc(id);
    const snap = await ref.get();
    if (snap.exists && !(snap.data() as PurchaseRecord).uid) {
      await ref.update({ uid, updatedAt: FieldValue.serverTimestamp() });
      linked++;
    }
  }
  await pendingRef.delete();
  if (linked > 0) await recalcEntitlement(firestore, uid, 'login-link');
  return linked;
}

/**
 * Leitura do direito novo (visão derivada). Sem credencial/doc: false —
 * o chamador faz a leitura dupla com o flag legado.
 */
export async function hasActiveEntitlement(uid: string): Promise<boolean> {
  const firestore = db();
  if (!firestore || !(await hasAdminCredential())) return false;
  try {
    const snap = await firestore.collection('entitlements').doc(uid).get();
    if (!snap.exists) return false;
    const data = snap.data() as EntitlementView;
    if (data.status !== 'active') return false;
    if (data.product === 'founder-lifetime') return true; // vitalício não expira
    return !data.expiresAt || new Date(data.expiresAt) > new Date();
  } catch {
    return false;
  }
}
