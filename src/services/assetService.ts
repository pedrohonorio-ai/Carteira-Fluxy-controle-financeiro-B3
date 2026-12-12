import { geminiService } from './geminiService';
import { db, auth } from '../firebase';
import { doc, getDoc, setDoc, collection, getDocs } from 'firebase/firestore';
import { OperationType, handleFirestoreError } from './portfolioService';

export interface B3Asset {
  ticker: string;
  name: string;
  type: 'STOCK' | 'FII' | 'ETF' | 'BDR';
}

// Initial common B3 assets for instant autocomplete
const INITIAL_ASSETS: B3Asset[] = [
  { ticker: 'PETR4', name: 'Petrobras PN', type: 'STOCK' },
  { ticker: 'PETR3', name: 'Petrobras ON', type: 'STOCK' },
  { ticker: 'VALE3', name: 'Vale ON', type: 'STOCK' },
  { ticker: 'ITUB4', name: 'Itaú Unibanco PN', type: 'STOCK' },
  { ticker: 'BBDC4', name: 'Bradesco PN', type: 'STOCK' },
  { ticker: 'BBAS3', name: 'Banco do Brasil ON', type: 'STOCK' },
  { ticker: 'ABEV3', name: 'Ambev ON', type: 'STOCK' },
  { ticker: 'MGLU3', name: 'Magazine Luiza ON', type: 'STOCK' },
  { ticker: 'VIIA3', name: 'Via ON', type: 'STOCK' },
  { ticker: 'B3SA3', name: 'B3 ON', type: 'STOCK' },
  { ticker: 'ELET3', name: 'Eletrobras ON', type: 'STOCK' },
  { ticker: 'ELET6', name: 'Eletrobras PNB', type: 'STOCK' },
  { ticker: 'WEGE3', name: 'WEG ON', type: 'STOCK' },
  { ticker: 'RENT3', name: 'Localiza ON', type: 'STOCK' },
  { ticker: 'SUZB3', name: 'Suzano ON', type: 'STOCK' },
  { ticker: 'JBSS3', name: 'JBS ON', type: 'STOCK' },
  { ticker: 'RAIL3', name: 'Rumo ON', type: 'STOCK' },
  { ticker: 'GGBR4', name: 'Gerdau PN', type: 'STOCK' },
  { ticker: 'CSNA3', name: 'Siderúrgica Nacional ON', type: 'STOCK' },
  { ticker: 'HAPV3', name: 'Hapvida ON', type: 'STOCK' },
  
  // FIIs
  { ticker: 'MXRF11', name: 'Maxi Renda FII', type: 'FII' },
  { ticker: 'HGLG11', name: 'CGHG Logística FII', type: 'FII' },
  { ticker: 'XPLG11', name: 'XP Log FII', type: 'FII' },
  { ticker: 'KNRI11', name: 'Kinea Renda Imobiliária FII', type: 'FII' },
  { ticker: 'VISC11', name: 'Vinci Shopping Centers FII', type: 'FII' },
  { ticker: 'BTLG11', name: 'BTG Pactual Logística FII', type: 'FII' },
  { ticker: 'XPML11', name: 'XP Malls FII', type: 'FII' },
  { ticker: 'HGRU11', name: 'CSHG Renda Urbana FII', type: 'FII' },
  { ticker: 'IRDM11', name: 'Iridium Recebíveis Imobiliários FII', type: 'FII' },
  { ticker: 'CPTS11', name: 'Capitânia Securities II FII', type: 'FII' },
  { ticker: 'BCFF11', name: 'BTG Pactual Fundo de Fundos FII', type: 'FII' },
  { ticker: 'VILG11', name: 'Vinci Logística FII', type: 'FII' },
  { ticker: 'BRCR11', name: 'BTG Pactual Corporate Office Fund FII', type: 'FII' },
  { ticker: 'JSRE11', name: 'JS Real Estate Multigestão FII', type: 'FII' },
  { ticker: 'RECT11', name: 'UBS (Brasil) Recebíveis Imobiliários FII', type: 'FII' },
  
  // ETFs
  { ticker: 'BOVA11', name: 'iShares Ibovespa Fundo de Índice', type: 'ETF' },
  { ticker: 'IVVB11', name: 'iShares S&P 500 Fundo de Índice', type: 'ETF' },
  { ticker: 'SMAL11', name: 'iShares BM&FBovespa Small Cap Fundo de Índice', type: 'ETF' },
  { ticker: 'HASH11', name: 'Hashdex Nasdaq Crypto Index Fundo de Índice', type: 'ETF' },
  { ticker: 'DIVO11', name: 'It Now IDIV Fundo de Índice', type: 'ETF' },
  
  // BDRs
  { ticker: 'AAPL34', name: 'Apple Inc. BDR', type: 'BDR' },
  { ticker: 'GOGL34', name: 'Alphabet Inc. BDR', type: 'BDR' },
  { ticker: 'AMZO34', name: 'Amazon.com Inc. BDR', type: 'BDR' },
  { ticker: 'MSFT34', name: 'Microsoft Corp. BDR', type: 'BDR' },
  { ticker: 'TSLA34', name: 'Tesla Inc. BDR', type: 'BDR' },
  { ticker: 'MELI34', name: 'MercadoLibre Inc. BDR', type: 'BDR' },
  { ticker: 'NVDC34', name: 'NVIDIA Corp. BDR', type: 'BDR' },
  { ticker: 'META34', name: 'Meta Platforms Inc. BDR', type: 'BDR' },
];

