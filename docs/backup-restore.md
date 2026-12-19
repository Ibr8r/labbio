# Backup and restore

The application uses **MySQL2 and Drizzle MySQL dialect**, not a custom database driver. `drizzle.config.ts` passes `DATABASE_URL` to Drizzle Kit; the runtime MySQL2 pool also uses that URL (`server/db.ts`). The SQL schema targets MySQL/TiDB. The supplied scripts convert the URL for the MySQL command-line client/mysqldump; they do **not** use the Node pool or modify application code.

**No backup, restore, connection test, migration or seed was executed by the documentation agent.** Do not point these scripts at the shared managed dev/prod database without an authorized operational decision. They were syntax-checked only, not restore-tested.

## Critical managed-database warning

The platform-managed DB is shared by development/test/production in this project. `APP_ENV=test` is a mode flag, not a separate database. Before **any** destructive change, migration, schema reset, integration write test, seed reset or restore:

1. Obtain authorization and identify the **exact** target database without printing credentials.
2. Take/export a logical dump and record its location in secure storage.
3. Confirm the managed provider's existing backups and point-in-time recovery (PITR) are enabled, their retention and recovery target, and who can invoke restore.
4. Use a **new empty database** to verify a restore; never overwrite the only managed copy.
5. Use an isolated environment (`manus-webdev-test` / `manus-test-db`) for tests and migrations.

Provider backup existence, retention, restore capabilities, TLS enforcement and TiDB compatibility were **not verified** from this repository. A logical dump is not proof of provider PITR or of a complete disaster-recovery plan.

## Tooling and assumptions

Required at runtime: `bash`, `python3`, `mysql`, `mysqldump`, `gzip`. They are installed in this sandbox, but not explicitly added to the production image (the backup job should be run from an authorized operations environment, not through a public HTTP endpoint).

`DATABASE_URL` must have `mysql://` or `mysql2://` scheme, host, user and one database pathname. URL credentials are percent-decoded and written to a **0600 temporary client config**, not command-line password arguments or terminal output. The config is removed on exit. Standard MySQL `ssl-mode` query parameters or explicit `BACKUP_MYSQL_TLS_MODE` are supported. `ssl=1`, `ssl=true` or `ssl=required` maps to REQUIRED. Charset must be UTF-8 (`utf8mb4`). Unsupported query options cause refusal instead of silently dropping them.

Supported TLS modes: `DISABLED`, `PREFERRED`, `REQUIRED`, `VERIFY_CA`, `VERIFY_IDENTITY`, or empty. **Empty does not mean TLS was negotiated.** Managed MySQL2 URLs can carry driver-specific options; those must be normalized for the CLI and documented. Do not copy unknown URL query options into the CLI without checking them. For a provider requiring TLS, explicitly use the verified mode/certificate configuration and test it. Certificate verification is a local MySQL CLI feature; availability depends on the client build.

TiDB may support different dump options and snapshots across versions. The script uses conservative table dump flags (`--single-transaction`, `--quick`, `--skip-lock-tables`, `--no-tablespaces`, UTF-8, hex blobs), but **TiDB/version compatibility is not verified**. No global GTID header is explicitly added by this script. Routines/events are not dumped. Do not assume distributed consistency, CDC, or TiFlash coverage.

## Backup

Read-only logical backup (not run here):

```bash
export DATABASE_URL='mysql://backup_user:CHANGE_ME@db-host:4000/labbio_production'
export BACKUP_MYSQL_TLS_MODE=VERIFY_IDENTITY  # only if certificates are configured and verified
./scripts/backup.sh /secure/backups/labbio-20261215.sql.gz
```

Outputs:

- `labbio-20261215.sql.gz`: compressed logical dump, atomic publication from `.tmp` after success; refuses to overwrite existing output.
- `labbio-20261215.sql.gz.manifest.tsv`: table-name/row-count list captured after the dump, plus header. Keep both together securely.

The script never prints the URL or password. It does not encrypt the backup itself; use an approved encrypted filesystem/object store and access policy. Set retention and restore-testing ownership in the operations plan. A dump contains personal/commercial data, license documents' storage keys, conversations, payment references and audit history; treat it as sensitive.

