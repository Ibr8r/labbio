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

## Saved for later
- Ideas the owner asked to keep and run together later: `docs/backlog-ar.md`. Read it when the owner says to implement them.
