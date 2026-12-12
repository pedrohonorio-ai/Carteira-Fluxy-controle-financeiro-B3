# Fluxy — Controle de Carteira B3

App de controle de carteira de investimentos da B3 (ações, FIIs, ETFs e BDRs):
dashboard, carteira, transações com trilha de auditoria, dividendos,
projeção de proventos, indicadores fundamentalistas e insights por IA.

> **Aviso legal:** o Fluxy é uma ferramenta de organização da carteira. Nada
> aqui é recomendação de investimento.

## Stack

- React 19 + Vite 6 + Tailwind 4
- Firebase (Auth com Google + Firestore)
- Express (`server.ts`, porta 3000) — serve o app e o proxy de dados de mercado
- Dados de mercado: [brapi.dev](https://brapi.dev) (preços, dividendos, indicadores)
- IA: Gemini (insights, relatórios, importação de extrato B3)

## Como rodar

```bash
npm install
cp .env.example .env   # preencha as chaves (ver .env.example)
npm run dev            # http://localhost:3000
```

Scripts: `npm run build` (produção), `npm run lint` (`tsc --noEmit`),
`npm test` (testes unitários do livro-razão/servidor, sem emulador),
`npm run test:rules` (testes das regras do Firestore no emulador).

## Importação e exportação (livro-razão)

Na aba **Importar/Exportar**, sem IA e sem senha da B3:

- **Extrato oficial da Área do Investidor da B3** em Excel (.xlsx) ou CSV:
  movimentação (compras/vendas via "Transferência - Liquidação",
  proventos, bonificação, desdobramento, grupamento, subscrição,
  transferências), negociação (data do negócio) e posição (conferência
  × histórico, com divergências e causa provável). Importe movimentação
  OU negociação para operações — os dois juntos duplicam (datas de
  liquidação × negócio). Tesouro/renda fixa, opções e direitos de
  subscrição são listados como ignorados, nunca somem em silêncio.
- **CSV genérico**: `data;ticker;tipo;quantidade;preco;taxas`
  (tipo compra/venda, data dd/mm/aaaa, decimal com vírgula ou ponto).
- **Deduplicação idempotente**: reimportar o mesmo arquivo (ou período
  sobreposto) não duplica — chave determinística por conteúdo + origem.
- **Exportação total**: operações, posições e proventos em CSV e tudo em
  JSON. O CSV de operações é o mesmo modelo da importação (ida e volta).

Os parsers casam por nome de coluna e isolam as suposições de layout em
`src/lib/ledger/importers.ts` (a B3 não publica layout versionado).
Testes com fixtures sintéticas em `tests/ledger/`.

## Segurança

- **Login obrigatório nos endpoints do servidor** (`/api/market/*` e
  `/api/ai`): o cliente envia o ID token do Firebase; sem ele, 401. Rate
  limit por usuário: 60 req/min (mercado) e 10 req/min (IA).
- **IA no servidor:** a `GEMINI_API_KEY` fica só no servidor (endpoint
  `POST /api/ai`, que valida o token e checa o flag `premium`). A chave
  nunca vai para o bundle do JavaScript.
- **Cache da brapi (plano gratuito):** cotações 20 min, dividendos e
  indicadores 24 h. Cotações buscadas sob demanda (abertura da
  carteira, botão ATUALIZAR, sync de 6 h) — sem polling. Contador mensal
  de requisições (`server/brapiUsage.ts`, arquivo `.brapi-usage.json`):
  alerta em log aos 60% de 1.000 req/mês (gatilho do plano Startup) e,
  a partir de 80%, degradação graciosa servindo cache vencido com
  carimbo "atualizado em" (`updatedAt`/`stale` nas cotações, headers
  `X-Data-Updated-At`/`X-Data-Stale` nos proventos).
- **Regras do Firestore:** só admin lista `/users`; o cliente não consegue
  escrever `role` nem `premium` no próprio perfil (só admin, via Console).
  Testes em `tests/firestore.rules.test.ts`.
  Publicar: `firebase deploy --only firestore:rules` (depois de criar o
  projeto Firebase novo — ver `docs/firebase-novo-projeto-passo-a-passo.md`).

## Indicadores

- **P/L = preço ÷ lucro por ação (trailing EPS).** EPS ≤ 0 ou ausente:
  "n/d" (nunca P/L negativo). P/L > 50: aviso de possível distorção por
  eventos pontuais. A data-base do balanço aparece junto aos fundamentos.
- **Checklist por classe de ativo**, tudo rotulado "indicativo": ações usam
  margem, liquidez corrente e dívida/PL (exceto bancos/seguradoras, onde
  esses dois não se aplicam); FIIs usam P/VP, DY e nº de cotistas. Não há
  campo de governança: a brapi não expõe sinal de governança. A vacância de
  FII ainda não é avaliada (exige o endpoint de imóveis da brapi).

## Chaves necessárias

| Variável | Para quê | Onde conseguir |
|---|---|---|
| `GEMINI_API_KEY` | Insights e importação de extrato | Google AI Studio |
| `BRAPI_API_KEY` | Preços, dividendos e indicadores | https://brapi.dev/dashboard (grátis, 1.000 req/mês) |
| `VITE_FIREBASE_API_KEY` | Login e banco de dados | Console do Firebase |
| `VITE_PIX_KEY` | Chave Pix da tela de apoio (opcional) | — |

Sem `BRAPI_API_KEY`, só PETR4, MGLU3, VALE3 e ITUB4 respondem (sandbox da
brapi) e não há dividendos nem indicadores. Sem `VITE_FIREBASE_API_KEY`, o
app abre a tela de configuração e o login não funciona.

## Admin

O acesso ao painel Admin é pelo campo `role: 'admin'` no documento
`users/{uid}` do Firestore (não há e-mail fixo no código). Para liberar o
dono, grave o campo no documento do usuário no Console do Firebase.

## O que falta (dez/2026)

- [ ] Pagamento (flag `premium` existe, sem fluxo de cobrança)
- [ ] Deploy (Vercel) e landing page
- [ ] Preço-teto (Bazin) completo: exige 5 anos de histórico de dividendos,
      o plano gratuito da brapi cobre só 3 meses
- [ ] Testes automatizados e CI
