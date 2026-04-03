import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import axios from "axios";
import * as cheerio from "cheerio";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Helper to fetch from Yahoo Finance (Scraping)
  async function fetchYahooDividends(symbol: string) {
    try {
      const ticker = symbol.includes('.') ? symbol : `${symbol}.SA`;
      const url = `https://finance.yahoo.com/quote/${ticker}/history?filter=div`;
      const { data } = await axios.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
      });
      const $ = cheerio.load(data);
      const dividends: any[] = [];
      
      $('table[data-test="historical-prices"] tbody tr').each((_, row) => {
        const columns = $(row).find('td');
        if (columns.length === 2 && $(columns[1]).text().includes('Dividend')) {
          const dateStr = $(columns[0]).text();
          const amountStr = $(columns[1]).text().split(' ')[0];
          const date = new Date(dateStr);
          const amount = parseFloat(amountStr.replace(',', '.'));
          
          if (!isNaN(date.getTime()) && !isNaN(amount)) {
            dividends.push({
              symbol: symbol.replace('.SA', ''),
              date: date.toISOString().split('T')[0],
              amount,
              type: 'Dividendo',
              status: 'PAID'
            });
          }
        }
      });
      return dividends;
    } catch (error) {
      console.error(`Yahoo Finance scrape error for ${symbol}:`, error);
      return [];
    }
  }

  // API Route for Dividend Sync with Fallback (Finnhub -> Yahoo -> Gemini Search)
  app.get("/api/dividends/sync", async (req, res) => {
    const { symbol } = req.query;
    const finnhubKey = process.env.FINNHUB_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    if (!symbol) {
      return res.status(400).json({ error: "Symbol is required" });
    }

    const ticker = symbol.toString().toUpperCase();
    let dividends: any[] = [];

    // 1. Try Finnhub
    if (finnhubKey) {
      try {
        const finnhubTicker = ticker.endsWith('.SA') ? ticker : `${ticker}.SA`;
        const url = `https://finnhub.io/api/v1/stock/dividend?symbol=${finnhubTicker}&token=${finnhubKey}`;
        const response = await fetch(url);
        if (response.ok) {
          const data = await response.json();
          if (Array.isArray(data) && data.length > 0) {
            dividends = data.map((d: any) => ({
              symbol: ticker.replace('.SA', ''),
              amount: d.amount,
              date: d.date,
              status: new Date(d.date) <= new Date() ? 'PAID' : 'PREDICTED'
            }));
            console.log(`Dividends for ${ticker} fetched from Finnhub`);
          }
        }
      } catch (e) {
        console.error("Finnhub failed, trying fallback...", e);
      }
    }

    // 2. Try Yahoo Finance Scraping if Finnhub failed or returned nothing
    if (dividends.length === 0) {
      console.log(`Trying Yahoo Finance fallback for ${ticker}...`);
      dividends = await fetchYahooDividends(ticker);
    }

    // 3. Fallback to Gemini (Search/Scraping) if both failed
    if (dividends.length === 0 && geminiKey) {
      try {
        const { GoogleGenAI, Type } = await import("@google/genai");
        const ai = new GoogleGenAI({ apiKey: geminiKey });
        
        const prompt = `Busque os dividendos e JCP (Juros sobre Capital Próprio) mais recentes e previstos para o ativo da B3: ${ticker}. 
        Considere datas de pagamento e valores por cota. 
        Retorne um array JSON de objetos com 'symbol', 'amount' (número), 'date' (YYYY-MM-DD) e 'status' ('PAID' ou 'PREDICTED').`;

        const response = await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  symbol: { type: Type.STRING },
                  amount: { type: Type.NUMBER },
                  date: { type: Type.STRING },
                  status: { type: Type.STRING, enum: ["PAID", "PREDICTED"] }
                },
                required: ["symbol", "amount", "date", "status"]
              }
            }
          }
        });

        if (response.text) {
          dividends = JSON.parse(response.text);
          console.log(`Dividends for ${ticker} fetched from Gemini Fallback`);
        }
      } catch (e) {
        console.error("Gemini fallback failed:", e);
      }
    }

    if (dividends.length === 0) {
      return res.status(404).json({ error: "No dividends found for this asset" });
    }

    res.json(dividends);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
