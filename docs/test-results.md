# Test results — labbio

Run date: **2026-12-15**. These are the checks actually run during this build; they are not a substitute for external operational, legal or security review.

## Automated tests

- `npx tsc --noEmit -p .`: passed with zero TypeScript errors after the final client/server changes.
- `pnpm test`: **7 test files passed, 1 skipped; 143 passed, 43 skipped**. The skipped tests are environment-dependent integration coverage outside the isolated harness.
- `manus-webdev-test run -- pnpm exec vitest run server/integration.acceptance.test.ts`: **1 file passed; 43/43 tests passed**. This covers RFQ/quotes/award/contract/project/delivery/review, privacy and sealed bids, auctions, approvals/RBAC, billing/payment boundaries, uploads, messaging privacy, disputes/support and admin staff gates.
- `pnpm build`: passed. Vite and esbuild produced `dist/public` and `dist/index.js` (approximately 477 KB server bundle; the client chunk warning is non-fatal).

## Browser smoke test

`scripts/smoke.py` ran against the resident development server using system Chromium and Playwright. It visited **107 pages, with 107 passed and 0 failed**, across guest, buyer, provider, company and admin personas; Arabic and English; desktop and mobile routes where applicable. The script collected console/page errors, failed 5xx tRPC responses, visible body text and links. Direction checks were **54 RTL/Arabic** and **53 LTR/English** results. Screenshots and machine-readable output were generated under `shots/` and are intentionally gitignored.

The smoke pass also found and led to fixes for the Radix empty-select crash, protected-session bootstrap for guests, accidental OAuth redirects from public pages, a hook-order error in provider quotes, duplicate demo memberships, and nested paragraph markup in empty states. The final smoke run was clean.

## Data and migration checks

- The `0003_message_attachments.sql` migration was applied to the managed development database and the new `attachments.conversationId` column was verified.
- Demo purge was exercised in an isolated database: demo seed created 11 labelled users, 22 top categories, 112 subcategories, 502 services, 6 countries, 14 CMS pages, 9 memberships, 5 requests and 6 quotations; purge deleted 197 demo-linked rows and 11 demo users. Categories, countries and CMS rows remained intact. A second purge was idempotent, and `APP_ENV=production pnpm demo:purge` refused to run.
- Duplicate demo organization memberships in the managed development database were repaired, retaining the earliest row for each `orgId + userId`; a follow-up query found zero duplicates.
- `GET /api/health` returned HTTP 200. `GET /manus-routes.json` returned the route manifest (moved to deploy/manus/ later; no longer served).

## Not run or not proven here

The following still require external setup or a separate acceptance process: real Manus OAuth provider connectivity and production cookie behavior; durable/private storage and signed-URL configuration; email, SMS, WhatsApp and push delivery; PSP/webhooks/refunds; malware scanning; UAE PASS/alternative identity and 2FA; legal review of terms/privacy/contracts and typed-name acceptance; UAE licensing and regulated-category review; qualified e-signature; production backups/PITR/TLS; load/distributed rate-limit testing; and full browser workflows with real uploads, OAuth and external services.

The smoke test is a rendering/regression check, not a complete browser E2E suite. It does not prove every form submission, external integration, accessibility criterion or mobile visual detail.
