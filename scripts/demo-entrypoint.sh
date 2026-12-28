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
# The demo runs on labbio's own pieces only: its own session secret, files on its own disk, and email-code
# sign-in whose messages stay in the demo mailbox (/dev/mailbox) instead of being sent.
export APP_ENV="${APP_ENV:-development}"
export LABBIO_ENABLE_DEMO_LOGIN=true
export LABBIO_APP_ID="${LABBIO_APP_ID:-labbio-demo}"
export LOCAL_STORAGE_DIR="${LOCAL_STORAGE_DIR:-/tmp/labbio-files}"
export EMAIL_TRANSPORT=demo-mailbox
export SMTP_FROM="${SMTP_FROM:-labbio <no-reply@labbio.test>}"
if [ -z "$APP_BASE_URL" ] && [ -n "$RAILWAY_PUBLIC_DOMAIN" ]; then export APP_BASE_URL="https://$RAILWAY_PUBLIC_DOMAIN"; fi
export APP_BASE_URL="${APP_BASE_URL:-http://localhost:${PORT:-3000}}"
if [ -z "$SESSION_SECRET" ]; then
  SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
  export SESSION_SECRET
  echo "[demo] no SESSION_SECRET set: generated one (demo sessions reset on restart)"
fi

# LABBIO_DEMO_PRUNE_KEEP=<db1,db2>: remove older backup copies (keeps the named ones) to free disk, before a new backup
node scripts/demo-prune-backups.mjs
# LABBIO_DEMO_DB_OPS=usage,export=<db>+<db>,verify=<db>,drop=<db>: disk report, gzip SQL export of backup copies to /data,
# restore check in a throwaway database, verified removal (see the script)
node scripts/demo-db-ops.mjs
# The kept backup before this version migrates: a gzip SQL file on the site's volume (/data/db-exports) with its manifest,
# restore-checked on an isolated MySQL server in this container; once per commit; a failure stops here (set -e).
# It replaces the copies inside the MySQL server (demo-backup.mjs, demo-restore-drill.mjs), which filled its disk (D1).
# (The local compose demo's throwaway database, @db:3306/labbio_demo, has no volume to keep files on and is skipped.)
case "$DATABASE_URL" in
  *@db:3306/labbio_demo) echo "[start-backup] local compose demo: no kept backup" ;;
  *) node scripts/demo-start-backup.mjs ;;
esac
echo "[demo] applying migrations..."
node scripts/demo-migrate.mjs
# LABBIO_DEMO_RESET_ACCOUNTS=<new token>: one-time fresh start (backup first; keeps the admin and platform setup)
node scripts/demo-reset-accounts.mjs
echo "[demo] loading demo data (safe to re-run)..."
pnpm -s seed:demo
echo "[demo] ready: open /dev/demo on this site"
# NODE_ENV=demo serves the built site (not Vite) while keeping demo sign-in enabled.
# watch the database disk in the background (alerts at 70/80/90%; scripts/db-disk-monitor.mjs)
node scripts/db-disk-monitor.mjs &
# a verified daily backup of the demo database on /data/db-exports, never deleting one (scripts/demo-daily-backup.mjs)
node scripts/demo-daily-backup.mjs &
NODE_ENV=demo exec node dist/index.js
