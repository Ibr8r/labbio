# Feature matrix — 2026-12-15, platform rows updated 2026-12-27 (R5)

**Implemented:** yes = source path exists; partial = subset/known gap; no = not found. **Tested:** yes = a matching test assertion is present in reviewed source; partial = selected assertions only; not yet = no adequate test located. This is a feature-coverage matrix, not a claim that every path is production-ready. Runtime evidence is summarized in [test-results.md](test-results.md).

Phase 0 = foundation/rules; 1 = discovery/onboarding/catalog; 2 = request/quote/auction/sealed; 3 = award/contract/delivery/finance; 4 = trust/admin/growth/deployment. Phase assignment is for organization, not a commitment/delivery timeline.

| Feature | Phase | Implemented | Tested | Notes / external requirement |
|---|---|---|---|---|
| Catalog 22 top / 112 sub / 502 services | 1 | yes | partial | `seed/catalog.json` and seed verified structurally; 43 integration assertions include seed rerun/demo isolation, not every service/category. Names/regulatory correctness not independently reviewed. |
| Catalog public tree/flat/search/get/regions/countries/tax rules/public info | 1 | yes | partial | `services/catalog.ts`; category tree dynamic fields/search. No pre-award provider directory. |
| Admin catalog create/update/merge | 1/4 | partial | partial | CRUD + audited merge. Merge moves direct children/deactivates source/updates direct request category; recursive descendant paths/levels and deeper request reclassification not a complete reparent engine. |
| Sign-in by email or phone code, sessions, logout, signed-in devices | 1 | yes | yes | Independent of Manus since the independence work (`server/services/auth/emailOtp.ts`, `phoneOtp.ts`, `sessions.ts`). Email/SMS delivery needs provider keys; on the demo codes go to the dev mailbox. |
| Demo login + demo users | 1 | yes | yes | HTTP test checks production 404; actual demo seed not run by docs agent. Seed has fictional users/privileged staff. |
| Buyer onboarding/profile | 1 | yes | not yet | `buyer.completeOnboarding`, preferences/workspace; UI completeness unverified. |
| Provider onboarding/business types/profile/docs/verification | 1 | yes | partial | Integration approves profiles/staff verification; portfolio/license authenticity not verified. Private storage configured externally. |
| Provider public stats/dashboard | 1 | yes | partial | Own dashboard/public-stats procedure, not public directory. Ratings only from reviews, no invented ratings. |
| Request wizard fields/items/drafts | 2 | yes | partial | Save/publish validated; frontend wizard pending/parallel work; all dynamic field types/browser behavior not exercised here. |
| BOQ import/parser/template | 2 | yes | not yet | `request.parseBoq`; rate-limit and allowed import format. Exact spreadsheet file import UX/limits not browser-verified. |
| Dynamic category fields | 2 | yes | not yet | Schema text/number/unit/date/select/multiselect/file/location/boolean; service required-field checks. All type-specific UI not verified. |
| Request internal approvals/policies/steps/self-approval prevention | 2/3 | yes | yes | Integration checks pending approval, owner/approver/finance role gates/self-approval. Policy config self-service is separate. |
| Anonymous eligibility matching/ranking | 2 | yes | partial | Domain tests and RFQ anonymous comparisons; rule-based, 10s process-local cache. No AI matching required. |
| RFQ quote submit/edit/revision/shortlist/withdraw | 2 | yes | partial | 3-provider quotes, revision paths in unit/service; not every revision/shortlist edge case asserted. |
| Sealed quotes buyer masking | 2 | yes | yes | Integration checks list/detail/compare/PDF masking before close and provider isolation; browser rendering not E2E verified. |
| Reverse auction decrement/min/max/anti-snipe/server time | 2 | yes | yes | Unit and 43-case integration source cover decrement %, bounds, late bid, cap, server sweep. Tests not run in docs pass. |
| Auction row lock/idempotency/concurrency | 2 | yes | yes | Integration asserts duplicate key and concurrent bids; actual test execution pending. No distributed database benchmark. |
| Auction withdrawal requests/staff review | 2/4 | partial | not yet | Recorded requests + audit; full staff disposition lifecycle not verified. Confirmed bids cannot be raised/silently deleted. |
| Compare side-by-side/value score/flags/weights | 2 | yes | partial | Compare assertions anonymous totals/flags/value score; configurable weights exist, not every weighting/UI behavior verified. Cheapest is a fact, not auto-award. |
| Full award transaction | 3 | yes | yes | Integration source checks atomic award/contract/project/reveal and second award rejection. |
| Partial award + quantity caps | 3 | yes | yes | Integration checks selected 2 of 3 rental lines; all residual/re-award after in-progress not covered. |
| Identity reveal post-award/scoped | 3 | yes | yes | Identity reveal rows and buyer/provider views asserted after award; anonymous before. No global directory reveal. |
| Contracts + typed e-signature + contract PDF | 3 | yes | partial | Integration both signatures activates contract; not legal/qualified signature validation. PDF AR/EN tests only quotation in reviewed acceptance file. |
| LPO/PO/rental/service contract types | 3 | partial | not yet | New award chooses PO/rental/service; schema retains lpo. **No government LPO/ERP submission** or separate LPO service verified. |
| Projects, milestones, start/complete/accept/reject | 3 | yes | yes | Integration contract-active start/milestone/delivery complete; every invalid transition/change-order combination not tested. |
| Change orders / bilateral approval | 3 | yes | not yet | Both approvals, proposer self-approval forbidden, value affects cap; no automated change-order E2E assertion located. |
| Deliveries / service receipts / partial delivery | 3 | partial | partial | Submit/accept/reject implemented; `service_receipt`, `delivery_note`, `partial_delivery` types exist. Full partial-delivery accounting/flow and receipt PDF not tested. |
| Site visits | 3 | partial | not yet | Table and possible relations only; full request/schedule/confirm/complete/reschedule API not verified. Do not claim booking feature. |
| Invoices / cap / VAT snapshot / PDF | 3 | yes | partial | Provider issuance, overpay/idempotent payment/confirm and no platform fee asserted. No labbio tax invoice. Invoice PDF route exists; not every AR/EN/financial edge tested. |
| Reported/confirmed payments/reject payment | 3 | yes | partial | Manual bank/cash/cheque/external online method, idempotency/confirm asserted; rejection path not fully integration-covered. No PSP/webhooks. |
| Refunds / credit notes | 3 | partial | yes | Provider requests a refund; buyer confirms/rejects after off-platform settlement. labbio does not hold funds; full PSP/refund execution is external. `credit_note` invoice type does not establish issuance. |ssuing service. |
| Reviews / reply / report / aggregate rating | 3/4 | partial | partial | Completed-project/unique author+project; integration buyer rates/provider replies, domain tests aggregates. Moderation/report lifecycle not fully verified. |
| Disputes / response / evidence / staff resolve | 3/4 | partial | partial | Open/respond/evidence/resolve; access boundaries in source and integration support/dispute scope assertions. Complete escalation/status/refund interaction not covered. |
| Support tickets | 3/4 | yes | partial | Create/list/message/staff update; integration participant/staff scopes. UI support console pending/parallel. |
| Messaging / clarifications / contact filter / blocks | 2/3 | yes | yes | Private thread access, contact removal, conversation-scoped message attachments and attachment replay/IDOR checks; contact filter heuristic, Arabic/obfuscated bypass not guaranteed. |
| Private file upload / download / MIME+magic byte | 2/3 | yes | yes | Integration sniff/active/foreign/anonymous upload checks. Real storage/signed URL requires external platform access. |
| Malware scanning | 4 | no | not yet | `scanStatus=pending`; no scanner/provider/scan worker. Quarantined status can be honored, not produced by scanner here. |
| Notifications in-app / preferences/dedupe | 4 | yes | not yet | notify/dedupe/read/preferences procedures; no exhaustive notification matrix assertion. |
| Email/SMS/WhatsApp/push | 4 | no | not yet | Outbox email job fails without transport; variables alone insufficient. No SMS/WhatsApp/push SDK/worker. External credentials + implementation required. |
| i18n Arabic/English + RTL | 4 | partial | yes | Dictionary/L(ar,en)/logical layout foundation; parallel pages, full AR/EN/RTL/UI flow not verified. Latin digits convention. |
| Dark mode / persistence | 4 | partial | partial | Theme controls/settings; all page/mobile appearance unverified. |
| PDF Arabic/English/bidi/font embedding | 3/4 | yes | partial | PDFKit+Bidi/Fontkit, selectable text; quotation AR/EN and sealed zeroing in integration. All docs/visual/bidi/page-break cases unverified. |
| Admin console APIs (staff-only) | 4 | yes | yes | Verification/users/catalog/CMS/flags/settings/audit/report/moderation; non-staff rejection asserted. Final browser smoke includes admin routes. |
| CMS/FAQ/help/legal drafts | 1/4 | yes | not yet | Seeded 15 pages and CMS APIs; legal/policy drafts needsLegalReview. Not legally approved content. |
| One money engine (amounts, VAT, discounts, allocation in fils) | 3 | yes | yes | `shared/money.ts` (R1, R5-1); unit tests on rounding and allocation; integration totals across award, contract, invoice and payment. |
| State machines for every transaction entity, one transition helper | 3 | yes | yes | 16 machines in `server/domain/statemachine.ts`, all moves through `moveStatus`/`moveAll`/`followRequest` with `WHERE status = from` and an audit entry (R2, R5-2). A few auction/approval writes remain direct, listed in the hub review file. |
| Available actions per person and transaction | 3 | yes | yes | `availableActions.ts` (19 action keys, R2, R5-3); integration tests per role. |
| Transaction integrity check (links, parties, paid amounts) | 4 | yes | partial | `pnpm integrity:check`, read-only (R5-5). Clean on the local demo copy; not yet run on the Railway demo (no change to the demo in R5). |
| One registry of notification types | 4 | yes | yes | `shared/notificationTypes.ts`, 155 types; `notify()` accepts only these (R5-4). |
| One status dictionary for every screen | 1 | yes | yes | `st.<kind>.<status>` in `client/src/i18n/dict.ts`; guard tests keep private tables out (W9, R5-4). |
| Feature flags OFF at launch / gating | 4 | yes | yes | Integration/domain flags default-off. Most flags not operational; escrow enable rejected; a flag does not install provider. |
| Audit log / staff audit view | 4 | yes | partial | Publish/verification/award and other actions audit; redaction, selected not exhaustive. Immutable retention/tamperproof storage not verified. |
| AI draft/price/category suggestions and smart-request reading (chat assistant removed) | 4 | yes, flag OFF | not yet | Built-in adapter and scrubPii; no automatic mutations. External LLM adapter/quality/privacy evaluation absent; flags remain OFF. |
| Payments online/PSP/webhooks/escrow | 4 | no | not yet | Manual record methods only; no PSP charge/webhook/refund provider. Escrow/custody prohibited by product boundary. |
| Alternate identity / 2FA | 4 | partial | partial | Staff two-step codes (TOTP, `auth/totp.ts`) exist. UAE PASS/Apple/Google and 2FA for customers are not implemented. |
| Companies/members/roles/branches/policies | 2/3 | partial | partial | Company creation/invites/roles and policy approvals asserted. Branch API/map, deeper policies, company billing not tested. Domain capability map does not prove all capabilities wired. |
| Rate limiting | 4 | partial | not yet | Process-memory per-operation limits; no distributed quota/store. Values in permissions doc. |
| SEO robots.txt/sitemap.xml/noindex | 4 | partial | not yet | Route middleware exists; live crawler/indexing/sitemap and client SEO completeness not verified. |
| Dark/public discovery/category/help/login pages | 1/4 | partial | not yet | Frontend work parallel; source foundation exists but this pass does not certify rendered pages. |
| Subscriptions/paid plans/ERP | 4 | no | not yet | Plans/subscriptions tables and flags only; no billing checkout/ERP integration. Free at launch. |
| Logical backup/restore | 4 | partial | not yet | Scripts authored; syntax check only, no actual dump/restore/TiDB/PITR verification. |
| Docker runtime | 4 | partial | not yet | Dockerfile configured/build result recorded in delivery notes; run/PDF/storage/network deployment not verified merely from file. |

