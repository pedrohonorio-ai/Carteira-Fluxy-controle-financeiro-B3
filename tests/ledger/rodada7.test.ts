/**
 * Rodada 7 (implementação total): Brevo/double opt-in, entitlements,
 * monitoramento — núcleos puros, sem rede e sem Firestore.
 */
import { describe, expect, it } from 'vitest';
import {
  monthlySummaryEmail,
  sendEmail,
  waitlistConfirmEmail,
  waitlistWelcomeEmail,
} from '../../server/email';
import {
  hashToken,
  newToken,
  shouldSendConfirmation,
  tokenMatches,
} from '../../server/waitlist';
import {
  deriveEntitlement,
  purchaseId,
  secretMatches,
  validateWebhookPayload,
  type PurchaseRecord,
} from '../../server/entitlements';
import { sanitizeClientError } from '../../server/monitoring';

describe('e-mail Brevo (templates puros)', () => {
  it('confirmação traz link, validade e descadastro; HTML e texto', () => {
    const mail = waitlistConfirmEmail('https://x/confirm?t=1', 'https://x/unsub?t=2');
    expect(mail.subject).toContain('Confirme');
    expect(mail.text).toContain('https://x/confirm?t=1');
    expect(mail.text).toContain('https://x/unsub?t=2');
    expect(mail.html).toContain('Confirmar inscrição');
    expect(mail.html).toContain('Descadastrar');
  });

  it('boas-vindas e resumo mensal escapam HTML do conteúdo', () => {
    expect(waitlistWelcomeEmail('https://x/u').text).toContain('confirmada');
    const resumo = monthlySummaryEmail('dezembro/2026', 'Texto <script>alert(1)</script>');
    expect(resumo.html).not.toContain('<script>');
    expect(resumo.subject).toContain('dezembro/2026');
  });

  it('sem BREVO_API_KEY, sendEmail degrada sem lançar', async () => {
    const prev = process.env.BREVO_API_KEY;
    delete process.env.BREVO_API_KEY;
    try {
      const r = await sendEmail('a@b.com', waitlistWelcomeEmail('https://x/u'));
      expect(r).toEqual({ ok: false, reason: 'sem-chave' });
    } finally {
      if (prev !== undefined) process.env.BREVO_API_KEY = prev;
    }
  });

  it('sendEmail monta o payload Brevo com remetente e chave no header', async () => {
    const prev = process.env.BREVO_API_KEY;
    process.env.BREVO_API_KEY = 'chave-de-teste';
    let seen: { url: string; init: RequestInit } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return { ok: true, json: async () => ({ messageId: 'm1' }) } as Response;
    }) as typeof fetch;
    try {
      const r = await sendEmail('a@b.com', waitlistWelcomeEmail('https://x/u'), fakeFetch);
      expect(r).toEqual({ ok: true, messageId: 'm1' });
      expect(seen!.url).toContain('api.brevo.com/v3/smtp/email');
      const headers = seen!.init.headers as Record<string, string>;
      expect(headers['api-key']).toBe('chave-de-teste');
      const body = JSON.parse(seen!.init.body as string);
      expect(body.to).toEqual([{ email: 'a@b.com' }]);
      expect(body.sender.email).toBeTruthy();
    } finally {
      if (prev === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = prev;
    }
  });
});

describe('double opt-in (tokens e reenvio)', () => {
  it('token só confere com o próprio hash', () => {
    const { token, tokenHash } = newToken();
    expect(tokenMatches(token, tokenHash)).toBe(true);
    expect(tokenMatches(token + 'x', tokenHash)).toBe(false);
    expect(tokenMatches('', tokenHash)).toBe(false);
    expect(tokenMatches(token, undefined)).toBe(false);
    expect(hashToken(token)).toBe(tokenHash);
    expect(tokenHash).not.toContain(token);
  });

  it('reenvio: pendente/descadastrado-reinscrito sim (com cooldown), confirmado/convidado não', () => {
    const now = 1_000_000_000;
    expect(shouldSendConfirmation(undefined, null, now)).toBe(true);
    expect(shouldSendConfirmation('pendente-confirmacao', null, now)).toBe(true);
    expect(shouldSendConfirmation('novo', null, now)).toBe(true); // legado
    expect(shouldSendConfirmation('pendente-confirmacao', now - 60_000, now)).toBe(false);
    expect(shouldSendConfirmation('pendente-confirmacao', now - 11 * 60_000, now)).toBe(true);
    expect(shouldSendConfirmation('confirmado', null, now)).toBe(false);
    expect(shouldSendConfirmation('convidado', null, now)).toBe(false);
    expect(shouldSendConfirmation('descadastrado', null, now)).toBe(true); // reinscrição c/ novo consentimento
  });
});

