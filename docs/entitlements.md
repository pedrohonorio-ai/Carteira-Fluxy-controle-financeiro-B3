# Entitlements do Fluxy — desenho das coleções (revisado)

**Status:** desenho revisado (follow-up 3 do Claude, 23:17), NÃO implementado.
O premium hoje é o flag booleano `premium` no perfil do usuário
(`users/{uid}.premium`), lido pelo servidor em `server/ai.ts` (via REST com
o token do usuário). Este documento descreve para onde migrar quando a
liberação do premium for automatizada por webhook (Hotmart/Kiwify).

**Mudança central em relação ao desenho anterior:** um documento por usuário
só aguenta o caso simples. Para reembolso, upgrade e coexistência de compras,
a **fonte de verdade é o registro de compras**; `entitlements/{uid}` vira
uma **visão derivada**, recalculada a cada evento. Reembolsar a compra A não
derruba a compra B; quem tinha anual e comprou vitalício (ou vice-versa)
fica correto sem lógica especial.

## Por que trocar o flag no perfil

- O flag no perfil é legível e (mesmo com as regras corrigidas na Etapa 3)
  vive no mesmo documento que o cliente lê e atualiza (displayName etc.).
  Cada campo novo de direito no perfil é um campo novo para proteger.
- Webhook de pagamento precisa escrever o direito com credencial de
  servidor. Escrever no perfil do usuário mistura "dado do usuário" com
  "direito comprado" e não deixa trilha de auditoria (quem concedeu, qual
  pedido, qual evento).
- O lote fundador vitalício tem cota mensal de IA e pacotes avulsos de
  créditos — isso é estado de entitlement, não de perfil.

## Modelo de dados

### `purchases/{purchaseId}` — fonte de verdade (um doc por compra/evento)

O `purchaseId` é **determinístico**: `<source>:<transactionId>:<eventType>`
(ex.: `hotmart:HP123456:approved`, `hotmart:HP123456:refunded`). O mesmo
evento reenviado pela plataforma cai no mesmo documento — idempotência sem
consulta prévia.

| Campo | Tipo | Descrição |
|---|---|---|
| `source` | string | `hotmart` \| `kiwify` \| `manual` \| `migration` |
| `sourceRef` | string | id da transação na plataforma |
| `eventType` | string | `approved` \| `refunded` \| `chargeback` |
| `product` | string | `founder-lifetime` \| `annual` \| `monthly` (futuro) |
| `amount` | number | valor pago (fixar uma unidade — reais ou centavos — na implementação; o webhook grava e o evento registra o mesmo) |
| `currency` | string | `BRL` |
| `status` | string | `active` \| `refunded` \| `chargeback` |
| `grants` | map | o que a compra concede: `{ premium: true, aiQuotaMonthly: 30, expiresAt: <timestamp \| null> }` (null = vitalício) |
| `buyerEmail` | string | e-mail do comprador, normalizado (lowercase + trim) |
| `uid` | string \| null | uid do Firebase; null até a compra ser vinculada no login (ver abaixo) |
| `createdAt` | timestamp | quando o evento foi processado |
| `updatedAt` | timestamp | última alteração |

### `pendingPurchases/{email}` — compras aguardando vínculo

O evento do webhook chega com **e-mail, não com uid**. Enquanto a compra
não estiver vinculada a um usuário, ela fica registrada aqui para a busca no
login ser um `get` direto pelo e-mail normalizado (sem query varrendo
`purchases`).

| Campo | Tipo | Descrição |
|---|---|---|
| `email` | string | e-mail normalizado (o próprio id do doc) |
| `purchaseIds` | string[] | ids de `purchases` aguardando vínculo |
| `createdAt` | timestamp | primeira compra pendente |
| `updatedAt` | timestamp | última alteração |

### `entitlements/{uid}` — visão derivada (um doc por usuário)

Recalculada a cada evento, **numa transação**, a partir das compras ativas
(`status == 'active'`) do usuário. Precedência: **vitalício vence anual,
que vence mensal, que vence gratuito**. O documento é um cache recalculável:
pode ser apagado e reconstruído a partir de `purchases` sem perda.

