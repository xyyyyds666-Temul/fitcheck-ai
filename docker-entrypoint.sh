#!/bin/sh
set -eu

if [ -z "${DATABASE_URL:-}" ]; then
  echo "[fitcheck] ERROR: DATABASE_URL is not set." >&2
  exit 1
fi

if [ -z "${DIRECT_URL:-}" ]; then
  echo "[fitcheck] ERROR: DIRECT_URL is not set." >&2
  exit 1
fi

case "$DATABASE_URL$DIRECT_URL" in
  *CHANGE_ME_*)
    echo "[fitcheck] ERROR: Replace CHANGE_ME_* placeholder passwords in .env before starting." >&2
    exit 1
    ;;
esac

echo "[fitcheck] Applying Prisma database migrations..."
/app/prisma-cli/node_modules/.bin/prisma migrate deploy --schema=/app/prisma/schema.prisma

echo "[fitcheck] Starting Next.js standalone server on ${HOSTNAME:-0.0.0.0}:${PORT:-3000}..."
exec node /app/server.js
