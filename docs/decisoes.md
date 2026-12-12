# Decisões do Fluxy — registro

Decisões arquiteturais e de produto com o motivo, para não serem revisitadas
sem contexto. Fonte principal: validações do Claude em
`../validacao-claude-2026-12-10.md`.

## Hospedagem: Cloud Run (preferência) — decidido 2026-12-11 (follow-up 3)

- **Decisão:** o servidor Express roda em **Cloud Run** (container), não em
  Vercel serverless e não em Render/Fly como primeira opção.
- **Motivos:**
  1. **Credenciais do Admin SDK de graça:** no Cloud Run, o Firestore via
     Admin (ler `entitlements/{uid}`, escrever pelo webhook) usa a service
     account do próprio serviço (ADC — Application Default Credentials),
     sem arquivo de chave e sem segredo para guardar. No Render ou no Fly
     seria preciso criar uma chave de service account e guardá-la como
     segredo no host.
  2. **Cache em memória persiste:** o proxy da brapi depende de cache em
     memória (cotações 20 min, dividendos 6 h). Na Vercel serverless o
     cache não sobrevive aos cold starts e a cota da brapi evapora — por
     isso a Vercel está descartada para o servidor (o app em si continua
     sendo um build Vite estático servido pelo Express).
  3. **Egresso aberto:** o Admin SDK precisa de saída HTTPS para
     `www.googleapis.com` (chaves públicas do token). Cloud Run, Render e
     Fly têm egresso aberto por padrão — o timeout visto na VM foi do proxy
     de egresso da VM, não do código.
- **Alternativas mantidas:** Render ou Fly continuam possíveis, com o custo
  extra de gerenciar a chave de service account como segredo. Não há
  bloqueio técnico neles — só mais superfície de segredo.
- **Pré-requisito do beta:** projeto Firebase novo + servidor no ar. A
  landing é estática e não depende de nenhum dos dois.

## PWA como canal do beta e das primeiras vendas; Play só depois — decidido 2026-12-11 (follow-up 3)

- **Decisão:** o beta e as primeiras vendas rodam no **PWA instalável**
  (já pronto: manifesto, service worker, banner de atualização). A Google
  Play fica para depois, se houver demanda clara por descoberta na loja.
- **Motivos:**
  1. **Exposição de dados pessoais:** a partir de março/2027 o Google
     passa a exibir endereço e telefone dos desenvolvedores na Play Store.
     Como pessoa física, isso exporia o endereço residencial — pesa para
     quem trabalha com segurança pública.
  2. **Conflito com o modelo de cobrança:** cobrar por Pix manual ou
     Hotmart fora do app entra em conflito com a política de pagamentos da
     Play, a menos que se adote o faturamento do Google ou o app não venda
     nem direcione à compra externa. PWA e pagamento externo andam juntos;
     Play e pagamento externo, não. Contornar o faturamento do Google
     dentro do app é violação de política (rejeição, suspensão do app,
     encerramento da conta — difícil de reverter).
  3. **Custo de entrada zero:** o PWA não precisa de conta de
     desenvolvedor, verificação de identidade, taxa da loja nem teste
     fechado. Um TWA não evitaria a exposição — ainda exige conta de
     desenvolvedor.
- **Quando a Play passa a fazer sentido:** demanda clara por descoberta na
  loja + estrutura definida (empresa com endereço comercial, ou outro
  arranjo) + cobrança pelo faturamento do Google. No iOS, o PWA funciona
  via "Adicionar à tela de início", com limitações em push.
- **O que não muda:** a conta do Play Console pode ser aberta só para ver
  o que ele pede, sem publicar nada (recomendação do Claude no follow-up
  de pagamento único/PF).
