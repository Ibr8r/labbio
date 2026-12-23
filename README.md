# labbio

labbio is a bilingual Arabic/English reverse marketplace for services in the UAE. Buyers publish requirements; eligible providers submit offers, sealed bids or reverse-auction bids; buyers compare and award work. The server implements onboarding/verification, anonymous matching, quotes, awards, contracts, project delivery, invoice/payment reconciliation, reviews, disputes and support.

This documentation reflects code reviewed on **2026-12-15**. A server procedure is not proof that a UI page, external provider or legal requirement is complete.

## Boundaries and honest status

- **No funds held or processed.** Parties settle externally; labbio records a reported payment and the counterparty's confirmation. `online_provider` is only a payment-method value, not an integrated PSP. Escrow cannot be enabled through the admin API.
- **No labbio tax invoice.** The provider is responsible for its commercial/tax invoice. PDFs are generated application documents, not proof of tax registration or legal compliance.
- **Email over SMTP; no SMS/WhatsApp/push notifications.** Every in-app notification can also be emailed (see "Email notifications" below). SMS is used only for sign-in codes; SMS, WhatsApp and push notifications are not implemented.
- **Manus OAuth and phone sign-in.** UAE mobile numbers can sign in with a one-time SMS code once an SMS provider is configured and the `auth.phone_otp` flag is on (see "Phone sign-in" below). UAE PASS, Apple, Google and password accounts are not implemented. Development demo login is not production authentication.
- **AI OFF by default.** The built-in model adapter is used when flags are enabled, not an external LLM key. The assistant cannot award or accept work or modify records.
- **Free at launch.** Billing flags are off; no subscription checkout/commission flow is implemented. A `subscriptions` table does not establish billing functionality.
- Regulated categories are catalog flags and save/publish blockers pending licensing/market review, not legal approval.
- Contracts use typed-name acceptance, not qualified/legal e-signature. Legal drafts need professional review.
- Files are private and magic-byte checked; **no malware scanner is configured**. Storage/managed platform durability and security are not verified from local source alone.

## Stack and architecture

React 19, Vite 7, Tailwind CSS 4, Wouter, TanStack Query, tRPC 11, Zod, Express 4, Multer, Drizzle ORM, MySQL2, MySQL/TiDB, Manus OAuth/platform services. Node.js **20+** is the prerequisite; the Dockerfile uses Node 22. Decimal.js handles money, ULID domain IDs, PDFKit/Fontkit/Bidi-js Arabic/English PDF layout.

The SPA builds to `dist/public`. Express serves API/OAuth/PDF/private-file routes and the client/static fallback. `/api/trpc` assembles routers in `server/routers.ts`. `actorProcedure` loads active roles, memberships, profiles and settings; `staffProcedure` applies staff capabilities. Business logic is in `server/domain` (pure rules) and `server/services` (DB transactions/APIs). The schema has 67 tables with **no database foreign keys**; app-level integrity, explicit transactions and locks apply. See [ERD](docs/ERD.md), [API](docs/API.md), [state machines](docs/state-machines.md) and [permissions](docs/permissions.md).

An in-process worker runs every 30 seconds unless `APP_ENV=test` or `DISABLE_WORKERS=1`. Multi-replica coordination is not implemented. Managed services are platform dependencies, not included local infrastructure.

## Prerequisites and environment

Install Node.js 20+ and pnpm. The package manager is pinned to `10.18.0` through Corepack. Provide a MySQL/TiDB `DATABASE_URL`; migrations/seeds do not provision a DB. Use secure TLS-capable credentials if the provider requires encryption.

Copy `.env.example` to `.env.local` or inject production values through the platform. **Never commit environment files, database credentials, cookies, JWTs or API keys.** `.gitignore` excludes `.env*` except `.env.example`. Code reads runtime variables; do not assume every script automatically loads `.env.local`. Export them in your shell or use the Manus environment.

