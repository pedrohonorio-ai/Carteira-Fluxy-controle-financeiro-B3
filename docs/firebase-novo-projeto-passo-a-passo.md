# Criar o projeto Firebase novo do Fluxy — passo a passo

> Por que projeto novo: o projeto atual (`gen-lang-client-0705243061`) é do
> Google AI Studio, com config incompleta — não vale recuperar. O projeto novo
> é limpo, do Fluxy, e o Firestore fica em `southamerica-east1` (São Paulo:
> a região não muda depois e ajuda na LGPD).
>
> Este passo precisa da conta Google do Pedro (é ele quem cria o projeto e
> cola as chaves). Nada aqui foi executado — o app ainda aponta para o
> projeto antigo.

## 1. Criar o projeto

1. Entrar em https://console.firebase.google.com com a conta Google do Pedro.
2. **Adicionar projeto** → nome: `Fluxy` (o ID gerado, ex. `fluxy-xxxxx`, é o
   `projectId` — anote).
3. Desmarcar o Google Analytics (não é necessário agora) → **Criar projeto**.

## 2. Firestore em southamerica-east1

1. No menu, **Firestore Database** → **Criar banco de dados**.
2. **Local: `southamerica-east1 (São Paulo)`** — atenção: não dá para mudar
   depois.
3. **Modo de produção** (as regras do arquivo `firestore.rules` valem; o modo
   de teste deixaria tudo aberto por 30 dias).
4. O ID do banco é `(default)` — é o que o servidor usa quando
   `firestoreDatabaseId` não está no config (ver `server/auth.ts`).

## 3. Login com Google

1. **Authentication** → **Começar** → aba **Método de login**.
2. Ativar **Google** → salvar (e-mail de suporte: o do Pedro).

## 4. App Web e a config do app

1. **Configurações do projeto** (engrenagem) → **Seus apps** → **</> (Web)**.
2. Apelido do app: `Fluxy Web` → **Registrar app**.
3. Copiar o objeto `firebaseConfig` que aparece (apiKey, authDomain,
   projectId, storageBucket, messagingSenderId, appId).
4. Colar no arquivo `firebase-applet-config.json` do repo, mantendo o formato:
   ```json
   {
     "projectId": "<projectId do passo 1>",
     "appId": "<appId>",
     "apiKey": "",
     "authDomain": "<projectId>.firebaseapp.com",
     "firestoreDatabaseId": "(default)",
     "storageBucket": "<projectId>.firebasestorage.app",
     "messagingSenderId": "<messagingSenderId>",
     "measurementId": ""
   }
   ```
   O `apiKey` fica vazio no arquivo — a chave real vai no `.env` (próximo passo).
   **Nunca commitar o `.env` nem colar chave real em arquivo versionado.**

## 5. Chaves no `.env` (servidor — nunca no bundle)

Copiar `.env.example` para `.env` e preencher:

| Variável | Onde conseguir |
|---|---|
| `VITE_FIREBASE_API_KEY` | O `apiKey` do passo 4 (chave pública do app Web) |
| `GEMINI_API_KEY` | https://aistudio.google.com → **Get API key** → criar |
| `BRAPI_API_KEY` | https://brapi.dev/dashboard → criar conta grátis → copiar a chave |

## 6. Publicar as regras do Firestore

1. No terminal, na pasta do repo:
   ```bash
   npm install -g firebase-tools   # só na primeira vez
   firebase login                  # abre o navegador, entrar com a conta do Pedro
   firebase use <projectId>        # o ID do passo 1
   firebase deploy --only firestore:rules
   ```
2. Testar as regras antes, no emulador (precisa de Java 17+):
   ```bash
   npm run test:rules
   ```

## 7. Dar admin ao Pedro (passo manual, depois das regras)

1. No Console do Firebase → **Firestore Database** → coleção `users`.
2. Abrir o documento do Pedro (`users/{uid}` — o uid aparece no
   Authentication → Usuários).
3. Adicionar o campo `role` com valor `admin` (string).
4. Sem isso, o painel Admin some da navegação depois que as regras entram —
   é o comportamento esperado (só admin lista usuários).

## 8. Teste ponta a ponta da verificação de token (staging, antes do beta)

O aquecimento das chaves públicas no boot (`warmUpPublicKeys`, em
`server/auth.ts`) NÃO substitui este teste — ele só evita que o primeiro
login pague o fetch. O teste real é este:

1. Com o projeto novo criado e o servidor no ar (Cloud Run, ver
   `docs/decisoes.md`), criar um usuário de teste no app (login com Google).
2. No navegador logado, chamar um endpoint protegido com o token válido:
   ```bash
   # copiar o ID token do DevTools (Application → IndexedDB/LocalStorage
   # do Firebase, ou via firebase.auth().currentUser.getIdToken())
   curl -H "Authorization: Bearer <ID_TOKEN>" https://<host>/api/market/quotes?symbols=PETR4
   ```
   Esperado: **200** com a cotação (o token válido passa na verificação
   local do Admin SDK: assinatura, iss, aud e expiração).
3. Repetir com um token de outro projeto (ou com um token adulterado):
   esperado **401**. O Admin SDK rejeita tudo que não é ID token do projeto
   — um access token OAuth do Google também dá 401 (o `tokeninfo` antigo
   o aceitaria; é por isso que o `tokeninfo` saiu).
4. Repetir com o token do usuário de teste depois de deslogar/expirar:
   esperado **401** (o cache de 5 min do servidor pode atrasar a rejeição
   de um token recém-expirado — é aceitável; o cache só guarda tokens que
   já foram verificados uma vez).

Alternativa que NÃO substitui o teste real: o emulador do Auth
(`FIREBASE_AUTH_EMULATOR_HOST`) gera tokens sem rede, mas não prova que a
verificação funciona contra as chaves públicas do Google em produção.

Se o passo 2 falhar com 401 para um token válido: verificar se o
`projectId` em `firebase-applet-config.json` é o do projeto novo (o
`initializeApp({ projectId })` é explícito — ver `server/auth.ts`) e se o
servidor consegue sair para `www.googleapis.com` (o fetch das chaves
públicas precisa de egresso HTTPS; na VM de desenvolvimento o proxy pode
dar timeout — em produção o fetch é direto).
