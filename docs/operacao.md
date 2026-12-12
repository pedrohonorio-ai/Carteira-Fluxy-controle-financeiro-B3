# Fluxy — operação (e-mail, webhook, monitoramento, backup)

## E-mail transacional (Brevo)

- Conta gratuita (300 e-mails/dia), remetente único verificado.
  `BREVO_API_KEY` só no servidor. Sem chave, os envios degradam sem
  quebrar o fluxo (inscrição fica pendente; reinscrição reenvia).
- Double opt-in da lista de espera: `POST /api/waitlist` grava
  `pendente-confirmacao` e envia o link; `GET /api/waitlist/confirm`
  confirma (token com hash no documento, validade 7 dias) e manda as
  boas-vindas; `GET /api/waitlist/unsubscribe` descadastra e apaga o
  e-mail do documento. Reenvio com cooldown de 10 min por e-mail.
- Definir `PUBLIC_BASE_URL` em produção (links dos e-mails).
- Antes de divulgar a lista: domínio próprio + SPF/DKIM/DMARC na Brevo
  (remetente Gmail tem entregabilidade fraca em volume).

## Webhook de pagamento / entitlements

- `POST /api/webhooks/hotmart|kiwify`, header `x-fluxy-webhook-secret`
  = `WEBHOOK_SECRET_HOTMART|KIWIFY`. Sem segredo ou sem credencial do
  Admin: **503** (a plataforma reenvia; 200 sem processar perde a compra).
- Payload normalizado mínimo (ver `server/entitlements.ts`); o mapeamento
  do payload real entra quando a conta da plataforma existir.
- `POST /api/entitlements/link` (login) vincula compras pendentes só com
  e-mail verificado. `/api/ai` faz leitura dupla (entitlement OU flag
  legado, com log). Desenho completo: `docs/entitlements.md`.

## Monitoramento de erros

- Cliente reporta para `POST /api/client-errors` (login + rate limit);
  servidor registra JSON numa linha no stdout (coletado pelo host).
  Sem serviço externo por enquanto; trocar o destino quando houver volume.

## Backup do Firestore

- `node scripts/backup-firestore.mjs [pasta]` — exporta coleções e
  subcoleções conhecidas para JSON 600 em `backups/` (fora do repo).
  Precisa de credencial do Admin (ADC no Cloud Run ou
  `GOOGLE_APPLICATION_CREDENTIALS`). Rodar antes do primeiro usuário real
  e em rotina (ex.: semanal) quando houver usuários.
- Restauração é operação destrutiva: só com decisão explícita.

## Variáveis de ambiente (servidor)

Ver `.env.example`. Chaves nunca no repo nem no bundle do cliente.