| Variable | Required | Purpose / development value | Handling |
|---|---|---|---|
| `DATABASE_URL` | Yes for DB work | `mysql://labbio:CHANGE_ME@127.0.0.1:3306/labbio_dev` | Secret. Drizzle CLI and MySQL2 pool use it directly. |
| `MANUS_PROJECT_ID` | Platform/OAuth runtime | Empty unless supplied by Manus; project identifier | Deployment-specific. |
| `MANUS_JWT_SECRET` | Platform/OAuth runtime | Empty unless supplied; unique random session-signing secret | Secret. |
| `MANUS_OAUTH_API_URL` | Manus OAuth runtime | Empty unless supplied; OAuth base URL | Non-secret platform endpoint. |
| `MANUS_API_URL` | Platform adapter runtime | Empty unless supplied; built-in model/platform endpoint | Non-secret endpoint. |
| `MANUS_API_KEY` | Platform adapter runtime | Empty unless supplied; platform credential | Secret. AI flags still OFF. |
| `NODE_ENV` | Recommended | `development`; `production` disables demo login | Runtime mode. |
| `APP_ENV` | Optional | Empty normally; `test` for isolated tests; `production` for guards | Not a DB boundary. |
| `PORT` | Optional | `3000` | Express/static listener. |
| `OWNER_OPEN_ID` | Optional, legacy | Empty; legacy owner bootstrap hint | Not a substitute for staff-role administration. |
| `DISABLE_WORKERS` | Optional | Empty; `1` disables worker | Avoid duplicate workers in scaled/test deployments. |
| `ALLOW_TEST_SEED` | Dangerous optional override | Empty; `1` bypasses test-seed guard | Isolated test DB only, never shared managed DB. |
| `ALLOW_DEMO_SEED` | Dangerous optional override | Empty; `1` bypasses demo production guard | Not recommended; demo includes privileged accounts. |
| `SMTP_URL` | For email | SMTP connection URL, e.g. `smtps://USER:CHANGE_ME@email-smtp.me-central-1.amazonaws.com:465` | Secret. Any SMTP provider works (SES, SendGrid, Mailgun, Microsoft 365). |
| `SMTP_FROM` | For email | `labbio <no-reply@your-domain.ae>` | Must be a verified sender/domain at the provider (SPF, DKIM, DMARC). |
| `EMAIL_REPLY_TO` | Optional | Empty or `support@your-domain.ae` | Reply-To header. |
| `APP_BASE_URL` | For email | `https://labibid.com` | Public origin for links in emails. |
| `EMAIL_LINK_SECRET` | Optional | Empty; falls back to `MANUS_JWT_SECRET` | Secret. Signs one-click unsubscribe links; rotating it invalidates links in old emails. |
| `SMS_PROVIDER` | For phone sign-in | `twilio` (production) or `log` (development: codes go to the server log; refused in production) | |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | For phone sign-in | From the Twilio console | Secret (auth token). |
| `TWILIO_MESSAGING_SERVICE_SID` | For phone sign-in (recommended) | `MG...` | A Messaging Service holding the UAE-registered sender ID. Takes precedence over `SMS_FROM`. |
| `SMS_FROM` | For phone sign-in (if no messaging service) | Registered alphanumeric sender ID, e.g. `labbio` | UAE operators drop SMS from unregistered senders. |
| `SMS_DAILY_CAP` | Optional | `1000` | Platform-wide ceiling on codes per UTC day (protects against SMS pumping fraud). |
| `OTP_SECRET` | Optional | Empty; falls back to `MANUS_JWT_SECRET` | Secret. Hashes codes and IP addresses. |
| `TRUSTED_PROXY_HOPS` | Optional | `1` | Reverse proxies in front of the app; the client IP for rate limits is read from `X-Forwarded-For` accordingly. `0` uses the socket address. |

These are all `process.env` names found in reviewed app/config source. Test-harness environment variables are injected by the harness, not application configuration. No PSP, push or provider-directory variables exist.

## Install and run

All commands below exist in `package.json`. Database commands write to the DB selected by `DATABASE_URL`.

