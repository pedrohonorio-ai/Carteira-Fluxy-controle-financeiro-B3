# Landing do Fluxy — lista de espera (estática)

Pasta separada do app (`landing/`): páginas HTML estáticas, sem build.
Publicar num hosting estático qualquer (ex.: o mesmo Cloud Run do app,
ou GitHub Pages) — o formulário posta para o `POST /api/waitlist` do
servidor do app (mesmo domínio, ou URL absoluta com CORS — ver abaixo).

## Arquivos

- `index.html` — lista de espera: e-mail + pergunta de interesse + pergunta
  de disposição a pagar (vitalício vs. anual, sem preço fixado) + caixa de
  consentimento LGPD + links para privacidade e disclaimer.
- `privacidade.html` — política de privacidade da lista de espera (LGPD).
- `disclaimer.html` — aviso de não-recomendação (CVM: ferramenta educativa
  e de cálculo, sem "compre/venda").

## Endpoint da lista de espera — IMPLEMENTADO

O formulário posta para `WAITLIST_ENDPOINT` (topo do `<script>` de
`index.html`), hoje `'/api/waitlist'` — relativo, ou seja, a landing
servida do mesmo domínio do servidor do app. Se a landing for publicada
em outro domínio (hosting estático separado), trocar pela URL absoluta
do servidor: o endpoint aceita CORS (só nesta rota — ver
`server/waitlist.ts`).

### O que o backend recebe

`POST /api/waitlist`, `Content-Type: application/json`, público (sem
login — quem se inscreve ainda não tem conta), com rate limit por IP
(5 req / 10 min), corpo limitado a 2 KB (acima disso, 413) e teto
global de 100 inscrições/hora por instância (acima disso, 429 genérico,
igual para qualquer e-mail):

```json
{
  "email": "voce@email.com",
  "interesse": "dividendos | crescimento | fiis | tudo",
  "oferta": "vitalicio | anual | nenhuma",
  "consentimento": true,
  "origem": "landing",
  "website": "",
  "tempoNaPaginaMs": 45000,
  "criadoEm": "2026-12-11T02:00:00.000Z"
}
```

Validação no servidor (antes de tocar o banco): consentimento LGPD
obrigatório (sem ele, 400), e-mail normalizado (trim + lowercase) e
válido, `interesse`/`oferta` só dos valores acima. O `criadoEm` do
cliente é ignorado — a prova do consentimento usa o relógio do servidor.
Anti-robô: `website` é um honeypot oculto no formulário e
`tempoNaPaginaMs` é o tempo entre abrir a página e enviar; honeypot
preenchido ou envio em menos de 3 s recebe o mesmo `{ "ok": true }`,
mas nada é gravado. Resposta: `{ "ok": true }` (mesma para inscrição
nova e duplicada, para não virar oráculo de "este e-mail está na
lista?"); erro 400 com `{ "error": "..." }`; 413 para corpo acima de
2 KB; 429 no rate limit por IP ou no teto global; 503 se o servidor
estiver sem credencial do Admin (dev local) — no Cloud Run a credencial
vem via ADC.

### Onde fica guardado

Coleção `waitlist` no Firestore do projeto do app, escrita e lida só
pelo servidor via Admin SDK (`server/waitlist.ts`). O cliente nunca
acessa: as regras têm default-deny, então a coleção já nasce negada —
nenhuma regra nova foi necessária.

- **Id do documento:** SHA-256 do e-mail normalizado (determinístico —
  reinscrever não duplica; e o e-mail não aparece como id em log/console).
- **Campos:** `email`, `interesse`, `oferta`, `consentimento`,
  `consentimentoEm` (servidor), `origem`, `status` (`novo` |
  `convidado` | `entrou` — se o double opt-in por e-mail entrar depois,
  a transição é `novo` → `confirmado` → `convidado`), `criadoEm`,
  `atualizadoEm`.
- **Reinscrição:** atualiza `interesse`/`oferta`/`origem`/`atualizadoEm`
  e preserva `criadoEm`, `consentimentoEm` e `status`.

Decisão registrada: o desenho original cogitava projeto Firebase
separado para a lista; ficou no projeto do app com dados mínimos +
consentimento, que é o que protege o titular. Se um dia a lista crescer
ou o jurídico pedir separação, migrar a coleção é trivial (o endpoint é
o único leitor/escritor).

### LGPD (o que o backend tem que garantir)

- Guardar o `consentimento` e a data/hora (prova do consentimento).
- Responder a pedidos de acesso/correção/exclusão (a política promete).
- Retenção: até 12 meses após o encerramento do beta; depois, apagar.
- Não usar os e-mails para outro fim nem compartilhar com terceiros.
- Sem analytics nem rastreador de terceiros na landing hoje — se um dia
  entrar, avisar na política de privacidade antes.

## Critério de validação (definido antes do beta)

O Claude (follow-up 2 da Etapa 4) pediu para definir o critério antes:
nº de cadastros, quantos aceitam entrar no beta, retenção em 7 e 30 dias
e a resposta à pergunta de disposição a pagar (vitalício vs. anual).
Só abrir a cobrança depois de validar — o lote fundador (50–100 vagas)
e o preço só se definem com o custo real de IA medido no beta.
