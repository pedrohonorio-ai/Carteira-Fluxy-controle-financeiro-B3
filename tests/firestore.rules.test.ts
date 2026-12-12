/**
 * Testes das regras do Firestore (firestore.rules) no emulador.
 *
 * O que cobre:
 * 1. O furo corrigido na Etapa 2: usuário comum NÃO pode listar /users
 *    (antes, qualquer logado listava nomes e e-mails de todos).
 * 2. O furo corrigido na Etapa 3: o cliente NÃO consegue escrever os campos
 *    `role` e `premium` no próprio perfil (antes, qualquer logado podia se
 *    dar role: 'admin' ou premium: true — virar admin e liberar a IA).
 * 3. O fluxo normal continua funcionando: criar o perfil no 1º login
 *    (premium: false, como faz Layout.tsx) e atualizar os próprios dados.
 * 4. Compras e entitlements (Etapa 4, parte 2): o cliente NUNCA escreve em
 *    `purchases`, `pendingPurchases` ou `entitlements`, nem lê compras
 *    pendentes; só lê o próprio `entitlements/{uid}` (ver
 *    docs/entitlements.md).
 * 5. Lista de espera: `waitlist` é só do servidor (Admin SDK). Nem usuário
 *    comum nem admin do app leem ou escrevem — o admin não precisa ver os
 *    e-mails da lista pelo cliente. A coleção é negada pelo default-deny
 *    das regras; estes casos travam esse comportamento.
 *
 * Como rodar (precisa de Java 17+ para o emulador do Firestore):
 *   npm install            # instala firebase-tools e @firebase/rules-unit-testing
 *   npm run test:rules     # sobe o emulador e roda este arquivo com vitest
 *
 * Sem Java, o emulador não sobe — neste caso o teste falha na conexão com
 * 127.0.0.1:8080 (não é falta de credencial: o emulador é 100% local).
 * Publicar as regras é outro passo: `firebase deploy --only firestore:rules`
 * (ver docs/fluxy/firebase-novo-projeto-passo-a-passo.md).
 */

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-fluxy-rules-test';

let testEnv: RulesTestEnvironment;

const validProfile = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  displayName: 'Usuário Teste',
  email: `${uid}@exemplo.com`,
  photoURL: null,
  createdAt: new Date().toISOString(),
  totalLogins: 1,
  ultimoAcesso: Date.now(),
  tempoUso: 0,
  ...extra,
});

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
  // Seed sem regras: uma usuária comum e um admin.
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users/alice'), validProfile('alice', { premium: false, role: 'user' }));
    await setDoc(doc(db, 'users/admin1'), validProfile('admin1', { premium: true, role: 'admin' }));
    // Compras e entitlements (ver docs/entitlements.md): uma compra ativa
    // da alice, uma compra pendente do bob (sem uid) e o entitlement
    // derivado da alice.
    await setDoc(doc(db, 'purchases/hotmart:HP1:approved'), {
      source: 'hotmart',
      sourceRef: 'HP1',
      eventType: 'approved',
      product: 'founder-lifetime',
      amount: 144,
      currency: 'BRL',
      status: 'active',
      grants: { premium: true, aiQuotaMonthly: 30, expiresAt: null },
      buyerEmail: 'alice@exemplo.com',
      uid: 'alice',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'pendingPurchases/bob@exemplo.com'), {
      email: 'bob@exemplo.com',
      purchaseIds: ['hotmart:HP2:approved'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'entitlements/alice'), {
      product: 'founder-lifetime',
      status: 'active',
      source: 'hotmart',
      sourceRef: 'HP1',
      grantedAt: new Date().toISOString(),
      expiresAt: null,
      aiQuotaMonthly: 30,
      aiUsedThisPeriod: 0,
      aiPeriodStart: new Date().toISOString(),
      purchaseIds: ['hotmart:HP1:approved'],
      updatedAt: new Date().toISOString(),
      updatedBy: 'webhook:hotmart',
    });
    await setDoc(doc(db, 'entitlements/alice/events/hotmart:HP1:approved'), {
      type: 'granted',
      product: 'founder-lifetime',
      source: 'hotmart',
      sourceRef: 'HP1',
      createdAt: new Date().toISOString(),
    });
    // Lista de espera: uma inscrição gravada pelo servidor (Admin SDK).
    // O id real é o SHA-256 do e-mail; aqui basta um id qualquer.
    await setDoc(doc(db, 'waitlist/inscricao-teste'), {
      email: 'interessado@exemplo.com',
      interesse: 'dividendos',
      oferta: 'vitalicio',
      consentimento: true,
      consentimentoEm: new Date().toISOString(),
      origem: 'landing',
      status: 'novo',
      criadoEm: new Date().toISOString(),
      atualizadoEm: new Date().toISOString(),
    });
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

describe('furo corrigido na Etapa 2 — listagem de /users', () => {
  test('usuário comum NÃO lista todos os usuários', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDocs(collection(db, 'users')));
  });

  test('admin lista todos os usuários', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertSucceeds(getDocs(collection(db, 'users')));
  });
});