The `--single-transaction` mode gives an InnoDB snapshot for a MySQL-compatible engine. It is **not an atomic snapshot of externally managed storage**, counters on another server, or cross-database data. Ongoing writes may change the separately captured row counts. TiDB's transactional/snapshot semantics require provider verification. If dump fails, the script removes the temporary output and exits nonzero.

## Restore into a fresh database

**Destructive operation.** Only an existing **empty** database is accepted. The script does not create a database or drop tables. It requires explicit `--yes`, checks zero base tables, verifies gzip integrity, streams the SQL into the selected DB, then verifies expected tables and manifest counts. A failed restore may be partial; do not reuse it, inspect the error and create another empty DB.

```bash
# Provision a NEW empty DB and separate limited credentials through authorized ops.
export DATABASE_URL='mysql://restore_user:CHANGE_ME@127.0.0.1:3306/labbio_restore'
export BACKUP_MYSQL_TLS_MODE=DISABLED  # loopback example only; use verified TLS remotely
./scripts/restore.sh --yes /secure/backups/labbio-20261215.sql.gz
```

If manifest is stored elsewhere:

```bash
./scripts/restore.sh --yes --manifest /secure/backups/labbio.manifest.tsv /secure/backups/labbio.sql.gz
```

Without a manifest, table names are derived from `CREATE TABLE` lines in the dump; completeness/counts are checked only as far as that list allows. Missing manifest is a warning, not a promise of verification. Row-count mismatches produce warnings because writes during backup can explain differences; investigate before promoting the restored database.

## Verification checklist

- Verify restored table count, base-table names and row counts against the manifest. Review every mismatch.
- Confirm `drizzle/meta/_journal.json` migration history/`__drizzle_migrations` is consistent with the checked-in migration set. No migration is run by these scripts.
- Verify users, roles/memberships, catalog, requests/quotes, request/award quantities, unique business keys and document counters (`document_counters`).
- Reconcile invoices' `amountPaid` against confirmed payments, award balances, and active contracts/projects. Database restores do not automatically repair orphaned data; there are **no FKs/cascades**.
- Check that review counters/provider totals and audit rows are internally consistent. No recount script exists.
- Check private storage keys exist and authorization works. **A database dump does not back up S3/object bytes or Manus platform settings.**
- Check OAuth identity/user mapping. Demo accounts are not real users and should not be promoted into production.
- Disable workers on a restored staging database until deadline/outbox writes are intentionally authorized (`DISABLE_WORKERS=1`).
- Run representative authenticated API/browser checks against the isolated restored environment; do not restart/touch resident port 3000.
- Never load production dumps into a demo/dev shared DB without removing secrets/PII and using separate authorization.

## PITR and provider backups

Ask the Manus/managed database provider for exact backup schedule, restore target/resolution, retention, encryption, cross-region recovery, access controls and restore audit. This code does not configure provider PITR or expose a backup API. The repository's logical dump script is a supplement, not a replacement for those controls.

TiDB-specific PITR (TiDB Cloud / distributed backup snapshots) depends on the actual hosting product and tier; **not verified**. An application-level scheduled HTTP sweep (`POST /api/scheduled/cron`) is not a backup scheduler. Likewise, setting `APP_ENV` or seeding a DB is not a restore procedure.

## Isolated test practice

Use `manus-webdev-test` for ephemeral DB/secrets and child cleanup. Reference: `/home/ubuntu/skills/webdev/references/isolated-test-environment.md`. Example future, authorized commands (not executed):

```bash
manus-webdev-test run --env APP_ENV=test -- pnpm seed:test
manus-webdev-test run --empty-db --setup "pnpm db:migrate" -- pnpm test
manus-webdev-test run -- pnpm test
```

Default schema copies are empty; a default copy omits migration history. For migration testing use `--empty-db` with the project's migration script. For browser/HTTP checks use `--server` and `--with-auth` with the injected port/base URL; never send E2E writes to the resident development server. Third-party APIs are not simulated by the harness; use test doubles or explicit non-live credentials. If unavailable, fall back to DB-only `manus-test-db run --empty -- ...` or read-only/rolled-back tests.
