#!/bin/sh
# Demo deployments only (docker-compose.demo.yml locally, or the hosted Railway demo).
# Migrates a DEMO database, loads demo data, and serves the site with one-click demo sign-in.
set -e

if [ "$APP_ENV" = "production" ] || [ "$NODE_ENV" = "production" ]; then
  echo "Refusing to run the demo with APP_ENV/NODE_ENV=production" >&2; exit 1
fi
# Guard against pointing the demo at a real database: accept only the compose demo database,
# or a database that the operator explicitly marks as demo-only.
case "$DATABASE_URL" in
  *@db:3306/labbio_demo) ;;
  *) if [ "$LABBIO_DEMO_DATABASE" != "yes" ]; then
       echo "Refusing to run: set LABBIO_DEMO_DATABASE=yes only on a database used for this demo" >&2; exit 1
     fi ;;
esac

# Throwaway defaults for the demo; real deployments never use this script.
export APP_ENV="${APP_ENV:-development}"
export LABBIO_ENABLE_DEMO_LOGIN=true
export MANUS_PROJECT_ID="${MANUS_PROJECT_ID:-labbio-demo}"
export STORAGE_STUB_PORT="${STORAGE_STUB_PORT:-4599}"
export MANUS_API_URL="http://127.0.0.1:${STORAGE_STUB_PORT}"
export MANUS_API_KEY="${MANUS_API_KEY:-local-demo}"
export STORAGE_STUB_PUBLIC_URL="/api/dev/storage"
if [ -z "$MANUS_JWT_SECRET" ]; then
  MANUS_JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  export MANUS_JWT_SECRET
  echo "[demo] no MANUS_JWT_SECRET set: generated one (demo sessions reset on restart)"
fi

echo "[demo] applying migrations..."
node scripts/demo-migrate.mjs
# LABBIO_DEMO_RESET_ACCOUNTS=<new token>: one-time fresh start (backup first; keeps the admin and platform setup)
node scripts/demo-reset-accounts.mjs
echo "[demo] loading demo data (safe to re-run)..."
pnpm -s seed:demo
node scripts/test-storage-stub.mjs &
echo "[demo] ready: open /dev/demo on this site"
# NODE_ENV=demo serves the built site (not Vite) while keeping demo sign-in enabled.
NODE_ENV=demo exec node dist/index.js
