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

      let totalQuantity = 0;
      let totalCost = 0;
      
      const sortedTransactions = transactions.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      const acquisitionDate = sortedTransactions[0].date;

      for (const t of sortedTransactions) {
        if (t.type === 'BUY') {
          totalCost += t.quantity * t.price;
          totalQuantity += t.quantity;
        } else {
          const avgPrice = totalQuantity > 0 ? totalCost / totalQuantity : 0;
          totalQuantity -= t.quantity;
          totalCost = totalQuantity * avgPrice;
        }
      }

      const averagePrice = totalQuantity > 0 ? totalCost / totalQuantity : 0;
      
      const aDate = new Date(acquisitionDate).getTime();
      
      // Calculate Total Dividends received based on quantity at the time
      let totalDividends = 0;
      const paidDividends = dividends.filter(d => d.status === 'PAID' && new Date(d.date).getTime() >= aDate);
      
      for (const div of paidDividends) {
        const divDate = new Date(div.date).getTime();
        // Calculate quantity at the time of dividend
        const qtyAtTime = sortedTransactions
          .filter(t => new Date(t.date).getTime() <= divDate)
          .reduce((acc, t) => t.type === 'BUY' ? acc + t.quantity : acc - t.quantity, 0);
        
        if (qtyAtTime > 0) {
          const perShare = div.amountPerShare || (div.quantity > 0 ? div.amount / div.quantity : div.amount);
          totalDividends += perShare * qtyAtTime;
        }
      }
      
      const nextDividend = dividends
        .filter(d => (d.status === 'PREDICTED' || d.status === 'ANNOUNCED') && 
                     new Date(d.date) >= new Date() &&
                     new Date(d.date).getTime() >= aDate)
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0];

      // Calculate Yield on Cost (Historical: total dividends / total cost)
      const yieldOnCost = totalCost > 0 ? (totalDividends / totalCost) * 100 : 0;
      
      // Calculate Annual Dividend Yield (Last 12 months dividends / current price)
      const oneYearAgo = new Date();
      oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
      const last12MonthsDividends = dividends
        .filter(d => d.status === 'PAID' && 
                     new Date(d.date) >= oneYearAgo &&
                     new Date(d.date).getTime() >= aDate)
        .reduce((acc, d) => acc + (d.amountPerShare || (d.quantity > 0 ? d.amount / d.quantity : d.amount)), 0);
      
      const assetQ = query(collection(db, assetsPath), where('symbol', '==', symbol));
      const assetSnap = await getDocs(assetQ);
      
      const existingAsset = !assetSnap.empty ? assetSnap.docs[0].data() as Asset : null;
      const currentPrice = existingAsset?.currentPrice || sortedTransactions[sortedTransactions.length - 1].price;
      
      const dividendYield = currentPrice > 0 ? (last12MonthsDividends / currentPrice) * 100 : 0;
      
      const assetData: any = sanitizeAssetData({
        symbol,
        name: existingAsset?.name || symbol,
        type: symbol.length === 5 || symbol.endsWith('11') ? 'FII' : 'STOCK',
        quantity: totalQuantity,
        averagePrice,
        currentPrice,
        acquisitionDate,
        lastUpdated: existingAsset?.lastUpdated || new Date().toISOString(),
        yieldOnCost,
        dividendYield,
        totalDividends,
        nextDividend: nextDividend ? { amount: nextDividend.amount, date: nextDividend.date } : null,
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

  async updateAssetPrices(uid: string, prices: { symbol: string, price: number }[]) {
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
            lastUpdated: new Date().toISOString()
          });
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
            checklist: indicatorUpdate.checklist || null,
            lastUpdated: new Date().toISOString()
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
        
        const existing = existingDocs.find(d => 
          d.symbol === p.symbol && 
          new Date(d.date).toISOString().split('T')[0] === pDate
        );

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
        const key = `${d.symbol}-${date}`;
        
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
  }
};
