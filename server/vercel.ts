// server/vercel.ts — entrada serverless de TESTE na Vercel.
//
// Decisão do Pedro em 2026-12-11 ("Coloca ele no Vercel e vamos testar").
// O Claude recomendou Cloud Run/Render/Fly para PRODUÇÃO porque em
// serverless o cache em memória não persiste entre instâncias/cold
// starts: cache de cotações brapi (20 min), rate limits e o contador de
// cota mensal passam a ser por instância e podem resetar — aceitável
// para teste, não para o beta pago. Ver
// ~/workspace/fluxy/relatorio-vercel-teste-2026-12-11.md.
//
// Este arquivo é empacotado pelo esbuild (script build:api) em
// api/index.js, que a Vercel expõe como função Node; o vercel.json
// reescreve /api/* para cá. Variáveis de ambiente vêm do painel da
// Vercel (sem dotenv: não há .env em serverless).

import { createApp } from "./app";
import { warmUpPublicKeys } from "./auth";

// Aquecimento das chaves públicas do firebase-admin no cold start
// (não bloqueia; se falhar, o primeiro login tenta de novo).
warmUpPublicKeys();

const app = createApp();

// O runtime Node da Vercel já lê o corpo JSON e o entrega em req.body,
// consumindo o stream; sem este shim o express.json() espera para
// sempre um corpo que já passou (POST travava até o timeout — visto
// no smoke de 2026-12-11). _body=true faz o body-parser pular a
// leitura e usar o req.body já parseado.
export default function handler(req: any, res: any) {
  if (req.body !== undefined && req.body !== null && typeof req.body === "object") {
    req._body = true;
  }
  return app(req, res);
}
