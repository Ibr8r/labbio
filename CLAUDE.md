# labbio — working rules

Bilingual (AR/EN) reverse-tender marketplace for UAE services. The owner writes in Arabic; reply in Arabic.

## Current phase: development only (until the owner gives explicit written approval to launch)
- Work on branch `claude/platform-review`. Keep every feature and fix already built; extend, never rebuild or duplicate tables/components.
- **No production:** do not create a production environment or project, do not turn on paid services, do not touch the original Manus database. Production hosting (Railway + AWS) is prepared but parked: `docs/hosting-railway-aws-ar.md`, `docs/release-runbook-ar.md`.
- **Test data only:** local MySQL databases (`labbio_ui` for the dev server, a fresh one per integration run, `labbio_rehearsal*` for migration rehearsals) and the Railway demo database (demo-only, marked `LABBIO_DEMO_DATABASE=yes`). Never real customer data, real payments or messages to real people.
- **Demo link:** https://labbio-demo.up.railway.app — Railway project `labbio-demo`, service `labbio`, environment `demo`, source branch `claude/platform-review`. A push alone does not start a deploy: after each push of an app change, deploy that exact commit (Railway `redeploy` with `commitSha`), wait for SUCCESS, and prove the change there with a Railway verifier. Docs-only commits need no deploy.
- Demo files live on a Railway volume mounted at `/data` (`LOCAL_STORAGE_DIR=/data/labbio-files`, 500 MB), so uploads survive redeploys. Any Railway change that redeploys by itself (attaching a volume, changing settings) can start an old commit: check `list-deployments` and redeploy the latest `commitSha` right after.
- Database changes: additive Drizzle migrations only (`pnpm drizzle-kit generate`), checked with `node scripts/release-preflight.mjs status`. No DROP/DELETE/RENAME of existing data.
- Before claiming something works, run it: `pnpm -s check`, `pnpm -s test`, the integration suite (`pnpm test:integration` on an isolated DB with `LOCAL_STORAGE_DIR` and `SESSION_SECRET`), `pnpm -s build`, and a browser check for UI changes. Report failures as they are.
- No secrets in files or chat. Integration keys that are missing stay missing (feature off), never invented or faked.
- Independent hosting only: no Manus code or settings (S3 or local storage, email/phone code sign-in, `SESSION_SECRET`).

## Fixes policy (owner decision, 26 Dec 2026, after phase 4)
- Final fixes and non-security performance work wait until every requested feature is built. Do not start them, or phase 5, until the owner says so.
- Fix right away only: security holes, and problems that block continuing development.
- Every new bug or note goes into `docs/review/hub-final-review-ar.md` (with severity, cause, files, proposed fix), kept up to date.

## Rules for the next feature work (owner decision, 26 Dec 2026, after the hub screen-recording review)
- The review report (V1–V13) and its fix order are approved but NOT to be started: non-security fixes wait until the new features are done.
- New features must not add their own permission, status or money logic: reuse the existing services and components (`partyAccess`/caps, `pending.ts`, `shared/dealGroups.ts`, `project.finance`, hub components).
- Do not change the approved transaction hub design. No schema change or code deletion without the owner's approval.
- A new security hole: fix it at once, document it in the review file and add a test.
- Test each new feature on the four accounts (individual buyer, company, provider, merchant) and check it does not conflict with existing flows.
- Every new problem goes into `docs/review/hub-final-review-ar.md` for the final fix round. Deploy to the demo only.

## Launch plan (owner decision, 28 Dec 2026)
- Work follows `docs/roadmap/launch-phases-ar.md` phase by phase (1 fixes, 2 performance, 3 full check, 4 readiness, 5 pilot with 50 users, run by the owner). Do not start a phase before the previous one passes its checks.
- Its «أين وصلنا» section is updated after every step; read it first when a session resumes, and tell the owner where things stand.
- Ask the owner only about business decisions of the current phase.

## Saved for later
- Ideas the owner asked to keep and run together later: `docs/backlog-ar.md`. Read it when the owner says to implement them.

