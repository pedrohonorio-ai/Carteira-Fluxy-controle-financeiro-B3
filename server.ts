// server.ts — servidor Node clássico do Fluxy (dev local e produção
// Cloud Run/Render/Fly). As rotas /api/* vivem em server/app.ts, o mesmo
// app usado pela função serverless de teste na Vercel (server/vercel.ts).

import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import dotenv from "dotenv";
import { createApp } from "./server/app";
import { warmUpPublicKeys } from "./server/auth";

dotenv.config();

// Aquecimento do cache de chaves públicas do firebase-admin: o primeiro
// login não paga o fetch das chaves do Google. Não bloqueia o boot — se o
// fetch falhar, o primeiro login tenta de novo (falha fechada se não
// conseguir). Ver server/auth.ts (warmUpPublicKeys).
warmUpPublicKeys();

async function startServer() {
  const app = createApp();
  const PORT = 3000;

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
