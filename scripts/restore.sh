#!/usr/bin/env bash
# Destructive restore into an EXISTING, EMPTY MySQL/TiDB database.
# Usage: DATABASE_URL=... ./scripts/restore.sh --yes /secure/backup.sql.gz
# Optional manifest: ./scripts/restore.sh --yes --manifest FILE dump.sql.gz
# Refuses to create/select an unknown database, drop tables, or restore into nonempty DB.
set -euo pipefail
umask 077

confirmed=0
manifest=''
dump=''
while (( $# )); do
  case "$1" in
    --yes) confirmed=1; shift ;;
    --manifest) [[ $# -ge 2 ]] || { printf '%s\n' 'Error: --manifest needs a file.' >&2; exit 2; }; manifest="$2"; shift 2 ;;
    --help) printf 'Usage: %s --yes [--manifest FILE] BACKUP.sql.gz\n' "$0"; exit 0 ;;
    -*) printf 'Error: unknown option.\n' >&2; exit 2 ;;
    *) [[ -z "$dump" ]] || { printf '%s\n' 'Error: provide exactly one dump file.' >&2; exit 2; }; dump="$1"; shift ;;
  esac
done
if [[ "$confirmed" != 1 ]]; then
  printf '%s\n' 'Error: destructive restore requires explicit --yes.' >&2
  exit 2
fi
[[ -n "$dump" && -f "$dump" && -r "$dump" ]] || { printf '%s\n' 'Error: readable dump file required.' >&2; exit 2; }
manifest="${manifest:-${dump}.manifest.tsv}"
if [[ -n "$manifest" && ! -f "$manifest" ]]; then
  printf '%s\n' 'Warning: no row-count manifest; verification will check schema/table presence only.' >&2
  manifest=''
fi
[[ -n "${DATABASE_URL:-}" ]] || { printf '%s\n' 'Error: DATABASE_URL is required.' >&2; exit 2; }
for tool in mysql gzip python3; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'Error: missing tool: %s\n' "$tool" >&2; exit 2; }
done

tmpdir="$(mktemp -d)"
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT INT TERM
chmod 700 "$tmpdir"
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
if mode not in {'', 'DISABLED', 'PREFERRED', 'REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY'}:
    raise SystemExit('Error: invalid BACKUP_MYSQL_TLS_MODE.')
if set(q) - {'ssl-mode', 'ssl', 'tls', 'charset', 'characterEncoding'}:
    raise SystemExit('Error: unsupported URL options; export a standard MySQL URL and configure TLS explicitly.')
if (q.get('charset') or ['utf8mb4'])[0] != 'utf8mb4':
    raise SystemExit('Error: backup charset must be utf8mb4.')
def quote(v):
    if any(c in v for c in '\n\r\x00'):
        raise SystemExit('Error: control characters in connection fields.')
    return '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
parts = ['[client]', 'host='+quote(u.hostname), 'user='+quote(urllib.parse.unquote(u.username)),
         'port='+str(u.port or 3306), 'default-character-set=utf8mb4']
if u.password is not None:
    parts.append('password='+quote(urllib.parse.unquote(u.password)))
if mode:
    parts.append('ssl-mode='+mode)
Path(sys.argv[1]).write_text('\n'.join(parts)+'\n', encoding='utf-8')
Path(sys.argv[2]).write_text(db, encoding='utf-8')
PY
cnf="$tmpdir/client.cnf"
database="$(cat "$tmpdir/database")"
chmod 600 "$cnf"
args=("--defaults-extra-file=$cnf" "--batch" "--skip-column-names" "$database")

# Empty means zero base tables. Do not include INFORMATION_SCHEMA system tables.
table_count="$(mysql "${args[@]}" --execute='SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = '\''BASE TABLE'\''')"
if [[ "$table_count" != 0 ]]; then
  printf '%s\n' 'Error: target database is not empty. Use a NEW empty database, never the shared dev/prod database.' >&2
  exit 1
fi

# Require a valid gzip stream; never load an unchecked arbitrary input file.
gzip -t "$dump"
if ! gzip -dc "$dump" | mysql "${args[@]}" --default-character-set=utf8mb4; then
  printf '%s\n' 'Error: restore failed and may be partial. Do NOT reuse this database; inspect diagnostics and use a NEW empty database.' >&2
  exit 1
fi

# Validate expected table names and compare optional row counts without unsafe SQL.
python3 - "$manifest" "$dump" "$tmpdir/expected.tsv" <<'PY'
import gzip, re, sys
from pathlib import Path
dump, out = Path(sys.argv[2]), Path(sys.argv[3])
manifest = sys.argv[1]
rows = []
if manifest:
    lines = Path(manifest).read_text().splitlines()
    if not lines or lines[0] != 'table_name\trow_count':
        raise SystemExit('Error: invalid manifest header; verification stopped.')
    for line in lines[1:]:
        name, sep, count = line.partition('\t')
        if not sep or not re.fullmatch(r'[A-Za-z0-9_]+', name) or not re.fullmatch(r'[0-9]+', count):
            raise SystemExit('Error: invalid manifest entry; verification stopped.')
        rows.append((name, int(count)))
else:
    names = set()
    with gzip.open(dump, 'rt', errors='strict') as stream:
        for line in stream:
            m = re.search(r'CREATE TABLE `([A-Za-z0-9_]+)`', line)
            if m:
                names.add(m.group(1))
    rows = [(n, None) for n in sorted(names)]
if not rows:
    raise SystemExit('Error: no expected tables found; cannot verify a successful restore.')
out.write_text('\n'.join(n+'\t'+(str(c) if c is not None else '') for n,c in rows)+'\n')
PY

actual_count="$(mysql "${args[@]}" --execute='SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = '\''BASE TABLE'\''')"
expected_count="$(wc -l < "$tmpdir/expected.tsv")"
if (( actual_count < expected_count )); then
  printf 'Error: expected %s tables but found %s; restore incomplete.\n' "$expected_count" "$actual_count" >&2
  exit 1
fi
while IFS=$'\t' read -r table expected; do
  [[ "$table" =~ ^[A-Za-z0-9_]+$ ]] || { printf '%s\n' 'Error: invalid verification table.' >&2; exit 1; }
  actual="$(mysql "${args[@]}" --execute="SELECT COUNT(*) FROM \`$table\`")"
  if [[ -n "$expected" && "$actual" != "$expected" ]]; then
    printf 'Warning: %s row count differs (backup %s, restored %s). Writes during backup are possible; inspect consistency.\n' "$table" "$expected" "$actual" >&2
  fi
done < "$tmpdir/expected.tsv"

printf '%s\n' 'Restore completed. Table presence verified; counts compared when manifest is available.'
printf '%s\n' 'NEXT: run read-only application health checks and representative API checks against the ISOLATED restored DB.'
printf '%s\n' 'Check migration journal, document counters, financial balances, private storage references and platform credentials separately.'
printf '%s\n' 'A successful SQL restore does not restore externally managed files, OAuth, PSP providers, PITR or legal compliance.'