```bash
pnpm install
# Export DATABASE_URL and required platform variables securely before these:
pnpm db:migrate
pnpm seed
pnpm seed:demo     # development only
pnpm dev
```

Verification/build/deployment commands:

```bash
pnpm check
pnpm test
pnpm build
PORT=3000 pnpm start
```

### Acceptance tests and CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request: typecheck, unit tests and build, then the acceptance scenarios against a throwaway MySQL 8.0 service with an in-memory storage stub. To run the acceptance suite locally, use an **empty, isolated** database (the suite writes data and seeds test accounts). The PDF checks also need `pdftotext` (package `poppler-utils`):

```bash
node scripts/test-storage-stub.mjs &      # in-memory stand-in for the platform storage API
export DATABASE_URL=mysql://USER:PASS@127.0.0.1:3306/labbio_it MANUS_API_URL=http://127.0.0.1:4599 MANUS_API_KEY=local-test
pnpm db:migrate
pnpm test:integration
```

`pnpm build` runs Vite then esbuild, producing `dist/public` and `dist/index.js`. `pnpm start` sets production mode and runs `node dist/index.js`. Do not rerun migrations/seeds against the shared dev DB just to verify deployment.

| Script | Actual command / use |
|---|---|
| `dev` | `NODE_ENV=development tsx watch server/_core/index.ts`; default port 3000. |
| `build` | `vite build && esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm --outdir=dist`. |
| `start` | `NODE_ENV=production node dist/index.js`. |
| `check` | `tsc --noEmit`. |
| `format` | `prettier --write .`; can change unrelated source. |
| `test` | `vitest run`; Node environment, `server/**/*.test.ts`/`server/**/*.spec.ts`. |
| `db:push` | `drizzle-kit generate && drizzle-kit migrate`; writes schema/migration history. |
| `db:migrate` | `drizzle-kit migrate`; applies checked-in SQL only. |
| `dev:static` | `vite --host 0.0.0.0 --port ${PORT:-3000} --strictPort`. |
| `build:static` | `vite build`; client only. |
| `seed` | `tsx server/seed.ts`; base data. |
| `seed:test` | `APP_ENV=test tsx server/seed.ts --test`. |
| `seed:demo` | `tsx server/seed.ts --demo`; development-only labelled demo data. |
| `demo:purge` | `tsx server/purgeDemo.ts`; dry-run by default, add `--yes` to delete labelled demo rows/users; refuses `APP_ENV=production`. |
| `worker:sweep` | `tsx -e "import(\"./server/services/workers\").then(async m=>{console.log(await m.sweepDeadlines());process.exit(0)})"`; deadline sweep only, no outbox dispatch. |

## Seeds and demo accounts

**Managed dev/test/prod database is shared according to the assignment constraint.** `APP_ENV=test` and mocked callers do not isolate it. Use an isolated harness before migrations or write tests. Do not run any seeds/migrations here during documentation-only work.

Base seed (`pnpm seed`) upserts countries/regions, fills missing VAT/flags/settings/plans/CMS/catalog and dynamic fields. It is not a blanket delete, but is not wholly non-destructive: catalog rows are marked active/sort metadata reset, and some existing settings/CMS/flags are not overwritten due insert-only/no-op behavior. Review/export admin changes before reseeding.

Demo seed is labelled fictional development data, with `.test` users, fictional providers/licenses and an internal company. No real verified-provider claim is made. `demo_seeded` short-circuits the demo **dataset**, but staff account/role upserts execute first. Demo users use `openId=demo:<email>` and `loginMethod=demo`; the staff account gets `role=admin` and `super_admin`.