| Campo | Tipo | Descrição |
|---|---|---|
| `product` | string | `free` \| `founder-lifetime` \| `annual` \| `monthly` |
| `status` | string | `active` \| `inactive` (sem nenhuma compra ativa sustentando o direito) |
| `source` | string | fonte da compra vencedora (`hotmart` \| `kiwify` \| `manual` \| `migration` \| `none`) |
| `sourceRef` | string | id da transação da compra vencedora (`none` quando `free`) |
| `grantedAt` | timestamp | quando o direito atual foi concedido |
| `expiresAt` | timestamp \| null | null = vitalício ("enquanto o serviço existir", ver termos) |
| `aiQuotaMonthly` | number | consultas de IA incluídas por mês (ex.: 30 no lote fundador; 0 no gratuito) |
| `aiUsedThisPeriod` | number | consultas consumidas no período atual |
| `aiPeriodStart` | timestamp | início do período de cota (reseta mensalmente) |
| `purchaseIds` | string[] | compras ativas que sustentam o direito (auditoria da derivação) |
| `updatedAt` | timestamp | última alteração |
| `updatedBy` | string | `webhook:hotmart` \| `webhook:kiwify` \| `admin:<uid>` \| `migration` |

### `entitlements/{uid}/events/{eventId}` — trilha imutável

Um doc por evento processado, com o **mesmo id determinístico da compra**
(`<source>:<transactionId>:<eventType>`) como `eventId` — segunda camada de
idempotência (o webhook pode checar o evento antes de tocar na compra).

| Campo | Tipo | Descrição |
|---|---|---|
| `type` | string | `granted` \| `renewed` \| `revoked` \| `refunded` \| `expired` |
| `product` | string | produto do evento |
| `source` | string | `hotmart` \| `kiwify` \| `manual` |
| `sourceRef` | string | id do pedido |
| `payload` | map | snapshot mínimo do webhook (valor, moeda, data) — sem dados de cartão |
| `createdAt` | timestamp | quando o evento foi processado |

## Recálculo (a lógica que o webhook e o vínculo usam)

```
comprasAtivas = purchases onde uid == <uid> e status == 'active'
vencedora = maior precedência (founder-lifetime=3, annual=2, monthly=1)
se vencedora existe:
  entitlement = { product: vencedora.product, status: 'active',
    source: vencedora.source, sourceRef: vencedora.sourceRef,
    grantedAt: vencedora.createdAt, expiresAt: vencedora.grants.expiresAt,
    aiQuotaMonthly: vencedora.grants.aiQuotaMonthly,
    aiUsedThisPeriod: <preservado do entitlement anterior>,
    aiPeriodStart: <preservado ou agora, se o período virou>,
    purchaseIds: ids das compras ativas }
senão:
  entitlement = { product: 'free', status: 'inactive', source: 'none',
    sourceRef: 'none', aiQuotaMonthly: 0, purchaseIds: [] }
```

Tudo numa única transação do Firestore (ler compras ativas → escrever
`entitlements/{uid}` → escrever o evento). O `aiUsedThisPeriod` é preservado
no recálculo para o reembolso de uma compra não zerar o consumo da outra.

## Regras do Firestore

```js
match /purchases/{purchaseId} {
  // Só o servidor (Admin SDK) lê e escreve. O Admin SDK ignora as regras.
  allow read, write: if false;
}

match /pendingPurchases/{email} {
  // Só o servidor. O e-mail aqui é dado sensível (revela quem comprou e
  // ainda não vinculou) — nem o dono lê pelo cliente.
  allow read, write: if false;
}

match /entitlements/{uid} {
  // O cliente LÊ o próprio doc (para exibir o plano) e mais nada.
  allow get: if isOwner(uid) || isAdmin();
  allow list: if isAdmin();
  allow create, update, delete: if false;

  match /events/{eventId} {
    allow read, write: if false;
  }
}
```

Casos de teste de emulador em `tests/firestore.rules.test.ts` (bloco
"compras e entitlements"): cliente não lê/cria/atualiza `purchases` nem
`pendingPurchases`; cliente lê o próprio `entitlements/{uid}`, não lê o de
outro, não lista, não escreve; cliente não lê `events`; admin lê (mas não
escreve pelo cliente — escrita é só via Admin SDK / Console).

## Fluxo do webhook (Hotmart/Kiwify)

