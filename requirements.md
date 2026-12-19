# labbio — Requirements (product record)

Source: user's "LABBIO — MASTER BUILD PROMPT v1.0" (`/home/ubuntu/upload/pasted_content.txt`). This file is the coherent product record used by every build step. Standing rules (spec §24) win over everything else:

- Don't ask the user to choose colors/libraries/non-essential details; take the spec's assumptions and log decisions (`docs/decisions.md`).
- No external financial actions, no publishing data, no sensitive production integrations without permission.
- The landing page or a demo dashboard is **not** completion. Build the real working product.
- Never claim a feature works unless it was actually tested. Report real test results and what could not run.
- No fake numbers, no mock APIs without a label, no non-functional buttons.
- Brand always lowercase **labbio** (configurable; Arabic «لابيو» optional). Tagline: «اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك» / "Tell us what you need. Let professionals compete for your business." No claims about domain or trademark; no unverified marketing claims.
- Billing/growth flags OFF. Free at launch: no mandatory commission, no hidden fees.
- labbio holds no funds, does not escrow, issues no platform tax invoice. Legal texts are drafts needing professional review. Regulated categories are not contracting-enabled until reviewed.

## Users & workspaces
| Workspace | Who | Home |
|---|---|---|
| Buyer (`/app`) | Individual or company employee posting requests | `/app` |
| Provider (`/provider`) | Verified individual/company/supplier quoting, bidding, delivering | `/provider` |
| Company (`/company`) | Organization owner/manager/approver/finance: members, branches, approval policies, org requests/invoices | `/company` |
| Admin (`/admin`) | Staff with capabilities (platform admin or granted roles): verification, moderation, catalog, CMS, flags, settings, audit | `/admin` |

One login can hold several workspaces; the switcher lists only those the actor actually has.

## Core flow
discover → post (wizard, category-specific dynamic fields, BOQ items, attachments) → match (server-side ranking; buyer sees counts only) → quotes / reverse auction / sealed bids → compare (side-by-side, value score from configured weights; cheapest is a fact, not a recommendation; buyer is not obliged to pick cheapest) → optional shortlist / revision / negotiation → accept (atomic award, partial awards where allowed) → identity reveal to the two parties → contract / LPO → project & milestones → delivery → acceptance → invoice (issued by provider) → reported/confirmed payment → review; disputes & support any time.

## Privacy (must hold server-side, in JSON, PDFs, filenames, notifications, search)
- Provider identity hidden pre-award: per-request alias "Provider A/B/…" for buyer.
- Buyer contact details, private address and hidden budget hidden from providers until award.
- Sealed bids hidden from buyer until official close (server time).
- Post-award identity revealed only between the two parties of the deal.
- Contact info in free text is filtered pre-award (phone/email/links) — warnings shown in UI.
- Uploads: MIME allow-list, size limit 10 MB, magic-byte sniffing, private storage, filename sanitisation; scanStatus "pending" is shown honestly (no malware scanner configured).
- Sensitive access audited.

## Money & tax
- Decimal strings end-to-end (decimal.js), per-line HALF_UP rounding to 2dp; VAT from `tax_rules` table (UAE 5% seeded), never hardcoded; currency from country config (AED first). Providers choose tax inclusive/exclusive per line.

## Reverse auction rules
Server time only; minimum decrement amount or %; a confirmed bid can't be raised; idempotency key; row-locked transactions; anti-sniping with extension cap; auction expiry ≠ automatic award.

## i18n & design
Arabic first, English equal; true RTL/LTR; light/dark persisted; mobile-first; WCAG 2.2 AA goal; lucide icons; real tables with search/sort/filter/pagination/CSV export; toasts, skeletons, empty and error states. Numbers/money always Latin digits LTR (`.num`).

## Acceptance scenarios (spec §23)
1. Abu Dhabi AC request, 3 providers quote anonymously, buyer compares and awards; identity revealed.
2. Scaffolding rental RFQ with BOQ, approvals, partial award, LPO, delivery receipt, invoice, payment confirmation.
3. Reverse auction: rules enforced, late bids rejected, anti-snipe cap, exactly one award.
4. Sealed bid privacy until close.
5. No identity leaks via API/PDF/filenames/notifications.
6. Unauthorized access / IDOR denied; admin actions audited.
7. Money/tax rounding correct.
8. Webhook idempotency (payment webhooks not configured → reported/confirmed manual flow tested); no platform fees at launch; paid plans not activated.
9. AR/EN RTL/LTR, PDFs, tables on mobile & desktop, dark mode, empty/loading/error states, keyboard/screen reader where possible.
10. Seed/restore, rerunnable seed, no test data in production.

## External requirements (not implementable in this environment without keys/approvals)
Email/SMS/WhatsApp/push providers, online payments (Stripe/PSP), UAE PASS/Apple/Google identity, malware scanner, legal review of terms, licensing checks for regulated categories, domain and trademark. UI labels these as disabled/not configured.