| Email | Role |
|---|---|
| `admin.staff@demo.labbio.test` | Layla; super_admin/admin staff console |
| `maryam.buyer@demo.labbio.test` | Arabic buyer/company owner |
| `khalid.approver@demo.labbio.test` | Buyer-company approver |
| `sara.finance@demo.labbio.test` | Buyer-company finance |
| `ahmed.school@demo.labbio.test` | Buyer |
| `owner.gulfcool@demo.labbio.test` | Gulf Cool AC owner/provider company |
| `owner.coolline@demo.labbio.test` | Cool Line Technical Services owner/provider |
| `owner.brightnest@demo.labbio.test` | Bright Nest Cleaning Services owner/provider |
| `owner.falconit@demo.labbio.test` | Falcon IT Solutions owner/provider |
| `owner.safescaff@demo.labbio.test` | SafeScaff owner/provider |
| `owner.aquashield@demo.labbio.test` | AquaShield owner/provider |

Demo seeding has been exercised in an isolated database. Before publishing a database that has demo data, run `APP_ENV=development pnpm demo:purge` to review the dry-run, then `APP_ENV=development pnpm demo:purge --yes` to remove demo users and rows. The purge preserves catalog, countries, CMS and other protected seed data. With demo data seeded, login routes are:

```bash
curl http://localhost:3000/api/dev/demo-users
curl -c /tmp/labbio-cookies.txt \
  -H 'Content-Type: application/json' \
  -d '{"email":"maryam.buyer@demo.labbio.test"}' \
  http://localhost:3000/api/dev/login
```

`GET /api/dev/demo-users` returns at most 30 demo users; `POST /api/dev/login` sets a one-year session cookie. Both return **404 if `NODE_ENV=production` or `APP_ENV=production`**. Cookies are secrets; do not commit the output. Production login uses Manus OAuth.

## Real business flow

1. **Discover** 22 top categories, 112 subcategories, 502 services. Catalog seed data and public catalog/CMS APIs are implemented.
2. **Post** through the request API/wizard: `request.saveDraft/publish`; category chain, dynamic fields, items, deadlines, auction rules and internal approvals are server-validated.
3. **Match** on publish by active/verified provider specialty, category ancestors, emirate/service area and invitation scope. Buyers do not get a pre-award provider directory. Matching uses a 10-second in-process cache.
4. **Quote** using RFQ (`quote.saveDraft/submit/requestRevision/withdraw`) or sealed quotes with server-side masking. Auction bids use a total offer and progressively lower bids. Providers see their own offer; buyers cannot see sealed price/detail until official close.
5. **Compare** (`quote.compare/detail/shortlist`, `auction.state`) with value-score facts, not a mandated cheapest choice.
6. **Award** (`award.accept`) in a request-row-locked transaction. No automatic auction award. Partial awards consume request quantities, require `allowPartialAward`, and an auction permits one active award per provider. Full award rejects other submitted offers; partial awards can coexist with remaining quantities.
7. **Reveal** through `identity_reveals` to authorized award parties. Contacts, private address and hidden budget remain hidden before award.
8. **Contract/PO** (`contract.sign`) creates purchase-order/rental/service contract types; supply uses `purchase_order`. “LPO” is a purchase-order UI/document label, not a separate government submission integration. Both typed-name signatures are required before work starts.
9. **Project** (`project.start`, milestone complete/accept, change orders, `submitDelivery/decideDelivery`) runs under an active contract. Both parties approve changes; proposer cannot approve their own change. Delivery acceptance completes project/contract/provider/request progress; rejection reopens work.
10. **Invoice/payment claim** (`billing.createInvoice`) caps active invoiced value at contract plus approved changes and stores a tax snapshot. Provider invoices; labbio does not issue tax invoices.
11. **Payment reported/confirmed** (`billing.reportPayment/confirmPayment`): settlement happens outside labbio; counterparty confirms. Confirmed payments only affect invoice balance. Reporting party cannot confirm its own payment.
12. **Review/dispute** (`review.*`, `dispute.*`): completed-project gate and unique author/project review; separate private evidence/messages and staff dispute resolution.

## Email notifications

Each in-app notification can also be sent by email (`server/services/email`). The email is built from the notification itself, so it carries the same pre-award privacy (provider aliases, no buyer contacts).