let cachedAssets: B3Asset[] = [...INITIAL_ASSETS];
let isLoadedFromFirebase = false;

export const assetService = {
  async loadAssets(): Promise<B3Asset[]> {
    if (isLoadedFromFirebase) return cachedAssets;

    try {
      const snap = await getDocs(collection(db, 'b3_assets'));
      if (!snap.empty) {
        const firebaseAssets = snap.docs.map(doc => doc.data() as B3Asset);
        // Merge with initial, avoiding duplicates
        const tickerSet = new Set(INITIAL_ASSETS.map(a => a.ticker));
        const uniqueFirebase = firebaseAssets.filter(a => !tickerSet.has(a.ticker));
        cachedAssets = [...INITIAL_ASSETS, ...uniqueFirebase];
        isLoadedFromFirebase = true;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'b3_assets');
    }

    return cachedAssets;
  },

  async searchAssets(query: string): Promise<B3Asset[]> {
    await this.loadAssets();
    const term = query.toUpperCase().trim();
    if (term.length < 2) return [];

    // 1. Search in local cache
    const localResults = cachedAssets.filter(a => 
      a.ticker.includes(term) || 
      a.name.toUpperCase().includes(term)
    ).slice(0, 5);

    // 2. If we have exact ticker match or enough results, return
    if (localResults.length >= 3) return localResults;

    // 3. Fallback to Gemini for natural language or missing assets
    try {
      const geminiResults = await geminiService.searchB3Asset(query);
      
      // Convert Gemini results to B3Asset format and add to cache if new
      const newAssets: B3Asset[] = [];
      geminiResults.forEach(g => {
        const existing = cachedAssets.find(a => a.ticker === g.symbol);
        if (!existing) {
          const newAsset: B3Asset = {
            ticker: g.symbol,
            name: g.name,
            type: g.type as any
          };
          newAssets.push(newAsset);
          cachedAssets.push(newAsset);
          
          // Optionally save to Firebase for future users
          this.saveAssetToFirebase(newAsset);
        }
      });

      // Combine and return unique results
      const combined = [...localResults];
      geminiResults.forEach(g => {
        if (!combined.find(c => c.ticker === g.symbol)) {
          combined.push({
            ticker: g.symbol,
            name: g.name,
            type: g.type as any
          });
        }
      });

      return combined.slice(0, 5);
    } catch (error) {
      console.error("Error searching with Gemini:", error);
      return localResults;
    }
  },

  async saveAssetToFirebase(asset: B3Asset) {
    try {
      await setDoc(doc(db, 'b3_assets', asset.ticker), asset);
    } catch (error) {
      // Catálogo compartilhado: só admin grava (regras do Firestore).
      // Usuário comum ignora a negação — o ativo continua no cache em memória.
      console.warn(`Não foi possível salvar ${asset.ticker} no catálogo compartilhado:`, error);
    }
  },

  validateTicker(ticker: string): boolean {
    return cachedAssets.some(a => a.ticker === ticker.toUpperCase().trim());
  }
};
