/**
 * E-mail transacional via Brevo (plano Free: 300 e-mails/dia, sem cartão).
 *
 * A BREVO_API_KEY fica SÓ no servidor (variável de ambiente) — nunca no
 * bundle do cliente, nunca no repo. Sem chave configurada, sendEmail
 * devolve { ok: false, reason: 'sem-chave' } e quem chama degrada sem
 * quebrar o fluxo (mesmo padrão do /api/ai sem GEMINI_API_KEY).
 *
 * Remetente: BREVO_SENDER_EMAIL (padrão dashfire@gmail.com, o remetente
 * único verificado na conta) e BREVO_SENDER_NAME (padrão "Fluxy").
 * Quando houver domínio próprio, verificar SPF/DKIM/DMARC na Brevo e
 * trocar o remetente — o código não muda.
 *
 * Templates: funções puras que devolvem { subject, html, text } — texto
 * puro sempre junto do HTML (entregabilidade e acessibilidade). Todo
 * e-mail da lista de espera carrega link de descadastro (LGPD, follow-up
 * 4 da validação com o Claude). Nada de promessa de rentabilidade nem
 * recomendação de investimento em e-mail (trava CVM vale aqui também).
 */

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export type SendEmailResult =
  | { ok: true; messageId: string | null }
  | { ok: false; reason: 'sem-chave' | 'brevo-erro' | 'rede'; detail?: string };

const BREVO_API = 'https://api.brevo.com/v3';

function sender(): { email: string; name: string } {
  return {
    email: process.env.BREVO_SENDER_EMAIL || 'dashfire@gmail.com',
    name: process.env.BREVO_SENDER_NAME || 'Fluxy',
  };
}

export function emailConfigured(): boolean {
  return Boolean(process.env.BREVO_API_KEY);
}

/**
 * Envia um e-mail transacional. Nunca lança: falha vira { ok: false }
 * para o chamador decidir (a inscrição na lista, por exemplo, não pode
 * falhar porque o provedor de e-mail caiu — o status fica pendente e a
 * reinscrição reenvia a confirmação).
 */
export async function sendEmail(
  to: string,
  content: EmailContent,
  fetchFn: typeof fetch = fetch,
): Promise<SendEmailResult> {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return { ok: false, reason: 'sem-chave' };

  try {
    const res = await fetchFn(`${BREVO_API}/smtp/email`, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: sender(),
        to: [{ email: to }],
        subject: content.subject,
        htmlContent: content.html,
        textContent: content.text,
      }),
    });
    if (!res.ok) {
      // Sem o corpo inteiro no log (pode ecoar dados); só o status.
      console.error(`email: Brevo respondeu HTTP ${res.status} ao enviar.`);
      return { ok: false, reason: 'brevo-erro', detail: `HTTP ${res.status}` };
    }
    const data = (await res.json().catch(() => null)) as { messageId?: string } | null;
    return { ok: true, messageId: data?.messageId ?? null };
  } catch (e) {
    console.error('email: falha de rede ao enviar:', e instanceof Error ? e.message : 'erro');
    return { ok: false, reason: 'rede' };
  }
}

