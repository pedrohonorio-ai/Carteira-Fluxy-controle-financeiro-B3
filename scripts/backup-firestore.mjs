#!/usr/bin/env node
/**
 * Backup do Firestore do Fluxy — exporta as coleções conhecidas para um
 * JSON datado (antes do primeiro usuário real; follow-up 2 do Claude).
 *
 * Uso (precisa de credencial do Admin — ADC do Cloud Run ou
 * GOOGLE_APPLICATION_CREDENTIALS apontando para a service account):
 *   node scripts/backup-firestore.mjs [pasta-destino]
 *
 * Sem credencial, sai com erro claro e código 1 (não grava arquivo vazio
 * fingindo backup). O arquivo contém dados pessoais (e-mails da lista,
 * carteiras) — guardar fora do repo, com acesso restrito. A pasta padrão
 * `backups/` está no .gitignore.
 *
 * Restauração: script de importação fica para quando houver necessidade
 * real (restaurar exige decisão: sobrescrever produção é destrutivo).
 * Este export guarda id + dados de cada documento, suficiente para isso.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';

const COLLECTIONS = ['users', 'waitlist', 'purchases', 'pendingPurchases', 'entitlements'];

function projectId() {
  if (process.env.FIREBASE_PROJECT_ID) return process.env.FIREBASE_PROJECT_ID;
  try {
    const cfg = JSON.parse(readFileSync(new URL('../firebase-applet-config.json', import.meta.url), 'utf8'));
    return cfg.projectId;
  } catch {
    return null;
  }
}

async function main() {
  const pid = projectId();
  if (!pid) {
    console.error('backup: sem projectId (firebase-applet-config.json ou FIREBASE_PROJECT_ID).');
    process.exit(1);
  }
  try {
    await applicationDefault().getAccessToken();
  } catch {
    console.error(
      'backup: sem credencial do Admin (ADC). No Cloud Run vem da service account; localmente defina GOOGLE_APPLICATION_CREDENTIALS.',
    );
    process.exit(1);
  }

  const app = initializeApp({ projectId: pid });
  const db = getFirestore(app);
  const out = { exportedAt: new Date().toISOString(), projectId: pid, collections: {} };

  for (const name of COLLECTIONS) {
    const snap = await db.collection(name).get();
    out.collections[name] = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    console.log(`backup: ${name}: ${snap.size} documento(s)`);
    // Subcoleções conhecidas: entitlements/{uid}/events, users/{uid}/*
    if (name === 'entitlements' || name === 'users') {
      for (const doc of snap.docs) {
        const subs = await doc.ref.listCollections();
        for (const sub of subs) {
          const subSnap = await sub.get();
          const key = `${name}/${doc.id}/${sub.id}`;
          out.collections[key] = subSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
          console.log(`backup: ${key}: ${subSnap.size} documento(s)`);
        }
      }
    }
  }

  const dir = process.argv[2] || 'backups';
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `firestore-backup-${stamp}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
  console.log(`backup: gravado em ${file} (permissão 600 — contém dados pessoais, fora do repo).`);
}

main().catch((e) => {
  console.error('backup: falhou:', e instanceof Error ? e.message : e);
  process.exit(1);
});