## Demo deploy rules (owner decision, 27 Dec 2026, D1)
- Mandatory order, all checked before the new version starts:
  1. Free space on the database disk.
  2. Backup.
  3. Backup integrity.
  4. Restore drill on an isolated database.
  5. Tests.
  6. Allow the deploy.
  7. Verify the live version.
- Any failed step stops the deploy automatically. Railway's pre-deploy command `node scripts/predeploy-gate.mjs` is set on the service (demo environment). Railway did not take it from `railway.json`.
- Before asking for a deploy, run `node scripts/predeploy-local.mjs`. It checks:
  - git state;
  - that the live commit (`/api/health` → `commit`) is the last `stable` entry in `docs/ops/demo-releases.json`;
  - typecheck, unit tests, build and the integration suite.
- Never use a remembered commit ID as "last stable"; read it from the live site and the release log.
- After a deploy: run `node scripts/postdeploy-verify.mjs --expect=<sha7>` and a Railway verifier, then add the release to `docs/ops/demo-releases.json` as `stable`.
- Database disk alerts (`scripts/db-disk-monitor.mjs`, hourly): 70% notice, 80% warning, 90% critical, at which deploys are refused.
  - Measure with `scripts/lib/disk.mjs`: MySQL's own file list against what MySQL can fill (`LABBIO_DB_USABLE_MB`, 422 for the 500 MB volume; `LABBIO_DB_UNSEEN_MB` 26 for doublewrite and small files). It writes nothing: no test writes on a full disk.
  - The Railway volume metric (bytes stored) and the volume size are wrong for this: the filesystem keeps about 78 MB of the 500.
  - The gate fails closed: no demo marker, no PROCESS privilege, unreadable binary logs or any error means no deploy. No switch skips a step.
  - A Railway rollback to a deployment older than the gate, a removed pre-deploy command or a commit that weakens `predeploy-gate.mjs` are the remaining ways around it: never use them; review any change to the gate as a security change.
- Old in-database backups are removed only with the owner's approval, and only after:
  - a gzip SQL export outside the database disk with a sha256 manifest;
  - a successful isolated restore (`verified.json`);
  - `demo-db-ops.mjs drop=` with `LABBIO_DEMO_DROP_CONFIRM`.
- Never delete operational tables, user data or other backups. No paid Railway upgrade.
- Backups are files outside the MySQL disk (owner approval, 27 Dec 2026, no extra cost): `scripts/lib/backup-check.mjs`.
  - The gate (steps 2-4) writes a gzip SQL file and its manifest in its own container. It restores the file on an isolated MySQL of the same version, started from `/opt/mysql` in the image (copied from `mysql:9.7.4` in `Dockerfile.demo`), and compares every table.
  - The gate's container has no volume, so the kept copy is taken at start, before migrations, by `scripts/demo-start-backup.mjs`. It goes on `/data/db-exports`, once per commit, with the same checks. A failure stops the start.
  - No `railway_bak_*` copies and no throwaway databases on the live server. `demo-backup.mjs` and `demo-restore-drill.mjs` are no longer called.
  - When the demo MySQL version changes, change the image tag: the check refuses another version.
  - Self-test: `scripts/backup-check-selftest.mjs`.
- All in-database backups are gone (the last two, `railway_bak_mi3_before_2cc6d05` and `railway_bak_pre_refactor_3f48a59`, were removed with the owner's approval on 27 Dec 2026 after export and isolated restore). Their gzip exports and manifests stay on `/data/db-exports`.
- Stable demo release: `13c302d` (deployment a9545b6f after the phase 4 rollback drill; first deployed as be1a41b0, 28 Dec 2026, phase 4: per-account minute limit, daily verified backup, CI required). Previous stable: `8ca7705` (deployment ac8d25f8, phase 3: suspended-provider security fix P3-EX1). New feature work (rental, installation, other extensions) is paused by the owner until they review the demo.
- Read-only live check after a deploy: `node scripts/e2e/live-readonly-check.mjs`.