describe('furo corrigido na Etapa 3 — role e premium no próprio perfil', () => {
  test('usuário comum NÃO se dá role: admin', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'users/alice'), { role: 'admin' }));
  });

  test('usuário comum NÃO se dá premium: true', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'users/alice'), { premium: true }));
  });

  test('usuário comum NÃO cria o próprio perfil já com role: admin', async () => {
    const db = testEnv.authenticatedContext('carol', { email: 'carol@exemplo.com' }).firestore();
    await assertFails(setDoc(doc(db, 'users/carol'), validProfile('carol', { role: 'admin' })));
  });

  test('usuário comum NÃO cria o próprio perfil já com premium: true', async () => {
    const db = testEnv.authenticatedContext('carol', { email: 'carol@exemplo.com' }).firestore();
    await assertFails(setDoc(doc(db, 'users/carol'), validProfile('carol', { premium: true })));
  });

  test('admin PODE dar role e premium a outro usuário', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertSucceeds(updateDoc(doc(db, 'users/alice'), { premium: true }));
    await assertSucceeds(updateDoc(doc(db, 'users/alice'), { role: 'admin' }));
    // Volta ao estado original para não interferir nos outros testes.
    await assertSucceeds(updateDoc(doc(db, 'users/alice'), { premium: false, role: 'user' }));
  });
});

describe('fluxo normal não quebrou', () => {
  test('1º login: usuário comum cria o próprio perfil com premium: false', async () => {
    const db = testEnv.authenticatedContext('carol', { email: 'carol@exemplo.com' }).firestore();
    await assertSucceeds(setDoc(doc(db, 'users/carol'), validProfile('carol', { premium: false })));
  });

  test('usuário comum atualiza os próprios dados (displayName)', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertSucceeds(updateDoc(doc(db, 'users/alice'), { displayName: 'Alice Silva' }));
    const snap = await getDoc(doc(db, 'users/alice'));
    expect(snap.data()?.displayName).toBe('Alice Silva');
  });

  test("1º login sem foto do Google: photoURL '' (fallback do Layout) é aceito", async () => {
    const db = testEnv.authenticatedContext('dave', { email: 'dave@exemplo.com' }).firestore();
    await assertSucceeds(
      setDoc(doc(db, 'users/dave'), validProfile('dave', { premium: false, photoURL: '' })),
    );
  });

  test('usuário comum NÃO lê ativos/transações de outro usuário', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDocs(collection(db, 'users/admin1/assets')));
    await assertFails(getDocs(collection(db, 'users/admin1/transactions')));
    await assertFails(getDocs(collection(db, 'users/admin1/dividends')));
  });

  test('usuário comum NÃO lê o perfil de outro usuário', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'users/admin1')));
  });
});

