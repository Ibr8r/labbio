#!/bin/sh
# Local demo only (docker-compose.demo.yml). Never point this at the production database.
set -e
case "$DATABASE_URL" in
  *@db:3306/labbio_demo*) ;;
  *) echo "Refusing to run: DATABASE_URL must be the demo database from docker-compose.demo.yml" >&2; exit 1 ;;
esac
echo "[demo] applying migrations..."
pnpm -s db:migrate
echo "[demo] loading demo data (safe to re-run)..."
pnpm -s seed:demo
node scripts/test-storage-stub.mjs &
echo "[demo] ready: open http://localhost:${LABBIO_PORT:-3000}/dev/demo"
# NODE_ENV=demo serves the built site (not Vite) while keeping demo sign-in enabled.
NODE_ENV=demo exec node dist/index.js
