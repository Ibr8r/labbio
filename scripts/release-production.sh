#!/usr/bin/env bash
# Approved production release of migrations 0008–0017 + base catalog seed, with a backup, a restore check and a
# full rehearsal on the restored copy BEFORE production is touched. Stops at the first problem.
#
#   DATABASE_URL=<production>                       the live database (never printed)
#   RESTORE_CHECK_DATABASE_URL=<new EMPTY database>  where the backup is restored and rehearsed (must differ)
#   RELEASE_DIR=/secure/labbio-release-YYYYMMDD     new directory for the backup, snapshots and log
#   BACKUP_MYSQL_TLS_MODE=VERIFY_IDENTITY|REQUIRED  as for scripts/backup.sh
#   ./scripts/release-production.sh --approved
#
# Run during a short maintenance window (no writes) so the before/after checksums are exact.
# Nothing is ever deleted or restored over production. See docs/release-runbook-ar.md.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ "${1:-}" == "--approved" ]] || { echo "Refusing: pass --approved only after the owner's written approval." >&2; exit 2; }
: "${DATABASE_URL:?DATABASE_URL (production) is required}"
: "${RESTORE_CHECK_DATABASE_URL:?RESTORE_CHECK_DATABASE_URL (new empty database) is required}"
: "${RELEASE_DIR:?RELEASE_DIR is required}"
[[ "$DATABASE_URL" != "$RESTORE_CHECK_DATABASE_URL" ]] || { echo "Refusing: the restore check must use a different database." >&2; exit 2; }
[[ ! -e "$RELEASE_DIR" ]] || { echo "Refusing: $RELEASE_DIR already exists." >&2; exit 2; }
mkdir -p "$RELEASE_DIR" && chmod 700 "$RELEASE_DIR"
exec > >(tee -a "$RELEASE_DIR/release.log") 2>&1

PROD="$DATABASE_URL"; COPY="$RESTORE_CHECK_DATABASE_URL"
SEED_TABLES="categories,audit_logs,category_fields,cms_pages,faq_entries,countries,regions,feature_flags,plans,system_settings,tax_rules"
STAGE="start"
on_fail() {
  echo
  echo "STOPPED at: $STAGE"
  case "$STAGE" in
    preflight|snapshot|backup|restore-check|rehearsal*)
      echo "Production was NOT changed. Fix the cause and run again with a new RELEASE_DIR." ;;
    *)
      echo "Production may be partly migrated. The migrations only ADD tables/columns/indexes, so the current app keeps working."
      echo "Do NOT run anything else. Roll back by restoring $RELEASE_DIR/backup.sql.gz into a NEW empty database"
      echo "(scripts/restore.sh) or with the provider's point-in-time recovery, then point the app to it — see the runbook." ;;
  esac
}
trap on_fail ERR
step() { STAGE="$1"; echo; echo "== $(date -u +%FT%TZ) $1"; }
pf() { DATABASE_URL="$1" node scripts/release-preflight.mjs "${@:2}"; }

step preflight;     pf "$PROD" status
step snapshot;      pf "$PROD" snapshot "$RELEASE_DIR/prod-before.json"
step backup;        DATABASE_URL="$PROD" bash scripts/backup.sh "$RELEASE_DIR/backup.sql.gz"
step restore-check
DATABASE_URL="$COPY" bash scripts/restore.sh --yes "$RELEASE_DIR/backup.sql.gz"
pf "$COPY" compare "$RELEASE_DIR/prod-before.json"          # the backup restores to exactly the live data

step rehearsal-migrate;  DATABASE_URL="$COPY" pnpm -s db:migrate
pf "$COPY" compare "$RELEASE_DIR/prod-before.json"
pf "$COPY" snapshot "$RELEASE_DIR/copy-migrated.json"
step rehearsal-seed;     DATABASE_URL="$COPY" NODE_ENV=production pnpm -s seed
pf "$COPY" compare "$RELEASE_DIR/copy-migrated.json" --allow "$SEED_TABLES"
pf "$COPY" status

step production-migrate; DATABASE_URL="$PROD" pnpm -s db:migrate
pf "$PROD" compare "$RELEASE_DIR/prod-before.json"
pf "$PROD" snapshot "$RELEASE_DIR/prod-migrated.json"
step production-seed;    DATABASE_URL="$PROD" NODE_ENV=production pnpm -s seed
pf "$PROD" compare "$RELEASE_DIR/prod-migrated.json" --allow "$SEED_TABLES"
pf "$PROD" status

trap - ERR
echo
echo "DONE. Production has migrations 0008–0017 and the catalog links; every row that existed before is unchanged."
echo "Keep $RELEASE_DIR (backup + snapshots + log) in secure storage. Next: deploy the new app version and run the smoke checks."
