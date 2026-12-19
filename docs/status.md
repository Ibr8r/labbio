# Current status — labbio

Updated **2026-12-15** after the final code, integration, build and browser-smoke pass. This document distinguishes implemented code, runtime evidence and external requirements.

## Implemented product surface

- Bilingual Arabic-first / English UI with persisted RTL/LTR locale, light/dark theme foundation, responsive buyer, provider, company and staff/admin workspaces.
- Public catalog and CMS/help pages backed by the seeded UAE-first catalog: 22 top categories, 112 subcategories and 502 services.
- Authenticated Manus OAuth session handling plus development-only labelled demo login.
- Buyer/provider onboarding, organizations, members, roles, branches, approval policies and staff capabilities.
- Request lifecycle: draft, dynamic fields, attachments, publish, matching, RFQ, quote revisions/shortlists, sealed bids and reverse auctions.
- Privacy controls: per-request provider aliases, provider-visible request filtering, hidden buyer contact/private address/budget, pre-award message contact filtering, sealed-bid masking and scoped private files.
- Atomic award, identity reveal, typed-name contract acceptance, projects, milestones, deliveries, change orders and reviews.
- Provider invoices and reported payments with counterparty confirmation. labbio does not issue tax invoices, hold funds or operate escrow.
- Refund requests are explicitly two-step: provider requests; the buyer confirms or rejects after money is settled off-platform. Payment/invoice state changes only after confirmation.
- Private messaging attachments: conversation-scoped draft upload, server-side ownership checks, message linking, download authorization and attachment replay/IDOR protection.
- Disputes, support tickets, in-app notifications, moderation, audit logging, PDF routes, admin APIs and flag-gated AI adapters.
- Demo-data purge command, migrations, backup/restore scripts and API/ERD/permissions/state-machine/feature documentation.

## Verified results

See [test-results.md](test-results.md) for exact commands and limitations.

- TypeScript: zero errors.
- Unit/domain/platform suite: 143 passed, 43 skipped.
- Isolated acceptance suite: 43/43 passed.
- Production build: passed.
- Browser smoke: 107/107 visits passed, zero console/page/API failures; Arabic results were RTL and English results were LTR.
- Demo purge and migration checks passed in isolated/managed environments.

## Deferred or external requirements

1. Configure and verify production Manus OAuth, durable private storage, TLS, backups/PITR and deployment settings.
2. Connect and test email/SMS/WhatsApp/push providers, PSP/webhooks, external refund execution, malware scanning, alternative identity providers and 2FA.
3. Obtain professional legal review for privacy, terms, contracts, category restrictions and typed-name acceptance; complete UAE licensing and regulated-category checks.
4. Decide launch billing/growth policy. Billing flags remain OFF; there is no mandatory commission, hidden fee, subscription checkout or escrow.
5. Run a dedicated accessibility audit, load/distributed rate-limit test, full browser E2E workflow and visual QA with real external services.

## Known product boundaries

- Published requests are intentionally excluded from quote-expiry processing; reverse-auction expiry never awards automatically.
- The malware scanner is not configured. Files are MIME/magic-byte validated and stored with `scanStatus=pending`; quarantined/rejected files cannot be downloaded.
- Email outbox rows and in-app notifications exist, but no external delivery transport is configured.
- Payment and refund actions record bilateral events only; labbio never holds or transfers money.
- Regulated categories are blocked or review-gated according to data flags; the application is not legal or licensing approval.