/** Valida a chave sem enviar e-mail (GET /v3/account). Para smoke test. */
export async function checkBrevoAccount(
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; plan?: string; detail?: string }> {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return { ok: false, detail: 'sem-chave' };
  try {
    const res = await fetchFn(`${BREVO_API}/account`, {
      headers: { 'api-key': apiKey, Accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const data = (await res.json()) as { plan?: Array<{ type?: string }> };
    return { ok: true, plan: data.plan?.[0]?.type };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : 'rede' };
  }
}

// ---------------------------------------------------------------------------
// Templates (puros — testáveis sem rede)
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layout(title: string, bodyHtml: string, unsubscribeUrl?: string): string {
  const unsub = unsubscribeUrl
    ? `<p style="font-size:12px;color:#888">Não quer mais receber e-mails do Fluxy? <a href="${escapeHtml(unsubscribeUrl)}">Descadastrar</a>.</p>`
    : '';
  return `<!doctype html><html lang="pt-BR"><body style="font-family:system-ui,Arial,sans-serif;color:#1a1a1a;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:20px">${escapeHtml(title)}</h1>
${bodyHtml}
<hr style="border:none;border-top:1px solid #e5e5e5;margin:24px 0">
<p style="font-size:12px;color:#888">Fluxy — ferramenta de organização e cálculo da sua carteira. Não é recomendação de investimento nem serviço contábil.</p>
${unsub}
</body></html>`;
}

/** Double opt-in: confirmação da inscrição na lista de espera. */
export function waitlistConfirmEmail(confirmUrl: string, unsubscribeUrl: string): EmailContent {
  const subject = 'Confirme sua inscrição na lista de espera do Fluxy';
  const text = [
    'Olá!',
    '',
    'Você se inscreveu na lista de espera do Fluxy. Para confirmar que este e-mail é seu, abra o link abaixo:',
    '',
    confirmUrl,
    '',
    'O link vale por 7 dias. Se você não fez essa inscrição, ignore este e-mail — nada será enviado de novo.',
    '',
    `Para sair da lista: ${unsubscribeUrl}`,
    '',
    'Fluxy — ferramenta de organização e cálculo da sua carteira. Não é recomendação de investimento nem serviço contábil.',
  ].join('\n');
  const html = layout(
    'Confirme sua inscrição',
    `<p>Você se inscreveu na lista de espera do <strong>Fluxy</strong>. Para confirmar que este e-mail é seu, toque no botão abaixo:</p>
<p><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">Confirmar inscrição</a></p>
<p style="font-size:13px;color:#555">O link vale por 7 dias. Se você não fez essa inscrição, ignore este e-mail — nada será enviado de novo.</p>`,
    unsubscribeUrl,
  );
  return { subject, html, text };
}

/** Boas-vindas após o double opt-in confirmado. */
export function waitlistWelcomeEmail(unsubscribeUrl: string): EmailContent {
  const subject = 'Inscrição confirmada — bem-vindo(a) à lista do Fluxy';
  const text = [
    'Inscrição confirmada!',
    '',
    'Você está na lista de espera do Fluxy: a carteira conferida com o extrato oficial da B3, sem senha e sem robô — cada número com origem.',
    '',
    'Quando o beta fechado abrir, você recebe o convite neste e-mail. Sem spam: só aviso de lançamento e do beta.',
    '',
    `Para sair da lista: ${unsubscribeUrl}`,
  ].join('\n');
  const html = layout(
    'Inscrição confirmada!',
    `<p>Você está na lista de espera do <strong>Fluxy</strong>: a carteira conferida com o extrato oficial da B3, sem senha e sem robô — cada número com origem.</p>
<p>Quando o beta fechado abrir, você recebe o convite neste e-mail. Sem spam: só aviso de lançamento e do beta.</p>`,
    unsubscribeUrl,
  );
  return { subject, html, text };
}

/** Boas-vindas ao app (primeiro login) — estrutura pronta p/ o beta. */
export function appWelcomeEmail(): EmailContent {
  const subject = 'Bem-vindo(a) ao Fluxy';
  const text = [
    'Bem-vindo(a) ao Fluxy!',
    '',
    'Primeiro passo: importe o extrato oficial da B3 (Área do Investidor → Extratos) na tela Importar/Exportar e confira sua carteira contra a posição oficial.',
    '',
    'Sem senha da B3, sem robô: você baixa o arquivo e o Fluxy confere cada número.',
  ].join('\n');
  const html = layout(
    'Bem-vindo(a) ao Fluxy!',
    `<p>Primeiro passo: importe o extrato oficial da B3 (Área do Investidor → Extratos) na tela <strong>Importar/Exportar</strong> e confira sua carteira contra a posição oficial.</p>
<p>Sem senha da B3, sem robô: você baixa o arquivo e o Fluxy confere cada número.</p>`,
  );
  return { subject, html, text };
}

/**
 * Resumo mensal por e-mail — estrutura pronta. O texto do resumo vem do
 * núcleo ancorado em fatos (src/lib/ledger/monthlySummary.ts): a IA só
 * redige, nunca calcula. Quem chama passa o texto já pós-checado (CVM).
 */
export function monthlySummaryEmail(monthLabel: string, summaryText: string): EmailContent {
  const subject = `Seu resumo do Fluxy — ${monthLabel}`;
  const paragraphs = summaryText
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  const text = [`Resumo de ${monthLabel}`, '', summaryText].join('\n');
  const html = layout(`Seu resumo — ${monthLabel}`, paragraphs);
  return { subject, html, text };
}
