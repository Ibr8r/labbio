#!/usr/bin/env bash
# Read-only logical backup. Requires DATABASE_URL, python3, mysqldump and mysql.
# Usage: DATABASE_URL=... ./scripts/backup.sh [output.sql.gz]
# No credentials are printed. TLS is explicit, not inferred from a plain URL.
set -euo pipefail
umask 077

if [[ -z "${DATABASE_URL:-}" ]]; then
  printf '%s\n' 'Error: DATABASE_URL is required.' >&2
  exit 2
fi
for tool in mysqldump mysql python3; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'Error: missing tool: %s\n' "$tool" >&2; exit 2; }
done

output="${1:-labbio-backup-$(date -u +%Y%m%dT%H%M%SZ).sql.gz}"
mkdir -p "$(dirname "$output")"
if [[ -e "$output" || -e "${output}.manifest.tsv" ]]; then
  printf '%s\n' 'Error: refusing to overwrite backup/manifest; choose a new path.' >&2
  exit 2
fi
tmpdir="$(mktemp -d)"
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT INT TERM
chmod 700 "$tmpdir"

# URL decoding and config serialization happen without echoing the URL.
python3 - "$tmpdir/client.cnf" "$tmpdir/database" <<'PY'
import os, sys, urllib.parse
from pathlib import Path
u = urllib.parse.urlparse(os.environ['DATABASE_URL'])
if u.scheme not in ('mysql', 'mysql2') or not u.hostname or not u.username:
    raise SystemExit('Error: DATABASE_URL must be a MySQL URL with host, username and database.')
db = urllib.parse.unquote(u.path.lstrip('/'))
if not db or '/' in db or '\n' in db:
    raise SystemExit('Error: DATABASE_URL must name one database.')
q = urllib.parse.parse_qs(u.query)
mode = os.environ.get('BACKUP_MYSQL_TLS_MODE', (q.get('ssl-mode') or [''])[0]).upper()
if not mode and (q.get('ssl') or [''])[0].lower() in ('1', 'true', 'required'):
    mode = 'REQUIRED'
allowed = {'', 'DISABLED', 'PREFERRED', 'REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY'}
if mode not in allowed:
    raise SystemExit('Error: BACKUP_MYSQL_TLS_MODE must be DISABLED, PREFERRED, REQUIRED, VERIFY_CA or VERIFY_IDENTITY.')
known = {'ssl-mode', 'ssl', 'tls', 'charset', 'characterEncoding'}
unknown = set(q) - known
if unknown:
    # Never print query values: they can contain credentials.
    raise SystemExit('Error: unsupported DATABASE_URL options. Export a standard MySQL URL; configure TLS using BACKUP_MYSQL_TLS_MODE.')
def quote(v):
    if '\n' in v or '\r' in v or '\x00' in v:
        raise SystemExit('Error: control characters are not allowed in connection fields.')
    return '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
parts = ['[client]', 'host='+quote(u.hostname), 'user='+quote(urllib.parse.unquote(u.username)),
         'port='+str(u.port or 3306), 'default-character-set=utf8mb4']
if u.password is not None:
    parts.append('password='+quote(urllib.parse.unquote(u.password)))
if mode:
    parts.append('ssl-mode='+mode)
if (q.get('charset') or [''])[0]:
    c = q['charset'][0]
    if c != 'utf8mb4':
        raise SystemExit('Error: backup charset must be utf8mb4.')
    parts.append('default-character-set=utf8mb4')
Path(sys.argv[1]).write_text('\n'.join(parts)+'\n', encoding='utf-8')
Path(sys.argv[2]).write_text(db, encoding='utf-8')
PY

cnf="$tmpdir/client.cnf"
database="$(cat "$tmpdir/database")"
chmod 600 "$cnf"

mysql_args=("--defaults-extra-file=$cnf" "--batch" "--skip-column-names" "$database")
if ! mysqldump --defaults-extra-file="$cnf" --single-transaction --quick --skip-lock-tables \
  --no-tablespaces --default-character-set=utf8mb4 --hex-blob "$database" | gzip > "${output}.tmp"; then
  rm -f "${output}.tmp"
  printf '%s\n' 'Error: backup failed; no completed backup was published. Check tools, permissions, server version and TLS mode.' >&2
  exit 1
fi
mv "${output}.tmp" "$output"

# Record logical row counts AFTER the dump. Writes during the dump can make these
# counts differ; a mismatch on restore is a warning, not automatic data loss.
printf '%s\n' 'table_name'$'\t''row_count' > "${output}.manifest.tsv"
mysql "${mysql_args[@]}" --execute='SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = '\''BASE TABLE'\'' ORDER BY TABLE_NAME' |
while IFS= read -r table; do
  if [[ ! "$table" =~ ^[A-Za-z0-9_]+$ ]]; then
    printf '%s\n' 'Error: unexpected table name; refusing unsafe count query.' >&2
    exit 1
  fi
  count="$(mysql "${mysql_args[@]}" --execute="SELECT COUNT(*) FROM \`$table\`")"
  printf '%s\t%s\n' "$table" "$count" >> "${output}.manifest.tsv"
done

printf 'Backup written: %s\nManifest: %s.manifest.tsv\n' "$output" "$output"
printf '%s\n' 'Store both securely. Verify a restore into a NEW empty database before relying on it.'
printf '%s\n' 'This script does not verify provider PITR/retention, TLS certificates, restore consistency or backup encryption.'