## Test source inventory

Current `server/**/*.test.ts` includes `platform.test.ts`, `domain/domain.test.ts`, `auth.logout.test.ts`, `auth.teamRole.test.ts`, `db.teamRole.test.ts`, `imageGeneration.test.ts`, `imageGeneration.types.test.ts`, and the newly added `integration.acceptance.test.ts`. The integration suite is guarded by `MANUS_WEBDEV_TEST_ACTIVE=1`; otherwise it is skipped. It uses a real MySQL-compatible isolated DB and writes/seeds, plus an ephemeral HTTP server for uploads/PDF/health/production-demo-route tests. **Plain `pnpm test` skipping writes is not proof the integration assertions passed.** Node/Vitest does not run a browser; quoted “AR renders” is server PDF text extraction, not a visual browser/iPad/mobile check.

The 43 integration `it` cases are source assertions for: anonymous RFQ/award/reveal; regulated publish block; company approval/role gates/partial rental/PO-like contract/sign/start/milestones/delivery/invoice/payment; auction bounds/decrement/idempotency/concurrency/anti-snipe/late/expiry/no-auto-award; sealed masking/PDF/award/provider isolation; file sniffing/authorization/dev production 404/health; rerunnable seed/no demo in test/flags OFF/tax decimal rules; messaging contact filter/thread privacy/support-dispute participant scope; staff-only admin. They do not cover all features above.