```
Plataforma --POST /api/webhooks/hotmart--> servidor
  1. Verificar a assinatura (HMAC com o segredo da plataforma, em
     variável de ambiente — nunca no repo).
  2. Id do evento: purchaseId = <source>:<transactionId>:<eventType>.
     Se o doc já existe em purchases/{purchaseId}, responder 200 sem
     reaplicar (webhooks são reenviados).
  3. Em transação: criar/atualizar purchases/{purchaseId} (status conforme
     o evento) + gravar entitlements/{uid}/events/{purchaseId} +
     recalcular entitlements/{uid}. Se o uid ainda não é conhecido
     (compra sem conta), gravar purchases/{purchaseId} com uid null e
     pendingPurchases/{email normalizado} com o id na lista.
  4. Responder 200 rápido (a plataforma reenvia se demorar).
  5. Reembolso/chargeback: novo evento (purchaseId com :refunded ou
     :chargeback) → purchases/{purchaseId original}.status = 'refunded' →
     recálculo. Se outra compra ativa existir, ela assume; senão o direito
     volta a `free`/`inactive`.
```

**Prazo de arrependimento (7 dias, CDC):** o acesso é liberado no ato da
compra (`approved` → `active` na hora). Se houver reembolso nos primeiros
dias, o evento `refunded` reverte o acesso pelo mesmo recálculo — não há
caso especial, só o evento chegando. Reembolso parcial raramente existe
nessas plataformas, mas o modelo o cobre: a compra guarda `amount` e
`status`, e um evento parcial pode ser registrado sem mudar o acesso até
que o status mude.

## Vínculo no login (compra sem conta)

O evento chega com e-mail, não com uid. Sem o cuidado abaixo, qualquer um
se cadastra com o e-mail de outra pessoa e herda o acesso.

```
No login (endpoint do servidor, com o ID token):
  1. Ler o e-mail do token e o claim email_verified.
  2. SE email_verified == false: não fazer nada — a compra continua
     pendente até o usuário verificar o e-mail.
  3. SE verificado: ler pendingPurchases/{email normalizado} com o
     Admin SDK. Em transação: para cada purchaseId, gravar
     purchases/{id}.uid = uid; apagar pendingPurchases/{email};
     recalcular entitlements/{uid}.
```

Nunca vincular por e-mail não verificado. Nunca usar o e-mail como chave
do documento de entitlement — o uid do Firebase é a chave; o e-mail só
aparece em `pendingPurchases` e em `buyerEmail`.

## Migração do flag atual

1. **Backfill (script único, com Admin SDK):** para cada usuário com
   `users/{uid}.premium == true` e sem compra registrada, criar
   `purchases/migration:<uid>:approved` (`source: 'migration'`,
   `product: 'founder-lifetime'`, `status: 'active'`,
   `buyerEmail: <e-mail do perfil>`, `uid: <uid>`) e recalcular
   `entitlements/{uid}`. Rodar uma vez, com log de quantos migraram.
2. **Leitura dupla (transição):** `isPremium(uid)` passa a ser
   `entitlement ativo OU flag legado no perfil`. Manter por um ciclo de
   beta, com log quando o acesso vier do flag legado (para medir se ainda
   há usuários só no legado).
3. **Remoção do legado:** quando o log mostrar zero acessos pelo flag por
   30 dias, remover a leitura do flag em `server/ai.ts` e o campo
   `premium` do perfil (as regras já impedem o cliente de escrevê-lo;
   a remoção é só limpeza — o Console continua podendo gravar).

## Cota de IA (lote fundador)

- O custo variável por usuário é a IA (a brapi é praticamente fixa, com
  cache compartilhado). Por isso a cota vive no entitlement, não no perfil.
- `/api/ai` verifica antes de chamar o Gemini: `status == active` e
  `aiUsedThisPeriod < aiQuotaMonthly`. Se estourou, 402/403 com mensagem
  clara ("cota mensal de IA atingida — compre um pacote avulso").
- Pacotes avulsos de créditos (futuro): outra compra com
  `product: 'ai-credits-pack'` e `grants.aiCredits` somado ao saldo — o
  recálculo soma os créditos das compras ativas desse produto. Decidir
  quando o pacote existir; não complicar agora.
- O preço do lote fundador só se fixa com o custo real por chamada medido
  no beta (fórmula do Claude: preço ≥ (fixo ÷ fundadores + IA/usuário/mês)
  × 24–36 meses).

## O que NÃO fazer

- Nunca confiar num flag `premium` enviado pelo cliente (já é assim hoje).
- Nunca deixar o cliente escrever em `purchases`, `pendingPurchases` ou
  `entitlements` (nem o próprio doc).
- Nunca deixar o cliente listar `entitlements` (vazaria quem pagou o quê).
- Nunca vincular compra por e-mail não verificado.
- Nunca usar o e-mail como chave do doc de entitlement — o uid é a chave.
- Nunca guardar dados de cartão ou Pix no evento — só id do pedido e valor.