- **Turning it on:** set `SMTP_URL`, `SMTP_FROM` and `APP_BASE_URL`, restart, then a platform admin enables the `notifications.email_provider` flag in Admin → Flags (the server refuses while settings are missing). Turning the flag off stops sending immediately; queued emails are skipped.
- **Delivery:** `notify()` adds an `email.notification` outbox row in the same transaction; the worker sends it over SMTP, retrying transient errors up to 5 times with backoff and failing 5xx rejections at once. Skipped emails are marked done with a note in `lastError` (opted out, demo account, missing address, reserved test domain).
- **Language:** the recipient's saved locale (Arabic RTL by default, English LTR).
- **User control:** `/account/notifications` turns categories on or off (opportunities, offers, auctions, messages, deals). Account and security emails cannot be turned off. Every optional email has a signed one-click unsubscribe link (RFC 8058 `List-Unsubscribe`).
- **Noise limits:** message emails never include the message text and are limited to one per conversation every 15 minutes; auction bid, rank and extension emails to one per auction every 30 minutes. Admin broadcasts stay in-app only.

## Phone sign-in

UAE mobile numbers (+971 5X XXX XXXX) can sign in with a 6-digit SMS code (`server/services/auth`). A new number creates an account and asks for a name; an existing account can add or change its number at `/account/phone` and then sign in with it.

- **Turning it on:** set `SMS_PROVIDER=twilio` with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_MESSAGING_SERVICE_SID` (or `SMS_FROM`), restart, then a platform admin enables the `auth.phone_otp` flag in Admin → Flags (the server refuses while settings are missing). Turning it off hides the option and stops pending codes. Set `APP_BASE_URL` so the SMS ends with the WebOTP line that lets Android browsers fill the code.
- **Codes:** random 6 digits, valid 5 minutes, at most 5 tries, usable once. Only an HMAC is stored (`phone_otp_challenges`).
- **Limits** (counted in the database, so they hold across instances): one code per number per minute, 5 per hour and 10 per day; 30 per network per hour; `SMS_DAILY_CAP` per day for the whole platform. Codes go to UAE mobiles only, which closes the international SMS-pumping route.
- **Accounts:** phone accounts have `loginMethod = "phone"` and a random `openId` (`phone:<ULID>`), never derived from the number, so a number that moves to a new person cannot open the previous owner's account after that owner changes it. A number belongs to one account at a time (unique index). Suspended accounts cannot sign in. Sign-ins, sign-ups and number changes are audited with the number masked.
- **Known limit:** like any SMS sign-in, whoever controls a number controls its account. If a carrier recycles a number whose owner never changed it on labbio, the new holder gets that account. Two-factor authentication and recovery email are not implemented yet.

## Privacy and security

Server response shaping removes buyer identity/contact/private address/hidden budget. Per-request provider aliases replace public identity; quote text rejects exact provider names/contact leaks. Message filtering removes email, URL, social handles, long phone-like values and Arabic contact requests before reveal. A project conversation is considered post-award. **Heuristic filters are not a guarantee against every disclosure or re-identification.**

Ownership/org membership/capabilities are checked explicitly; IDOR/nonmember paths mostly return 404, with action-specific 403 cases. Staff roles are distinct from org roles. Commercial request access is not granted to all staff. File/dispute views have specific access checks. Audit redacts sensitive keys to depth 5; this is not an exhaustive immutable WORM audit. Rate limits are process-local memory, not distributed. No penetration test/compliance certification is claimed.

## Money/tax/numbering

Decimal.js strings, precision 40, HALF_UP per line to 2 decimals; quantities to 4. VAT comes from active time-effective `tax_rules`, seeded UAE standard 5% effective 2018-01-01. Provider overrides are accepted by quote APIs. Missing applicable rule → 0% with “No tax” label, not a legal exemption determination. Fees have their own tax rates; inclusive/exclusive quote math is defined in `domain/money.ts`.

Quote/award/invoice calculations are not identical: auction totals start tax-exclusive; award partials prorate fees/tax; invoice splits remaining contract value using contract snapshot VAT or current data. There is no government tax filing, labbio-issued tax invoice or automatic legal tax-registration validation.

ULIDs are 26-character domain IDs; auth users use integer IDs. `nextDocNo` uses locked `LAB-XXX-YYYY-000001` counters. `LAB-PAY` is reused for payment claims and payment records, and multiple partial awards may use one quotation. Shared prefixes do not imply every business object's uniqueness.

## i18n, RTL, dark mode and PDFs

Client dictionary/`L(ar,en)` and direction/theme controls exist; Arabic is the seeded default and preferences are per-user. Display uses Latin digits. **UI/RTL/dark-mode completeness is not verified by static source review**; page work/test passes remain separate.

PDFKit/Fontkit plus Bidi-js compute Unicode bidi levels, split/mirror runs, wrap words and place real embedded/selectable glyphs. Cairo covers Arabic/Latin; Inter covers Latin. Some bidi/page-break/visual edge cases remain unverified.

`server/pdf/doc.ts#fontDir()` checks in order:

