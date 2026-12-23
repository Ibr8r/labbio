# Decision log — 2026-12-15

Decisions are inferred from the current requirements, architecture, schema and service implementation, not from an unrecorded product meeting. A decision describes the present implementation; it is not evidence that acceptance, legal approval or external integrations are complete.

| ID | Date | Decision | Rationale | Alternatives / limits |
|---|---|---|---|---|
| D-001 | 2026-12-15 | Manus OAuth only | Avoid credential/password/OTP storage and provider onboarding in this build; use platform session infrastructure | UAE PASS/Apple/Google or passwords would require implemented OAuth/credential flows, recovery and provider configuration. Not implemented. |
| D-002 | 2026-12-15 | No public pre-award provider directory | Buyers match on eligibility, not shopping public provider profiles | A public directory is not implemented. Verification/public stats procedures are not a browse-all directory. |
| D-003 | 2026-12-15 | Per-request provider alias | Replaces identity pre-award while preserving comparison | Quote alias is A/B/… in creation order. Identity reveal only through authorized accepted-deal paths; not global deanonymization. |
| D-004 | 2026-12-15 | Contact filtering in free text and messages | Reduce platform bypasses before identity reveal | `filterContactInfo` is heuristic. URLs, email, social handles, phone-like strings and Arabic contact requests are filtered; no guarantee against spelling tricks/obfuscated channels. |
| D-005 | 2026-12-15 | Server-side sealed masking | Never rely on hiding fields in the browser | Buyer quote/detail/compare/PDF views mask price, line items and identity until official close; providers can view their own submitted offer. Staff do not gain automatic sealed access. |
| D-006 | 2026-12-15 | Auction transaction row lock + idempotency key + anti-snipe cap | Prevent double/late writes and uncontrolled extension | Lock request, then auction; unique provider+idempotency key. First bids need bounds, later bids must strictly improve own bid by decrement. Server time/`FOR UPDATE`, not client clock. |
| D-007 | 2026-12-15 | Manual payment report + counterparty confirmation | No licensed PSP/funds custody or provider webhook setup at launch | Bank/cash/cheque/externally settled online payment methods only. Reporter cannot confirm own payment. Invoice balance uses confirmed records. No PSP charge/webhook endpoint exists. |
| D-008 | 2026-12-15 | VAT from `tax_rules`; UAE standard 5% seeded | Data-driven rates/time-effective rules, no platform tax-invoice issuance | UAE standard 5% is seed data, not a universal exemption/rate guarantee. Missing rule → 0% “No tax”. Provider tax registration/compliance not verified. |
| D-009 | 2026-12-15 | Decimal.js strings, HALF_UP per line | Avoid binary floating-point currency drift and round consistently | Precision 40 in arithmetic; two-decimal monetary rounding, four-decimal quantities. Quote inclusive/exclusive and award/invoice calculations are not one universal algorithm; see money notes. |
| D-010 | 2026-12-15 | PDFKit + Bidi-js + Fontkit + Cairo/Inter static fonts | Need selectable Arabic/English text and embedded fonts | Server computes bidi/wrapping. Not a complete CSS/typesetting engine; all Unicode shaping/page-break/visual cases unverified. Client also loads Google Fonts. |
| D-011 | 2026-12-15 | 26-character ULIDs for domain IDs | Stable application-generated IDs without database UUID dependencies | Auth `users.id` is integer for platform integration; natural country codes and several explicit keys exist. No assumption every ID is ULID. |
| D-012 | 2026-12-15 | No database FKs/CHECK/FULLTEXT; app-level integrity | Avoid TiDB DDL constraints inconsistency; state/capability checks live in services | Transactions/locks and unique indexes enforce selected invariants. No automatic cascades or universal orphan-prevention proof. Some domain states are not fully reachable through APIs. |
| D-013 | 2026-12-15 | Private object storage + magic-byte sniffing + sanitized keys | Downloads must be authenticated/authorized; don't trust extension/MIME | Uploads 10 MB, 5 files, memory buffer; private `storagePutPrivate` and signed GET. `scanStatus=pending`; no malware scan. Platform storage configuration/durability not verified. |
| D-014 | 2026-12-15 | Regulated categories flagged and blocked until review | No invented regulatory/licensing compliance | Catalog includes regulated flags; request save/publish reject these categories. Flag is not authorization. Admin category creation/update is not a verified legal-review workflow. |
| D-015 | 2026-12-15 | AI OFF; no automatic actions | Avoid unauthorized price/identity/contract decisions | Services gate assistant/quote-draft/price-guidance flags and use built-in adapter + PII scrub. No autonomous award/acceptance or modification. Enabling still needs configured platform adapter and acceptance/privacy evaluation. |
| D-016 | 2026-12-15 | All growth/billing/integration flags OFF | Free at launch and no hidden charges/unsupported external claims | Admin toggles only for defined keys; escrow additionally rejected. Most flag keys have no working implementation. A flag is not a provider. |
| D-017 | 2026-12-15 | Arabic-first dictionary + `L(ar,en)`/`bi()`; Latin digits | Equal bilingual UX and RTL logical layout | User locale/theme settings; `<Money>`/`<Num>`/dates use Latin-digit conventions. Full AR/EN/RTL/browser completeness and PDF edge cases require verification. |
| D-018 | 2026-12-15 | Reusable `DataTable` and shared UI kit | Search/sort/filter/pagination/CSV, consistent states and responsive tables | Implemented foundation; every page's use, accessibility and mobile rendering are not verified. No claim of WCAG certification. |
| D-019 | 2026-12-15 | CMS/legal drafts carry `needsLegalReview` | Do not present unapproved terms/policies as verified compliance | Seed marks legal/policy pages for review. About/help/contact/accessibility pages not flagged legal. Professional legal review remains external. |
| D-020 | 2026-12-15 | Dockerfile explicitly copies runtime fonts | `dist/index.js` does not bundle static assets; loader requires files | Working dir `/app`, fonts `/app/assets/fonts` (loader's second candidate). Docker build only does not prove PDF HTTP/storage operation. |
| D-021 | 2026-12-15 | Base/test/demo seeds separated; production demo guard | Prevent test users and privileged demo staff in production | Base seed natural-key upserts/fill-missing, not full non-destructive. Demo seed guard checks env and `.test` accounts. Managed DB is shared, so env labels do not isolate writes; use ephemeral test harness. |
| D-022 | 2026-12-15 | Human buyer award, typed-name signatures | No auto-award on expiry; no qualified e-signature/provider required | Request/quote/award transaction locks check quantities and uniqueness. Both typed names accepted before active work. Signing identity/legal validity is not independently authenticated. |


## Deferred by the product owner

| Date | Topic | Decision |
|---|---|---|
| 2026-12-23 | Estimated cost of a request (for buyers only, never shown to providers) | Not built now. To be designed after launch, once the platform has enough real awards to estimate from. Options left open: estimates from the platform's own awards with a minimum sample, with or without a guide range entered by staff. |

## Known mismatches / gaps to preserve honestly

- `architecture.md` and old working notes described unfinished items. Their broad statements about state-machine coverage and tests must be read against current services/tests; docs here do not silently “fix” source.
- `request.saveDraft` allows editing closed/no_award/expired requests; quote accept may reject a request state outside domain transitions. API behavior takes precedence over pure `REQUEST_SM`.
- Domain request transitions permit awarded→partially_awarded, but award accepts do not call that transition on a previously fully awarded request. Partial award flows require supported request quantities/status paths.
- Request/quote/project pure state transitions are not exhaustive status writes: contract signing directly sets status; finance/project/request progression has service-specific guards. See state-machine caveats.
- Refunds are intentionally two-step: provider request remains pending; buyer confirmation changes payment/invoice state. Actual money movement remains outside labbio.
- Worker quote-expiry sweep excludes published requests (even after deadline). Deadline display is not a server-close enforcement for those requests.
- Message attachments use a conversation-scoped draft upload (`conversationId`) and are linked only when `messaging.send` succeeds; the old messageId ambiguity was removed.
- Billing/subscription tables, outbox email, model adapter and provider role/stats endpoints do not establish fully implemented external services. No online checkout, ERP, PSP, alternate auth, email/SMS/push/malware integration.
- `architecture.md` names generic `quote_lines`/`audit_log`; the actual schema uses `quotation_items`/`audit_logs`.
- Quote/tax calculation and invoices do not share every rounding/model rule. Contracts/LPOs/PDFs are drafts subject to legal review.

## Open questions / to confirm with product owner

1. What legal entity, domain/trademark clearance, contracting law, DPA/privacy-retention policy and tax-invoice/provider obligations apply before public launch?
2. Which categories are regulated/prohibited, and who approves and records category/market enablement after legal review?
3. Will future monetization be subscriptions, success fees or none? Billing currently OFF and checkout absent.
4. Which PSP, refund/escrow model, settlement reconciliation and signed-webhook requirements would be approved? Custody/escrow is explicitly unavailable now.
5. Which email/SMS/WhatsApp/push providers, UAE sender approvals, consent/opt-out and delivery-retry policy are required?
6. Are qualified e-signature, alternate identity/2FA, malware scanning and ERP integration in launch scope or deferred?
7. What are backup retention/RPO/RTO, TLS requirements, multi-replica worker ownership and incident/audit retention requirements?
8. Should partial awards continue to coexist with in-progress work, and how are the remaining quantities reoffered/re-awarded after a deal starts?
9. Should quote expiry close all request competitions automatically, including published requests? Current sweep excludes published requests.
10. Which external refund, malware-scanning and message-retention providers/policies should be selected for production?
