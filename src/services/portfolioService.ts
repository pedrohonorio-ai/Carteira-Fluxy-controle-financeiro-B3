import { 
  collection, 
  doc, 
  setDoc, 
  getDoc, 
  getDocs, 
  query, 
  where, 
  onSnapshot, 
  addDoc, 
  updateDoc, 
  deleteDoc,
  getDocFromServer,
  FirestoreError,
  serverTimestamp
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import { Asset, Transaction, Dividend, UserProfile, Report } from '../types';
import { geminiService } from './geminiService';
import { safe, validateAsset, sanitizeAssetData, ensureNumber, safeISODate } from '../lib/utils';
import {
  buildIncomeEvents,
  computePositions,
  dividendYield12m,
  filterNewDividends,
  inferAssetType,
  filterNewTransactions,
  recordActivation,
  sanitizeFeedback,
  shouldRecordActivation,
  todayInSaoPaulo,
  yieldOnCost as computeYieldOnCost,
  type ActivationEvent,
  type ImportedDividend,
  type ImportedTransaction,
} from '../lib/ledger';

// Real SHA-256 hash for integrity
export const generateHash = async (data: string, previousHash: string = '', index: number = 0) => {
  const input = `${index}-${previousHash}-${data}`;
  const msgUint8 = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return hashHex;
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export const portfolioService = {
  async testConnection() {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
    } catch (error) {
      if(error instanceof Error && error.message.includes('the client is offline')) {
        console.error("Please check your Firebase configuration. ");
      }
    }
  },

  async saveUserProfile(profile: UserProfile) {
    const path = `users/${profile.uid}`;
    try {
      await setDoc(doc(db, path), {
        ...profile,
        ultimoAcesso: profile.ultimoAcesso || Date.now()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async updateUserStatus(uid: string, online: boolean) {
    const path = `users/${uid}`;
    try {
      await updateDoc(doc(db, path), {
        online,
        ultimoAcesso: Date.now()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  subscribeToUserStats(callback: (stats: { online: number; ativos: number; inativos: number }) => void) {
    const path = 'users';
    const q = collection(db, path);
    
    return onSnapshot(q, (snapshot) => {
      const now = Date.now();
      const sevenDays = 7 * 24 * 60 * 60 * 1000;
      
      let online = 0;
      let ativos = 0;
      let inativos = 0;
      
      snapshot.docs.forEach(doc => {
        const data = doc.data();
        if (data.online) online++;
        
        if (data.ultimoAcesso) {
          if (now - data.ultimoAcesso < sevenDays) {
            ativos++;
          } else {
            inativos++;
          }
        }
      });
      
      callback({ online, ativos, inativos });
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    });
  },

  async getUserProfile(uid: string) {
    const path = `users/${uid}`;
    try {
      const docSnap = await getDoc(doc(db, path));
      return docSnap.exists() ? docSnap.data() as UserProfile : null;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  },

  subscribeToAssets(uid: string, callback: (assets: Asset[]) => void) {
    const path = `users/${uid}/assets`;
    return onSnapshot(collection(db, path), (snapshot) => {
      const assets = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Asset));
      callback(assets);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });
  },

  subscribeToTransactions(uid: string, callback: (transactions: Transaction[]) => void) {
    const path = `users/${uid}/transactions`;
    return onSnapshot(collection(db, path), (snapshot) => {
      const transactions = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Transaction));
      callback(transactions);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });
  },

  subscribeToDividends(uid: string, callback: (dividends: Dividend[]) => void) {
    const path = `users/${uid}/dividends`;
    return onSnapshot(collection(db, path), (snapshot) => {
      const dividends = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Dividend));
      callback(dividends);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });
  },

  subscribeToReports(uid: string, callback: (reports: Report[]) => void) {
    const path = `users/${uid}/reports`;
    return onSnapshot(collection(db, path), (snapshot) => {
      const reports = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Report));
      callback(reports);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });
  },

  /**
   * Perfil do usuário em tempo real — carrega a meta de renda mensal e
   * a conferência com a posição oficial (campos do próprio usuário no
   * doc users/{uid}; as regras atuais aceitam, sem alteração).
   */
  subscribeToProfile(uid: string, callback: (profile: UserProfile | null) => void) {
    const path = `users/${uid}`;
    return onSnapshot(doc(db, path), (snapshot) => {
      callback(snapshot.exists() ? (snapshot.data() as UserProfile) : null);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });
  },

  /** Grava configurações do perfil. Nunca toca role/premium. */
  async updateProfileSettings(
    uid: string,
    settings: Partial<
      Pick<
        UserProfile,
        | 'metaRendaMensal'
        | 'conferencia'
        | 'outrosAtivos'
        | 'metasFaixas'
        | 'snapshotsDiarios'
        | 'termosAceitosVersao'
        | 'termosAceitosEm'
        | 'medicaoConsentimento'
        | 'ativacao'
        | 'resumosMensais'
      >
    >,
  ) {
    const path = `users/${uid}`;
    try {
      await updateDoc(doc(db, path), { ...settings });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
      throw error;
    }
  },

  async addTransaction(uid: string, transaction: Omit<Transaction, 'id' | 'hash' | 'previousHash' | 'index'>) {
    const path = `users/${uid}/transactions`;
    try {
      // AI Verification for data precision and security
      const { geminiService } = await import('./geminiService');
      const verification = await geminiService.verifyTransactionWithAI(transaction);
      
      if (!verification.isValid) {
        throw new Error(`Transação Rejeitada pela Auditoria IA: ${verification.reason}`);
      }

      const q = query(collection(db, path));
      const snap = await getDocs(q);
      const transactions = snap.docs.map(d => d.data() as Transaction);
      const index = transactions.length > 0 ? Math.max(...transactions.map(t => t.index)) + 1 : 0;
      let previousHash = '';
      
      if (index > 0) {
        const lastTx = transactions.sort((a, b) => b.index - a.index)[0];
        previousHash = lastTx.hash;
      }

      const hash = await generateHash(`${transaction.symbol}-${transaction.type}-${transaction.quantity}-${transaction.price}-${transaction.date}`, previousHash, index);
      
      const sanitizedTransaction = {
        ...transaction,
        quantity: ensureNumber(transaction.quantity),
        price: ensureNumber(transaction.price),
        date: safeISODate(transaction.date)
      };

      const fullTransaction = { 
        ...sanitizedTransaction, 
        hash, 
        previousHash, 
        index,
        isAIVerified: verification.isValid,
        verificationReason: verification.reason
      };
      const docRef = await addDoc(collection(db, path), fullTransaction);
      await this.recalculateAsset(uid, transaction.symbol);
      return docRef.id;
    } catch (error) {
      if (error instanceof Error && error.message.includes('Auditoria IA')) {
        throw error;
      }
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async updateTransaction(uid: string, transactionId: string, transaction: Partial<Omit<Transaction, 'id' | 'hash' | 'index'>>) {
    const path = `users/${uid}/transactions/${transactionId}`;
    try {
      const docRef = doc(db, `users/${uid}/transactions`, transactionId);
      const snapshot = await getDoc(docRef);
      if (!snapshot.exists()) return;
      
      const currentData = snapshot.data() as Transaction;
      const newData = { ...currentData, ...transaction };
      
      // AI Verification for updates
      const { geminiService } = await import('./geminiService');
      const verification = await geminiService.verifyTransactionWithAI(newData);
      if (!verification.isValid) {
        throw new Error(`Alteração Rejeitada pela Auditoria IA: ${verification.reason}`);
      }

      const hash = await generateHash(
        `${newData.symbol}-${newData.type}-${newData.quantity}-${newData.price}-${newData.date}`,
        newData.previousHash || '',
        newData.index
      );
      
      await updateDoc(docRef, { 
        ...transaction, 
        hash,
        isAIVerified: verification.isValid,
        verificationReason: verification.reason
      });
      await this.repairIntegrity(uid);
      await this.recalculateAsset(uid, newData.symbol);
      
      if (transaction.symbol && transaction.symbol !== currentData.symbol) {
        await this.recalculateAsset(uid, currentData.symbol);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('Auditoria IA')) {
        throw error;
      }
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async deleteTransaction(uid: string, transactionId: string, symbol: string) {
    const path = `users/${uid}/transactions/${transactionId}`;
    try {
      await deleteDoc(doc(db, `users/${uid}/transactions`, transactionId));
      await this.repairIntegrity(uid);
      await this.recalculateAsset(uid, symbol);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  },

  async repairIntegrity(uid: string) {
    const path = `users/${uid}/transactions`;
    try {
      const q = query(collection(db, path));
      const querySnapshot = await getDocs(q);
      const transactions = querySnapshot.docs
        .map(doc => ({ id: doc.id, ...doc.data() } as Transaction))
        .sort((a, b) => {
          // Sort by date primarily
          const dateA = new Date(a.date).getTime();
          const dateB = new Date(b.date).getTime();
          if (dateA !== dateB) return dateA - dateB;
          // If same date, try to preserve relative order using index if valid, 
          // otherwise use ID for stability
          if (a.index !== b.index) return a.index - b.index;
          return a.id.localeCompare(b.id);
        });

      let previousHash = '';
      for (let i = 0; i < transactions.length; i++) {
        const t = transactions[i];
        const newHash = await generateHash(`${t.symbol}-${t.type}-${t.quantity}-${t.price}-${t.date}`, previousHash, i);
        
        if (t.hash !== newHash || t.index !== i || t.previousHash !== previousHash) {
          await updateDoc(doc(db, path, t.id), {
            hash: newHash,
            previousHash,
            index: i
          });
        }
        previousHash = newHash;
      }
    } catch (error) {
      console.error("Error repairing integrity:", error);
    }
  },

  async recalculateAsset(uid: string, symbol: string) {
    const transactionsPath = `users/${uid}/transactions`;
    const assetsPath = `users/${uid}/assets`;
    const dividendsPath = `users/${uid}/dividends`;
    
    try {
      // Get Transactions
      const q = query(collection(db, transactionsPath), where('symbol', '==', symbol));
      const querySnapshot = await getDocs(q);
      const transactions = querySnapshot.docs.map(doc => doc.data() as Transaction);
      
      // Get Dividends
      const divQ = query(collection(db, dividendsPath), where('symbol', '==', symbol));
      const divSnap = await getDocs(divQ);
      const dividends = divSnap.docs.map(doc => doc.data() as Dividend);
      
      if (transactions.length === 0) {
        const assetQ = query(collection(db, assetsPath), where('symbol', '==', symbol));
        const assetSnap = await getDocs(assetQ);
        if (!assetSnap.empty) {
          await deleteDoc(doc(db, assetsPath, assetSnap.docs[0].id));
        }
        return;
      }

      // Posição/PM pelo núcleo puro testado (computePositions): venda
      // parcial mantém PM, venda maior que a posição não gera custo
      // negativo nem PM dobrado na recompra, NaN não propaga.
      const sortedTransactions = [...transactions].sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
      );
      const acquisitionDate = sortedTransactions[0].date;
      const computed = computePositions(sortedTransactions).find(
        (p) => p.symbol === symbol.toUpperCase(),
      );
      const totalQuantity = computed?.quantity ?? 0;
      const totalCost = computed?.totalCost ?? 0;
      const averagePrice = computed?.averagePrice ?? 0;
      const today = todayInSaoPaulo();

      // Proventos recebidos do ativo: eventos deduplicados B3 x brapi,
      // posição na data-com, amount já é o total (sem dupla
      // multiplicação e sem dobrar o mesmo provento das duas fontes).
      const totalDividends = buildIncomeEvents(dividends, sortedTransactions, today)
        .filter((e) => e.kind === 'recebido')
        .reduce((acc, e) => acc + e.total, 0);

      const nextDividend = buildIncomeEvents(dividends, sortedTransactions, today)
        .filter((e) => e.kind === 'anunciado')
        .sort((a, b) => (a.paymentDate < b.paymentDate ? -1 : 1))[0];

      const assetQ = query(collection(db, assetsPath), where('symbol', '==', symbol));
      const assetSnap = await getDocs(assetQ);

      const existingAsset = !assetSnap.empty ? assetSnap.docs[0].data() as Asset : null;
      const currentPrice = existingAsset?.currentPrice || sortedTransactions[sortedTransactions.length - 1].price;

      // YoC/DY gravados seguem a mesma regra das telas: base completa +
      // 12 meses, senão 0 (a tela mostra "—"/base incompleta pelo
      // cálculo ao vivo; nunca percentual de base parcial/abertura sem
      // custo real).
      const yieldOnCost =
        computeYieldOnCost({
          dividends,
          transactions: sortedTransactions,
          totalCost,
          today,
          symbol,
        }).pct ?? 0;
      const dividendYield =
        dividendYield12m({
          dividends,
          transactions: sortedTransactions,
          currentPrice,
          today,
          symbol,
        }).pct ?? 0;

      const assetData: any = sanitizeAssetData({
        symbol,
        name: existingAsset?.name || symbol,
        type: inferAssetType(symbol, existingAsset?.name),
        quantity: totalQuantity,
        averagePrice,
        currentPrice,
        acquisitionDate,
        lastUpdated: existingAsset?.lastUpdated || new Date().toISOString(),
        quoteMissing: existingAsset?.quoteMissing ?? false,
        lastQuoteAt: existingAsset?.lastQuoteAt ?? null,
        yieldOnCost,
        dividendYield,
        totalDividends,
        nextDividend: nextDividend ? { amount: nextDividend.total, date: nextDividend.paymentDate } : null,
        indicators: existingAsset?.indicators || null,
        checklist: existingAsset?.checklist || null
      });

      if (assetData.quantity <= 0) {
        if (!assetSnap.empty) {
          await deleteDoc(doc(db, assetsPath, assetSnap.docs[0].id));
        }
      } else {
        if (assetSnap.empty) {
          await addDoc(collection(db, assetsPath), assetData);
        } else {
          await updateDoc(doc(db, assetsPath, assetSnap.docs[0].id), assetData);
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, assetsPath);
    }
  },

  async addDividend(uid: string, dividend: Omit<Dividend, 'id'>) {
    const path = `users/${uid}/dividends`;
    try {
      // Check for duplicate before adding manually
      const dDate = new Date(dividend.date).toISOString().split('T')[0];
      const q = query(
        collection(db, path), 
        where('symbol', '==', dividend.symbol),
        where('status', '==', dividend.status)
      );
      const snap = await getDocs(q);
      const alreadyExists = snap.docs.some(doc => {
        const data = doc.data() as Dividend;
        return new Date(data.date).toISOString().split('T')[0] === dDate && 
               Math.abs(data.amount - dividend.amount) < 0.0001;
      });

      if (alreadyExists) {
        console.log(`Dividend already exists for ${dividend.symbol} on ${dDate}`);
        return null;
      }

      const docRef = await addDoc(collection(db, path), {
        ...dividend,
        createdAt: new Date().toISOString()
      });
      await this.recalculateAsset(uid, dividend.symbol);
      return docRef.id;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async addReport(uid: string, report: Omit<Report, 'id'>) {
    const path = `users/${uid}/reports`;
    try {
      const docRef = await addDoc(collection(db, path), report);
      return docRef.id;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async updateAssetPrices(
    uid: string,
    prices: { symbol: string, price: number, updatedAt?: string | null }[],
    missingSymbols: string[] = [],
  ) {
    const assetsPath = `users/${uid}/assets`;
    try {
      const q = query(collection(db, assetsPath));
      const querySnapshot = await getDocs(q);
      
      for (const assetDoc of querySnapshot.docs) {
        const assetData = assetDoc.data() as Asset;
        const priceUpdate = prices.find(p => p.symbol === assetData.symbol);
        
        if (priceUpdate) {
          await updateDoc(doc(db, assetsPath, assetDoc.id), {
            currentPrice: priceUpdate.price,
            quoteMissing: false,
            lastQuoteAt: priceUpdate.updatedAt || new Date().toISOString(),
            lastUpdated: new Date().toISOString()
          });
        } else if (missingSymbols.includes(assetData.symbol.toUpperCase())) {
          // Sem cotação nova: sinalizar SEM apagar currentPrice/
          // lastQuoteAt — a tela usa a última cotação, rotulada com a
          // data, em posição, lucro e total (consistente).
          await updateDoc(doc(db, assetsPath, assetDoc.id), { quoteMissing: true });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, assetsPath);
    }
  },

  async updateAsset(uid: string, assetId: string, data: Partial<Asset>) {
    const path = `users/${uid}/assets/${assetId}`;
    try {
      await updateDoc(doc(db, `users/${uid}/assets`, assetId), {
        ...data,
        lastUpdated: new Date().toISOString()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  async deleteAsset(uid: string, assetId: string, symbol: string) {
    const assetPath = `users/${uid}/assets/${assetId}`;
    const transactionsPath = `users/${uid}/transactions`;
    try {
      // Delete the asset
      await deleteDoc(doc(db, `users/${uid}/assets`, assetId));
      
      // Delete all transactions for this symbol
      const q = query(collection(db, transactionsPath), where('symbol', '==', symbol));
      const querySnapshot = await getDocs(q);
      for (const tDoc of querySnapshot.docs) {
        await deleteDoc(doc(db, transactionsPath, tDoc.id));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, assetPath);
    }
  },

  async updateAssetIndicators(uid: string, indicators: { symbol: string, indicators: any, checklist?: any }[]) {
    const assetsPath = `users/${uid}/assets`;
    try {
      const q = query(collection(db, assetsPath));
      const querySnapshot = await getDocs(q);
      
      for (const assetDoc of querySnapshot.docs) {
        const assetData = assetDoc.data() as Asset;
        const indicatorUpdate = indicators.find(p => p.symbol === assetData.symbol);
        
        if (indicatorUpdate) {
          await updateDoc(doc(db, assetsPath, assetDoc.id), {
            indicators: indicatorUpdate.indicators,
            checklist: indicatorUpdate.checklist || null
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, assetsPath);
    }
  },

  async syncDividends(uid: string, predictions: Partial<Dividend>[]) {
    const path = `users/${uid}/dividends`;
    const assetsPath = `users/${uid}/assets`;
    try {
      const existingQ = query(collection(db, path));
      const existingSnap = await getDocs(existingQ);
      const existingDocs = existingSnap.docs.map(doc => ({ id: doc.id, ...(doc.data() as Dividend) }));

      const assetsSnap = await getDocs(query(collection(db, assetsPath)));
      const assets = assetsSnap.docs.map(doc => doc.data() as Asset);

      const updatedSymbols = new Set<string>();
      let newDividendsCount = 0;
      let updatedDividendsCount = 0;

      for (const p of predictions) {
        if (!p.symbol || !p.amountPerShare || !p.date) continue;
        
        const asset = assets.find(a => a.symbol === p.symbol);
        if (asset?.acquisitionDate) {
          const aDate = new Date(asset.acquisitionDate).getTime();
          const pDateMs = new Date(p.date).getTime();
          if (pDateMs < aDate) continue;
        }

        const pDate = new Date(p.date).toISOString().split('T')[0];
        const pStatus = p.status || 'PREDICTED';
        
        // Chave de duplicata: símbolo + data + tipo. Um DIVIDENDO e um JCP
        // pagos no mesmo dia são proventos distintos e não podem se sobrescrever.
        const existing = existingDocs.find(d =>
          d.symbol === p.symbol &&
          new Date(d.date).toISOString().split('T')[0] === pDate &&
          (d.type || 'DIVIDEND') === (p.type || 'DIVIDEND')
        );

        // Provento importado do extrato oficial é fato registrado: a
        // sincronização da brapi nunca sobrescreve nem duplica ele.
        if (existing?.source?.startsWith('b3')) continue;

        if (!existing) {
          await addDoc(collection(db, path), {
            symbol: p.symbol,
            amount: (p.amountPerShare || 0) * (asset?.quantity || 0),
            amountPerShare: p.amountPerShare,
            quantity: asset?.quantity || 0,
            date: p.date,
            dataCom: p.dataCom || null,
            dataEx: p.dataEx || null,
            type: p.type || 'DIVIDEND',
            status: pStatus,
            source: 'brapi',
            createdAt: new Date().toISOString()
          });
          updatedSymbols.add(p.symbol);
          newDividendsCount++;
        } else {
          const statusPriority = { 'PAID': 3, 'ANNOUNCED': 2, 'PREDICTED': 1 };
          const currentPriority = statusPriority[existing.status as keyof typeof statusPriority] || 0;
          const newPriority = statusPriority[pStatus as keyof typeof statusPriority] || 0;

          if (newPriority > currentPriority || (newPriority === currentPriority && Math.abs(existing.amountPerShare - p.amountPerShare) > 0.0001)) {
            await updateDoc(doc(db, path, existing.id), {
              amount: (p.amountPerShare || existing.amountPerShare || 0) * (asset?.quantity || existing.quantity || 0),
              amountPerShare: p.amountPerShare || existing.amountPerShare || 0,
              quantity: asset?.quantity || existing.quantity || 0,
              dataCom: p.dataCom || existing.dataCom || null,
              dataEx: p.dataEx || existing.dataEx || null,
              type: p.type || existing.type || 'DIVIDEND',
              status: pStatus,
              source: 'brapi',
              updatedAt: new Date().toISOString()
            });
            updatedSymbols.add(p.symbol);
            updatedDividendsCount++;
          }
        }
      }

      for (const symbol of updatedSymbols) {
        await this.recalculateAsset(uid, symbol);
      }

      return newDividendsCount + updatedDividendsCount;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
      return 0;
    }
  },

  async cleanDuplicateDividends(uid: string) {
    const path = `users/${uid}/dividends`;
    const assetsPath = `users/${uid}/assets`;
    try {
      const q = query(collection(db, path));
      const snap = await getDocs(q);
      const docs = snap.docs.map(doc => ({ id: doc.id, ...(doc.data() as Dividend) }));
      
      const assetsSnap = await getDocs(query(collection(db, assetsPath)));
      const assets = assetsSnap.docs.map(doc => doc.data() as Asset);

      const seen = new Map<string, string>(); // key: symbol-date, value: id
      const toDelete: string[] = [];
      const symbolsToRecalculate = new Set<string>();

      // Sort by status priority to keep the best one
      const statusPriority = { 'PAID': 3, 'ANNOUNCED': 2, 'PREDICTED': 1 };
      docs.sort((a, b) => {
        const pA = statusPriority[a.status as keyof typeof statusPriority] || 0;
        const pB = statusPriority[b.status as keyof typeof statusPriority] || 0;
        return pB - pA;
      });

      for (const d of docs) {
        const date = new Date(d.date).toISOString().split('T')[0];
        // Mesma chave de syncDividends: símbolo + data + tipo.
        const key = `${d.symbol}-${date}-${d.type || 'DIVIDEND'}`;
        
        // Check if dividend is before acquisition date
        const asset = assets.find(a => a.symbol === d.symbol);
        if (asset?.acquisitionDate) {
          const aDate = new Date(asset.acquisitionDate).getTime();
          const dDateMs = new Date(d.date).getTime();
          if (dDateMs < aDate) {
            toDelete.push(d.id);
            symbolsToRecalculate.add(d.symbol);
            continue;
          }
        }

        if (seen.has(key)) {
          toDelete.push(d.id);
          symbolsToRecalculate.add(d.symbol);
        } else {
          seen.set(key, d.id);
        }
      }

      for (const id of toDelete) {
        await deleteDoc(doc(db, path, id));
      }

      for (const symbol of symbolsToRecalculate) {
        await this.recalculateAsset(uid, symbol);
      }

      return toDelete.length;
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
      return 0;
    }
  },

  async verifyIntegrity(uid: string): Promise<boolean> {
    const path = `users/${uid}/transactions`;
    try {
      const q = query(collection(db, path));
      const querySnapshot = await getDocs(q);
      const transactions = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Transaction)).sort((a, b) => a.index - b.index);
      
      if (transactions.length === 0) return true;

      let previousHash = '';
      for (let i = 0; i < transactions.length; i++) {
        const t = transactions[i];
        const calculatedHash = await generateHash(`${t.symbol}-${t.type}-${t.quantity}-${t.price}-${t.date}`, previousHash, i);
        if (t.hash !== calculatedHash || t.index !== i || (i > 0 && t.previousHash !== previousHash)) {
          console.error(`Integrity failure for transaction ${t.id} at index ${i}:`, {
            storedHash: t.hash,
            calculatedHash,
            storedIndex: t.index,
            expectedIndex: i,
            storedPrevHash: t.previousHash,
            expectedPrevHash: previousHash
          });
          return false;
        }
        previousHash = t.hash;
      }
      return true;
    } catch (error) {
      console.error("Integrity check error:", error);
      return false;
    }
  },

  async bulkAddTransactions(uid: string, transactions: Omit<Transaction, 'id' | 'hash' | 'previousHash' | 'index'>[]) {
    const path = `users/${uid}/transactions`;
    const symbolsToRecalculate = new Set<string>();
    
    try {
      const q = query(collection(db, path));
      const snap = await getDocs(q);
      const existingTransactions = snap.docs.map(d => d.data() as Transaction);
      let index = existingTransactions.length > 0 ? Math.max(...existingTransactions.map(t => t.index)) + 1 : 0;
      let previousHash = '';
      
      if (index > 0) {
        const lastTx = existingTransactions.sort((a, b) => b.index - a.index)[0];
        previousHash = lastTx.hash;
      }

      for (const t of transactions) {
        // AI Verification for each transaction in bulk
        let aiVerified = false;
        let verificationReason = "Não auditado em lote";
        
        try {
          // Only verify if we have few transactions to avoid quota issues
          if (transactions.length <= 10) {
            const verification = await geminiService.verifyTransactionWithAI(t as any);
            aiVerified = verification.isValid;
            verificationReason = verification.reason;
          }
        } catch (e) {
          console.warn("AI verification failed for bulk transaction, skipping...", e);
        }

        const hash = await generateHash(`${t.symbol}-${t.type}-${t.quantity}-${t.price}-${t.date}`, previousHash, index);
        const fullTransaction = { 
          ...t, 
          hash, 
          previousHash, 
          index,
          isAIVerified: aiVerified,
          verificationReason
        };
        await addDoc(collection(db, path), fullTransaction);
        symbolsToRecalculate.add(t.symbol);
        previousHash = hash;
        index++;
      }
      
      for (const symbol of symbolsToRecalculate) {
        await this.recalculateAsset(uid, symbol);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  },

  /**
   * Importação determinística do livro-razão (extrato oficial B3 ou CSV
   * genérico — ver src/lib/ledger). Sem verificação por IA: a fonte é o
   * arquivo oficial e o parser é determinístico. Deduplicação idempotente
   * por importKey + assinatura de conteúdo: reimportar o mesmo arquivo
   * não grava nada. Depois de gravar, a cadeia de hashes é reparada em
   * ordem cronológica e os ativos afetados são recalculados.
   */
  async importLedger(
    uid: string,
    importedTransactions: ImportedTransaction[],
    importedDividends: ImportedDividend[],
  ): Promise<{
    addedTransactions: number;
    /** Destas, quantas são abertura de carteira (b3-abertura:*). */
    addedOpeningTransactions: number;
    duplicateTransactions: number;
    addedDividends: number;
    duplicateDividends: number;
  }> {
    const txPath = `users/${uid}/transactions`;
    const divPath = `users/${uid}/dividends`;
    try {
      const [txSnap, divSnap] = await Promise.all([
        getDocs(collection(db, txPath)),
        getDocs(collection(db, divPath)),
      ]);
      const existingTx = txSnap.docs.map((d) => d.data() as Transaction);
      const existingDiv = divSnap.docs.map((d) => d.data() as Dividend);

      const txFilter = filterNewTransactions(importedTransactions, existingTx);
      const divFilter = filterNewDividends(importedDividends, existingDiv);

      const freshTx = [...txFilter.fresh].sort((a, b) =>
        a.date === b.date ? 0 : a.date < b.date ? -1 : 1,
      );
      let index =
        existingTx.length > 0 ? Math.max(...existingTx.map((t) => t.index)) + 1 : 0;
      let previousHash =
        index > 0
          ? [...existingTx].sort((a, b) => b.index - a.index)[0]!.hash
          : '';

      const symbolsToRecalculate = new Set<string>();
      for (const t of freshTx) {
        // Meio-dia UTC: a data exibida no Brasil é a do extrato, sem
        // virar o dia anterior pelo fuso.
        const date = `${t.date}T12:00:00.000Z`;
        const hash = await generateHash(
          `${t.symbol}-${t.type}-${t.quantity}-${t.price}-${date}`,
          previousHash,
          index,
        );
        await addDoc(collection(db, txPath), {
          symbol: t.symbol,
          type: t.type,
          quantity: t.quantity,
          price: t.price,
          fees: t.fees,
          date,
          hash,
          previousHash,
          index,
          source: t.source,
          importKey: t.importKey,
          eventType: t.eventType,
          ...(t.costBasisKnown != null ? { costBasisKnown: t.costBasisKnown } : {}),
          ...(t.institution ? { institution: t.institution } : {}),
          ...(t.rawMovement ? { rawMovement: t.rawMovement } : {}),
          isAIVerified: false,
          verificationReason: t.importKey.startsWith('b3-abertura:')
            ? t.costBasisKnown === false
              ? 'Abertura de carteira a partir da posição consolidada da B3 (diferença reconciliada, preço de fechamento sem custo real)'
              : 'Abertura de carteira a partir da posição consolidada da B3 (diferença reconciliada, preço médio confirmado na prévia)'
            : `Importado de ${t.source} (extrato oficial, sem IA)`,
        });
        symbolsToRecalculate.add(t.symbol);
        previousHash = hash;
        index++;
      }

      for (const d of divFilter.fresh) {
        await addDoc(collection(db, divPath), {
          symbol: d.symbol,
          amount: d.amount,
          amountPerShare: d.amountPerShare,
          quantity: d.quantity,
          date: `${d.date}T12:00:00.000Z`,
          type: d.type,
          status: d.status,
          source: d.source,
          importKey: d.importKey,
          ...(d.institution ? { institution: d.institution } : {}),
          createdAt: new Date().toISOString(),
        });
        symbolsToRecalculate.add(d.symbol);
      }

      if (freshTx.length > 0) {
        await this.repairIntegrity(uid);
      }
      // Só recalcula ativo que tem transação (provento sozinho não cria ativo).
      const symbolsWithTx = new Set([
        ...existingTx.map((t) => t.symbol),
        ...freshTx.map((t) => t.symbol),
      ]);
      for (const symbol of symbolsToRecalculate) {
        if (symbolsWithTx.has(symbol)) {
          await this.recalculateAsset(uid, symbol);
        }
      }

      return {
        addedTransactions: freshTx.length,
        addedOpeningTransactions: freshTx.filter((t) =>
          t.importKey.startsWith('b3-abertura:'),
        ).length,
        duplicateTransactions: txFilter.duplicates.length,
        addedDividends: divFilter.fresh.length,
        duplicateDividends: divFilter.duplicates.length,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, txPath);
      throw error;
    }
  },

  /**
   * Correção guiada do diff (rodada 2): grava UMA transação auditável de
   * origem 'ajuste-conferencia' — nunca edita histórico. Sem verificação
   * por IA: é decisão explícita do usuário a partir da posição oficial.
   * Repara a cadeia de hashes em ordem cronológica, como a importação,
   * e recalcula o ativo. Desfazer = lançar a inversa (buildInverseCorrection).
   */
  async applyCorrection(
    uid: string,
    correction: ImportedTransaction & { note: string },
  ): Promise<string> {
    const txPath = `users/${uid}/transactions`;
    try {
      const txSnap = await getDocs(collection(db, txPath));
      const existingTx = txSnap.docs.map((d) => d.data() as Transaction);
      const index =
        existingTx.length > 0 ? Math.max(...existingTx.map((t) => t.index)) + 1 : 0;
      const previousHash =
        index > 0 ? [...existingTx].sort((a, b) => b.index - a.index)[0]!.hash : '';
      // Meio-dia UTC, como na importação: o dia exibido é o do ajuste.
      const date = `${correction.date}T12:00:00.000Z`;
      const hash = await generateHash(
        `${correction.symbol}-${correction.type}-${correction.quantity}-${correction.price}-${date}`,
        previousHash,
        index,
      );
      const docRef = await addDoc(collection(db, txPath), {
        symbol: correction.symbol,
        type: correction.type,
        quantity: correction.quantity,
        price: correction.price,
        fees: correction.fees,
        date,
        hash,
        previousHash,
        index,
        source: correction.source,
        importKey: correction.importKey,
        eventType: correction.eventType,
        ...(correction.costBasisKnown != null
          ? { costBasisKnown: correction.costBasisKnown }
          : {}),
        isAIVerified: false,
        verificationReason: correction.note,
      });
      await this.repairIntegrity(uid);
      await this.recalculateAsset(uid, correction.symbol);
      return docRef.id;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, txPath);
      throw error;
    }
  },

  async clearPortfolio(uid: string) {
    try {
      const collections = ['assets', 'transactions', 'dividends', 'reports'];
      for (const col of collections) {
        const path = `users/${uid}/${col}`;
        const q = query(collection(db, path));
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          await deleteDoc(doc(db, path, d.id));
        }
      }
    } catch (error) {
      console.error("Error clearing portfolio:", error);
    }
  },

  async detectInconsistencies(uid: string) {
    const assetsPath = `users/${uid}/assets`;
    const txPath = `users/${uid}/transactions`;
    
    try {
      const assetsSnap = await getDocs(collection(db, assetsPath));
      const txSnap = await getDocs(collection(db, txPath));
      
      const assets = assetsSnap.docs.map(d => d.data() as Asset);
      const txs = txSnap.docs.map(d => d.data() as Transaction);
      
      return await geminiService.detectPortfolioInconsistencies(assets, txs);
    } catch (error) {
      console.error("Error detecting inconsistencies:", error);
      return { hasInconsistencies: false, issues: ["Erro ao conectar com o serviço de auditoria."], suggestions: [] };
    }
  },

  async registrarEvento(userId: string, evento: string) {
    const path = 'eventos';
    try {
      await addDoc(collection(db, path), {
        userId,
        evento,
        timestamp: serverTimestamp()
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  },

  /**
   * Feedback do usuário (rodada 6) — grava na coleção `eventos`, que as
   * regras JÁ publicadas permitem: usuário autenticado cria doc com o
   * próprio userId e só admin lê (ninguém lê o feedback dos outros, nem o
   * próprio depois de enviado). Campos extras (tipo/mensagem) são aceitos
   * pelas regras atuais. Retorna false se inválido ou se a gravação falhar.
   */
  async registrarFeedback(
    userId: string,
    input: { tipo?: unknown; mensagem?: unknown },
  ): Promise<boolean> {
    const clean = sanitizeFeedback(input);
    if (!clean) return false;
    try {
      await addDoc(collection(db, 'eventos'), {
        userId,
        evento: 'feedback',
        tipo: clean.tipo,
        mensagem: clean.mensagem,
        timestamp: serverTimestamp(),
      });
      return true;
    } catch (error) {
      console.error('Feedback não gravado:', error);
      return false;
    }
  },

  /**
   * Marco de ativação do beta (importou/conferiu/viu proventos/recebeu
   * resumo) — SÓ com consentimento de medição no perfil e só na 1ª vez.
   * Grava o marco no perfil (ativacao) e um doc em `eventos` (leitura só
   * admin). Sem consentimento, não grava nada. Nunca quebra o fluxo:
   * erro aqui é só log.
   */
  async registrarAtivacao(userId: string, evento: ActivationEvent): Promise<void> {
    try {
      const profile = await this.getUserProfile(userId).catch(() => null);
      if (!profile) return;
      if (!shouldRecordActivation(profile.ativacao, evento, profile.medicaoConsentimento)) {
        return;
      }
      const at = new Date().toISOString();
      await this.updateProfileSettings(userId, {
        ativacao: recordActivation(profile.ativacao, evento, at),
      });
      await addDoc(collection(db, 'eventos'), {
        userId,
        evento: `ativacao_${evento}`,
        timestamp: serverTimestamp(),
      });
    } catch (error) {
      console.error('Ativação não registrada:', error);
    }
  }
};