describe('compras e entitlements — só o servidor escreve (Etapa 4, parte 2)', () => {
  test('cliente NÃO lê purchases (nem a própria compra)', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'purchases/hotmart:HP1:approved')));
  });

  test('cliente NÃO cria purchases', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(
      setDoc(doc(db, 'purchases/hotmart:HP9:approved'), {
        source: 'hotmart',
        sourceRef: 'HP9',
        eventType: 'approved',
        product: 'founder-lifetime',
        amount: 144,
        currency: 'BRL',
        status: 'active',
        buyerEmail: 'alice@exemplo.com',
        uid: 'alice',
      }),
    );
  });

  test('cliente NÃO atualiza purchases', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'purchases/hotmart:HP1:approved'), { status: 'refunded' }));
  });

  test('cliente NÃO lê pendingPurchases', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'pendingPurchases/bob@exemplo.com')));
  });

  test('cliente NÃO cria pendingPurchases', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(
      setDoc(doc(db, 'pendingPurchases/alice@exemplo.com'), {
        email: 'alice@exemplo.com',
        purchaseIds: ['hotmart:HP9:approved'],
      }),
    );
  });

  test('cliente LÊ o próprio entitlements/{uid}', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertSucceeds(getDoc(doc(db, 'entitlements/alice')));
  });

  test('cliente NÃO lê o entitlements de outro usuário', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'entitlements/admin1')));
  });

  test('cliente NÃO lista entitlements', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDocs(collection(db, 'entitlements')));
  });

  test('cliente NÃO escreve no próprio entitlements', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'entitlements/alice'), { product: 'founder-lifetime' }));
    await assertFails(deleteDoc(doc(db, 'entitlements/alice')));
  });

  test('cliente NÃO lê os eventos do próprio entitlement', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'entitlements/alice/events/hotmart:HP1:approved')));
  });

  test('admin LÊ o entitlements de outro usuário', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertSucceeds(getDoc(doc(db, 'entitlements/alice')));
  });

  test('admin lista entitlements', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertSucceeds(getDocs(collection(db, 'entitlements')));
  });

  test('admin NÃO escreve entitlements pelo cliente (só Admin SDK / Console)', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'entitlements/alice'), { product: 'free' }));
  });
});

describe('lista de espera — waitlist só do servidor', () => {
  const novaInscricao = {
    email: 'outro@exemplo.com',
    interesse: 'fiis',
    oferta: 'anual',
    consentimento: true,
    origem: 'landing',
    status: 'novo',
  };

  test('usuário comum NÃO lê uma inscrição da waitlist', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'waitlist/inscricao-teste')));
  });

  test('usuário comum NÃO lista a waitlist', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(getDocs(collection(db, 'waitlist')));
  });

  test('usuário comum NÃO cria inscrição na waitlist pelo cliente', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(setDoc(doc(db, 'waitlist/outra-inscricao'), novaInscricao));
  });

  test('usuário comum NÃO atualiza nem exclui inscrição da waitlist', async () => {
    const db = testEnv.authenticatedContext('alice', { email: 'alice@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'waitlist/inscricao-teste'), { status: 'convidado' }));
    await assertFails(deleteDoc(doc(db, 'waitlist/inscricao-teste')));
  });

  test('admin NÃO lê uma inscrição da waitlist pelo cliente', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertFails(getDoc(doc(db, 'waitlist/inscricao-teste')));
  });

  test('admin NÃO lista a waitlist pelo cliente', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertFails(getDocs(collection(db, 'waitlist')));
  });

  test('admin NÃO cria inscrição na waitlist pelo cliente', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertFails(setDoc(doc(db, 'waitlist/outra-inscricao'), novaInscricao));
  });

  test('admin NÃO atualiza nem exclui inscrição da waitlist pelo cliente', async () => {
    const db = testEnv.authenticatedContext('admin1', { email: 'admin1@exemplo.com' }).firestore();
    await assertFails(updateDoc(doc(db, 'waitlist/inscricao-teste'), { status: 'convidado' }));
    await assertFails(deleteDoc(doc(db, 'waitlist/inscricao-teste')));
  });
});
