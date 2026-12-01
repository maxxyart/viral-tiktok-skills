#!/usr/bin/env bash
# Разворачивает свою доску выкладки на Vercel: проект, Blob-хранилище, ключ доступа, деплой.
# Запуск из папки доски: bash scripts/setup.sh [имя-проекта]
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${1:-posting-board}"

command -v vercel >/dev/null || { echo "Нужен Vercel CLI: npm i -g vercel, потом vercel login"; exit 1; }
vercel whoami >/dev/null 2>&1 || { echo "Сначала войди в Vercel: vercel login"; exit 1; }

npm install --silent
[ -f .vercel/project.json ] || vercel link --yes --project "$NAME"
vercel env pull .env.local --yes >/dev/null 2>&1 || true
if ! grep -q '^BLOB_READ_WRITE_TOKEN=' .env.local 2>/dev/null; then
  vercel blob create-store "$NAME" --access public --yes
fi
vercel env pull .env.local --yes >/dev/null
if ! grep -q '^BOARD_KEY=' .env.local; then
  KEY=$(node -e "console.log(require('crypto').randomBytes(8).toString('base64url'))")
  for env in production preview development; do printf '%s' "$KEY" | vercel env add BOARD_KEY "$env" --yes >/dev/null; done
fi

DEPLOY=$(vercel deploy --prod --yes 2>&1 | grep -oE 'https://[a-z0-9.-]+\.vercel\.app' | head -1)
URL=$(vercel inspect "$DEPLOY" 2>&1 | awk '/Aliases/{found=1; next} found' | grep -oE 'https://[a-z0-9.-]+\.vercel\.app' | head -1)
URL="${URL:-$DEPLOY}"
if ! grep -q '^BOARD_URL=' .env.local; then
  for env in production preview development; do printf '%s' "$URL" | vercel env add BOARD_URL "$env" --yes >/dev/null; done
fi
vercel env pull .env.local --yes >/dev/null

echo "Доска готова: $URL"
node scripts/board.mjs link