1. `<process.cwd()>/server/assets/fonts`
2. `<process.cwd()>/assets/fonts`
3. `<dist-assets-parent>/assets/fonts`
4. `<dist-assets-grandparent>/assets/fonts`
5. `<process.cwd()>/dist/assets/fonts`

The required files are `Cairo-Regular.ttf`, `Cairo-SemiBold.ttf`, `Cairo-Bold.ttf`, `Inter-Regular.ttf`, `Inter-SemiBold.ttf`, `Inter-Bold.ttf`. Directory selection probes `Cairo-Regular.ttf`. The Dockerfile uses working directory `/app` and copies to **`/app/assets/fonts`** (candidate 2). Fonts are not bundled into `dist/public`. See [NOTICE](server/assets/fonts/NOTICE.md).

## Flags and external requirements

Seeded billing/growth/AI/integration flags start OFF. Enabling flags does not install providers. Escrow is additionally rejected by `admin.setFlag` because labbio holds no funds. Most flag keys do not have a working implementation in this code; see [feature matrix](docs/feature-matrix.md).

External requirements: licensed PSP + sandbox/production keys + signed webhooks + settlement/refund/security review; email provider/verified domain/transport; authorized UAE SMS/WhatsApp/push credentials; alternate identity/2FA implementation; malware scanner; reviewed legal terms/contracts/DPA; regulated-category licensing/market review; domain/trademark clearance; qualified e-signature integration. No online checkout, ERP integration or public pre-award provider directory is implemented.

## Local demo (Docker)

Try the whole site on your computer with Arabic demo data and one-click demo sign-in:
`docker compose -f docker-compose.demo.yml up --build`, then open http://localhost:3000/dev/demo.
See [docs/local-demo.md](docs/local-demo.md). It uses its own database and never touches production.

## Docker and Manus deployment

The Dockerfile installs pnpm/frozen lockfile dependencies, runs `pnpm build`, keeps fonts, uses non-root `node`, serves `dist/public`, exposes/honors 3000 and runs `node dist/index.js`. No application secrets are baked in. Runtime DB/OAuth/storage values must be injected securely.

```bash
docker build -t labbio:local .
docker run --rm -p 3000:3000 \
  --env-file /secure/path/labbio.runtime.env \
  labbio:local
```

No DB container or secret fixtures are bundled. Unauthenticated health path: **`GET /api/health`**. The reviewed entrypoint does not perform a blocking database health probe, so process health does not prove DB availability. Docker build/run and PDF runtime verification status will be recorded in the delivery report.

Publish through the Manus project flow with platform-managed runtime/configuration. This documentation assignment did not publish, checkpoint, commit, push, restart the dev server or change application code. Dockerfile presence is not proof of a completed platform publish.

## Backup and testing

