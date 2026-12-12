#!/usr/bin/env bash
# scripts/vercel-env.sh — injeta as variáveis do .env local no projeto
# Vercel linkado (deploy de TESTE), sem imprimir nenhum valor.
#
# Uso (depois de `vercel link` no projeto NOVO do Fluxy — nunca no
# projeto do SysBJJ):
#   bash scripts/vercel-env.sh
#
# Lê .env (protegido, fora do git) e roda `vercel env add` com o valor
# via stdin para production e preview. Variáveis já existentes na
# Vercel fazem o CLI recusar a duplicata — nesse caso remova antes com
# `vercel env rm <NOME> <ambiente>` ou ajuste pelo painel.
#
# NÃO estão no .env e devem ser criadas à parte quando a URL final
# existir (valores não secretos):
#   PUBLIC_BASE_URL=https://<projeto>.vercel.app
#   BRAPI_USAGE_FILE=/tmp/.brapi-usage.json   (contador brapi em /tmp,
#                                             único caminho gravável)
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "erro: .env não encontrado" >&2; exit 1; }

while IFS='=' read -r name value; do
  case "$name" in ''|\#*) continue ;; esac
  [ -n "$value" ] || continue
  case "$name" in
    VITE_*) type=config ;;  # público por desenho (vai para o bundle)
    *) type=secret ;;
  esac
  for env in production preview; do
    printf '%s' "$value" | npx -y vercel@69.0.0 env add "$name" --environment "$env" --type "$type" >/dev/null
    echo "ok: $name ($env, $type)"
  done
done < .env

echo "pronto. Falta criar PUBLIC_BASE_URL e BRAPI_USAGE_FILE (ver cabeçalho)."