function purchase(partial: Partial<PurchaseRecord>): PurchaseRecord {
  return {
    id: 'hotmart:T1:approved',
    source: 'hotmart',
    sourceRef: 'T1',
    eventType: 'approved',
    product: 'annual',
    amount: 147,
    currency: 'BRL',
    status: 'active',
    grants: { premium: true, aiQuotaMonthly: 30, expiresAt: null },
    buyerEmail: 'a@b.com',
    uid: 'u1',
    ...partial,
  };
}

describe('entitlements (recálculo puro)', () => {
  it('sem compra ativa = free/inactive', () => {
    expect(deriveEntitlement([]).product).toBe('free');
    expect(deriveEntitlement([purchase({ status: 'refunded' })]).status).toBe('inactive');
  });

  it('vitalício vence anual; reembolsar o vitalício mantém o anual', () => {
    const annual = purchase({ id: 'hotmart:T1:approved', product: 'annual' });
    const lifetime = purchase({
      id: 'hotmart:T2:approved',
      sourceRef: 'T2',
      product: 'founder-lifetime',
      grants: { premium: true, aiQuotaMonthly: 30, expiresAt: null },
    });
    expect(deriveEntitlement([annual, lifetime]).product).toBe('founder-lifetime');
    const refunded = { ...lifetime, status: 'refunded' as const };
    const view = deriveEntitlement([annual, refunded]);
    expect(view.product).toBe('annual');
    expect(view.purchaseIds).toEqual(['hotmart:T1:approved']);
  });

  it('compra expirada não sustenta direito', () => {
    const expired = purchase({
      grants: { premium: true, aiQuotaMonthly: 30, expiresAt: '2020-01-01T00:00:00.000Z' },
    });
    expect(deriveEntitlement([expired], new Date('2026-12-11')).product).toBe('free');
  });

  it('id determinístico e segredo em tempo constante', () => {
    expect(purchaseId('hotmart', 'HP1', 'approved')).toBe('hotmart:HP1:approved');
    expect(secretMatches('abc', 'abc')).toBe(true);
    expect(secretMatches('abc', 'abd')).toBe(false);
    expect(secretMatches('abc', 'abcd')).toBe(false);
    expect(secretMatches(undefined, 'abc')).toBe(false);
    expect(secretMatches('abc', undefined)).toBe(false);
  });

  it('payload do webhook: válido normaliza, inválido rejeita', () => {
    const ok = validateWebhookPayload({
      transactionId: 'HP1',
      eventType: 'approved',
      product: 'founder-lifetime',
      amount: 97,
      buyerEmail: '  A@B.com ',
    });
    expect('input' in ok && ok.input.buyerEmail).toBe('a@b.com');
    expect('error' in validateWebhookPayload({ transactionId: 'HP1' })).toBe(true);
    expect(
      'error' in
        validateWebhookPayload({
          transactionId: 'HP1',
          eventType: 'approved',
          product: 'qualquer',
          amount: 1,
          buyerEmail: 'a@b.com',
        }),
    ).toBe(true);
  });
});

describe('monitoramento (sanitização)', () => {
  it('trunca, remove controle e exige mensagem', () => {
    const r = sanitizeClientError({ message: 'boom\nlinha2', stack: 'x'.repeat(5000), url: '/app' });
    expect(r?.message).toBe('boom linha2');
    expect(r?.stack.length).toBe(2000);
    expect(sanitizeClientError({})).toBeNull();
    expect(sanitizeClientError(null)).toBeNull();
  });
});