See [backup/restore](docs/backup-restore.md). Both scripts read `DATABASE_URL`; restore requires an explicit empty/new database and `--yes`. **Take a logical dump/export before migrations, destructive tests or restore.** Managed provider backups/PITR, retention and TiDB/TLS details are **not verified** by repository source.

Verification results are recorded in [docs/test-results.md](docs/test-results.md). The current suite includes unit/domain tests, a 43-test isolated acceptance suite, and a 107-visit Playwright smoke pass covering guest/buyer/provider/company/admin routes in Arabic and English, desktop and mobile. “Not yet” in the feature matrix means no adequate coverage exists for that specific edge, not that the feature is broken.

**Shared managed DB:** do not run write tests or seeds just because `APP_ENV=test` is set. Use `manus-webdev-test` for isolated writes, DDL, HTTP and browser tests. It supplies an ephemeral DB/secrets, strips live third-party keys and cleans processes.

Conceptual future commands (not run):

```bash
manus-webdev-test run --env APP_ENV=test -- pnpm seed:test
manus-webdev-test run -- pnpm test
manus-webdev-test run --empty-db --setup "pnpm db:migrate" -- pnpm test
manus-webdev-test run --server "PORT=\$PORT NODE_ENV=test pnpm dev" --with-auth -- pnpm exec playwright test
```

The wrapper injects its own DB/secret context; use it with the intended isolated harness, not resident port 3000. No resident server receives E2E writes. If unavailable, use `manus-test-db run --empty -- ...` for migration checks or read-only/rolled-back tests. Reference: `/home/ubuntu/skills/webdev/references/isolated-test-environment.md`.

## Limitations / unverified items

Published requests are excluded from quote-expiry sweeps by design; deadline handling is documented in [state machines](docs/state-machines.md). Refunds are now a two-step off-platform flow: a provider requests, the buyer confirms or rejects, and labbio never holds funds. Message attachments are implemented with conversation-scoped draft uploads and server-side linking, but no malware scanner is configured, so files remain pending/quarantined according to external scanning requirements. Managed storage/OAuth/TLS/backup configuration, legal compliance, UAE licensing/regulatory authorization, qualified e-signature, and external email/SMS/push/PSP/identity integrations remain unverified or deferred. See [status](docs/status.md), [test results](docs/test-results.md), and [decisions](docs/decisions.md).

## Project structure

```text
labbio/
├── README.md / requirements.md / architecture.md
├── package.json / pnpm-lock.yaml / pnpm-workspace.yaml
├── tsconfig.json / vite.config.ts / vitest.config.ts / drizzle.config.ts
├── Dockerfile / .dockerignore / .gitignore / .env.example
├── client/
│   ├── index.html / public/
│   └── src/                       React SPA, i18n, components/pages
├── shared/                        Shared types/constants
├── drizzle/
│   ├── schema.ts                  67 tables, no FKs
│   ├── 0000_initial_users.sql
│   ├── 0001_labbio_domain.sql
│   ├── 0002_*.sql                 Organization linkage migration if present
│   └── meta/                      Migration journal
├── seed/catalog.json              Catalog seed tree
├── scripts/
│   ├── gen-catalog-seed.mjs
│   └── backup.sh / restore.sh
├── server/
│   ├── _core/                     Entry/env, OAuth/session, tRPC, adapters
│   ├── http/                      API files/PDF/SEO and dev login
│   ├── domain/                    Rules: money, privacy, matching, auction, RBAC, state machines
│   ├── services/                  Catalog/onboarding/requests/deals/admin/messaging/workers/AI
│   ├── pdf/                       Bidi layout and PDF builders
│   ├── assets/fonts/              Cairo/Inter TTF and NOTICE.md
│   ├── seed.ts / seedDemo.ts / seedCmsContent.ts
│   └── *.test.ts                  Node/Vitest tests
└── docs/
    ├── ERD.md / API.md / state-machines.md / permissions.md
    ├── feature-matrix.md / decisions.md / backup-restore.md
    └── status.md                  Supersedes removed PROGRESS.md
```

See [current status](docs/status.md) for verified items and remaining work.