## External requirements / not implementable here

| Requirement | Current status | Before claiming production support |
|---|---|---|
| PSP keys, sandbox, signed webhooks, settlement/refund integration | Not implemented/configured; manual reported/confirmed payment only | Licensed PSP contract, keys via secure environment, signature verification, idempotency/replay tests, refund/cancellation/chargeback policies, legal/privacy review. |
| Email provider, SMS/WhatsApp, push | Not implemented/configured; SMTP variables insufficient | Approved provider/sender, verified domain, consent/opt-out, templates, real transport/retry/suppression, UAE sender/WhatsApp approval where needed, credentials. |
| UAE PASS / Apple / Google / alternate identity / 2FA | Email and phone codes; staff TOTP | OAuth/identity implementation, recovery, account linking, security/accessibility/privacy review; provider keys. |
| Malware scanner | Pending only; no scan service | Sandbox/scanner, worker/quarantine policy, authorized credentials, false-positive handling. |
| Legal review terms/contracts/DPA/privacy/refund policy | Draft content needsLegalReview | Qualified legal counsel, applicable UAE law/entity review; no claim of compliance. |
| Regulated-category licensing/regulatory checks | Catalog flags + app blockers only | Jurisdiction/category authorization, prohibited-service policy, verification/licensing evidence; approval workflow not a completed legal determination. |
| Domain/trademark | Not verified/not cleared by code | Registrar/domain and trademark counsel/clearance; no ownership claim. |
| Qualified e-signature | Typed names only | Qualified/legal provider, identity assurance, audit/evidence, timestamp requirements. |
| Storage/managed DB/TLS/backups/PITR | Local or S3 storage (`server/storage*.ts`); demo on Railway with a volume and an in-database backup gate | Production hosting (Railway + AWS) is prepared and parked. Backups outside the MySQL disk and restore checks on a separate server are designed in `docs/ops/demo-backup-redesign-ar.md`, not applied. |
| AR/EN/RTL/dark/browser/accessibility | Foundation present; all pages/visual QA not verified | Browser/device/screen-reader/keyboard/performance pass; WCAG 2.2 AA is a goal, not certification. |

A backend procedure, database enum, flag, plan table or PDF route does **not** substitute for the external implementation/approval listed above.
