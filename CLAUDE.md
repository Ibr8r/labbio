# labbio — working rules

Bilingual (AR/EN) reverse-tender marketplace for UAE services. The owner writes in Arabic; reply in Arabic.

## Current phase: development only (until the owner gives explicit written approval to launch)
- Work on branch `claude/platform-review`. Keep every feature and fix already built; extend, never rebuild or duplicate tables/components.
- **No production:** do not create a production environment or project, do not turn on paid services, do not touch the original Manus database. Production hosting (Railway + AWS) is prepared but parked: `docs/hosting-railway-aws-ar.md`, `docs/release-runbook-ar.md`.
- **Test data only:** local MySQL databases (`labbio_ui` for the dev server, a fresh one per integration run, `labbio_rehearsal*` for migration rehearsals) and the Railway demo database (demo-only, marked `LABBIO_DEMO_DATABASE=yes`). Never real customer data, real payments or messages to real people.
- **Demo link:** https://labbio-demo.up.railway.app — Railway project `labbio-demo`, service follows `claude/platform-review`, so every push redeploys it. After a push, check the deployment and prove the change there (Railway verifier).
- Database changes: additive Drizzle migrations only (`pnpm drizzle-kit generate`), checked with `node scripts/release-preflight.mjs status`. No DROP/DELETE/RENAME of existing data.
- Before claiming something works, run it: `pnpm -s check`, `pnpm -s test`, the integration suite (needs `MANUS_WEBDEV_TEST_ACTIVE=1` and an isolated DB), `pnpm -s build`, and a browser check for UI changes. Report failures as they are.
- No secrets in files or chat. Integration keys that are missing stay missing (feature off), never invented or faked.
- Keep it ready for independent hosting: Manus settings stay optional (S3 storage, email/phone code sign-in, `SESSION_SECRET`).
