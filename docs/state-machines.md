# State machines

Primary source: `server/domain/statemachine.ts` (16 machines, `canTransition`, `assertTransition`) and `server/services/transitions.ts` (`moveStatus`, `moveAll`, `followRequest`). The generated section below is the exact current rule set; the hand-written sections after it explain behaviour. Actor types are `buyer`, `provider`, `admin`, `system`. **`system` bypasses the domain actor-list guard**; API handlers still need their own eligibility, timing, quantities, ownership and transaction guards. The document below separates the pure machine from actual service behavior; a diagram is not a promise that every arrow has an API.

<!-- generated:state-machines:start -->

## Machines in code (generated)

Generated from `server/domain/statemachine.ts` by `scripts/gen-state-machines-doc.ts`; a unit test fails when this section is behind the code.
Every status write listed here goes through `moveStatus` / `moveAll` (`server/services/transitions.ts`): it checks the move, updates only `WHERE status = from` (a lost race is a CONFLICT) and writes an `<entity>.status` audit entry. `system` may take any listed move; the API checks who the caller is before it acts as system.

### REQUEST_SM

Column and services: service_requests.status — requests, quotes (award), deals, admin (`followRequest` for system moves).

| From | To | By |
|---|---|---|
| `draft` | `pending_approval`, `published`, `cancelled` | buyer |
| `pending_approval` | `published`, `draft`, `cancelled` | buyer, system |
| `published` | `closed`, `awarded`, `partially_awarded`, `no_award`, `cancelled`, `expired`, `disputed` | buyer, system, admin |
| `closed` | `awarded`, `partially_awarded`, `no_award`, `cancelled`, `expired`, `published` | buyer, system |
| `awarded` | `in_progress`, `completed`, `cancelled`, `disputed`, `partially_awarded`, `closed` | buyer, system |
| `partially_awarded` | `awarded`, `partially_awarded`, `in_progress`, `completed`, `cancelled`, `disputed`, `closed` | buyer, system |
| `no_award` | `published`, `closed`, `cancelled` | buyer |
| `in_progress` | `completed`, `disputed`, `cancelled`, `partially_awarded` | buyer, system |
| `completed` | `disputed` | buyer, provider, system |
| `cancelled` | — (final) | — |
| `expired` | `published`, `no_award`, `cancelled` | buyer, system |
| `disputed` | `in_progress`, `completed`, `cancelled`, `partially_awarded`, `awarded` | admin, system |

### QUOTE_SM

Column and services: quotations.status — quotes, auction, requests (award, cancel).

| From | To | By |
|---|---|---|
| `draft` | `submitted`, `withdrawn`, `rejected` | provider |
| `submitted` | `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `revised` | `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `shortlisted` | `withdrawn`, `accepted`, `rejected`, `expired`, `revised` | provider, buyer, system |
| `withdrawn` | `draft` | provider |
| `accepted` | `rejected` | buyer, admin, system |
| `rejected` | `submitted`, `revised`, `shortlisted`, `expired` | buyer |
| `expired` | `submitted`, `revised`, `shortlisted` | provider |

### CONTRACT_SM

Column and services: contracts.status — deals (signing, award cancel).

| From | To | By |
|---|---|---|
| `draft` | `issued`, `cancelled` | system |
| `issued` | `signed_buyer`, `signed_provider`, `cancelled` | buyer, provider, admin, system |
| `signed_buyer` | `active`, `cancelled` | buyer, provider, admin, system |
| `signed_provider` | `active`, `cancelled` | buyer, provider, admin, system |
| `active` | `completed`, `disputed` | buyer, provider, admin |
| `completed` | `disputed` | buyer, provider |
| `disputed` | `active`, `completed`, `cancelled` | admin |
| `cancelled` | — (final) | — |

### PROJECT_SM

Column and services: projects.status — deals (`setProjectStatus`), disputes.

| From | To | By |
|---|---|---|
| `awaiting_confirmation` | `scheduled`, `cancelled` | provider, buyer, admin, system |
| `scheduled` | `in_progress`, `cancelled` | provider, buyer |
| `in_progress` | `awaiting_acceptance`, `disputed`, `cancelled` | provider, buyer |
| `awaiting_acceptance` | `completed`, `in_progress`, `disputed` | buyer |
| `completed` | `disputed` | buyer, provider |
| `cancelled` | — (final) | — |
| `disputed` | `in_progress`, `completed`, `cancelled` | admin, system |

### MILESTONE_SM

Column and services: milestones.status — deals.

| From | To | By |
|---|---|---|
| `pending` | `in_progress`, `completed` | provider |
| `in_progress` | `completed` | provider |
| `completed` | `accepted`, `in_progress` | buyer |
| `accepted` | `rejected` | buyer, admin |
| `rejected` | — (final) | — |

### CHANGE_ORDER_SM

Column and services: change_orders.status — deals.

| From | To | By |
|---|---|---|
| `pending` | `buyer_approved`, `provider_approved`, `approved`, `rejected`, `cancelled` | buyer, provider |
| `buyer_approved` | `approved`, `rejected`, `cancelled` | buyer, provider |
| `provider_approved` | `approved`, `rejected`, `cancelled` | buyer, provider |
| `approved` | — (final) | — |
| `rejected` | — (final) | — |
| `cancelled` | — (final) | — |

### DELIVERY_RECEIPT_SM

Column and services: delivery_receipts.status — deals.

| From | To | By |
|---|---|---|
| `draft` | `submitted` | provider |
| `submitted` | `accepted`, `rejected` | buyer |
| `accepted` | `rejected` | buyer, admin |
| `rejected` | — (final) | — |

### PAYMENT_STAGE_SM

Column and services: payment_stages.status — paymentStages.

| From | To | By |
|---|---|---|
| `active` | `cancelled` | system |
| `cancelled` | — (final) | — |

### INVOICE_SM

Column and services: invoices.status — billing.

| From | To | By |
|---|---|---|
| `draft` | `issued`, `cancelled` | provider |
| `issued` | `partially_paid`, `paid`, `overdue`, `refunded`, `cancelled` | buyer, provider, system |
| `pending` | `issued`, `partially_paid`, `paid`, `overdue`, `refunded`, `cancelled` | buyer, provider, system |
| `partially_paid` | `issued`, `paid`, `overdue`, `refunded` | buyer, provider, system |
| `overdue` | `issued`, `partially_paid`, `paid`, `refunded` | buyer, provider |
| `paid` | `issued`, `partially_paid`, `overdue`, `refunded` | buyer, provider |
| `refunded` | `issued`, `partially_paid`, `paid` | buyer, provider |
| `failed` | — (final) | — |
| `cancelled` | — (final) | — |

### PAYMENT_SM

Column and services: payments.status — billing.

| From | To | By |
|---|---|---|
| `reported` | `confirmed`, `failed` | buyer, provider |
| `pending_confirmation` | `confirmed`, `failed` | buyer, provider |
| `confirmed` | `refunded` | buyer |
| `failed` | — (final) | — |
| `refunded` | — (final) | — |

### REFUND_SM

Column and services: refunds.status — billing.

| From | To | By |
|---|---|---|
| `pending` | `processed`, `rejected` | buyer |
| `processed` | — (final) | — |
| `rejected` | — (final) | — |

### DISPUTE_SM

Column and services: disputes.status — disputes.

| From | To | By |
|---|---|---|
| `open` | `under_review`, `awaiting_response`, `escalated`, `resolved_buyer`, `resolved_provider`, `resolved_split`, `cancelled` | buyer, provider, admin |
| `under_review` | `awaiting_response`, `escalated`, `resolved_buyer`, `resolved_provider`, `resolved_split`, `cancelled` | buyer, provider, admin |
| `awaiting_response` | `under_review`, `escalated`, `resolved_buyer`, `resolved_provider`, `resolved_split`, `cancelled` | buyer, provider, admin |
| `escalated` | `under_review`, `resolved_buyer`, `resolved_provider`, `resolved_split`, `cancelled` | buyer, provider, admin |
| `resolved_buyer` | — (final) | — |
| `resolved_provider` | — (final) | — |
| `resolved_split` | — (final) | — |
| `cancelled` | — (final) | — |

### WARRANTY_CLAIM_SM

Column and services: warranty_claims.status — warranty.

| From | To | By |
|---|---|---|
| `open` | `accepted`, `declined`, `fixed` | provider |
| `accepted` | `fixed` | provider |
| `fixed` | `closed`, `accepted` | buyer |
| `declined` | — (final) | — |
| `closed` | — (final) | — |

### SUPPLIER_RETURN_SM

Column and services: supplier_returns.status — supplier.

| From | To | By |
|---|---|---|
| `requested` | `approved`, `rejected` | provider |
| `approved` | `received` | provider |
| `received` | `closed` | provider |
| `rejected` | — (final) | — |
| `closed` | — (final) | — |

### MAINTENANCE_PLAN_SM

Column and services: maintenance_plans.status — maintenance.

| From | To | By |
|---|---|---|
| `proposed` | `active`, `declined` | buyer |
| `active` | `ended`, `cancelled` | system |
| `declined` | — (final) | — |
| `ended` | — (final) | — |
| `cancelled` | — (final) | — |

### MAINTENANCE_VISIT_SM

Column and services: maintenance_visits.status — maintenance.

| From | To | By |
|---|---|---|
| `scheduled` | `done`, `missed`, `cancelled` | provider |
| `missed` | `done` | provider |
| `done` | `confirmed`, `scheduled` | buyer |
| `confirmed` | — (final) | — |
| `cancelled` | — (final) | — |

### AUCTION_QUOTE_SM

Column and services: quotations.status of an auction offer — auction (a new bid after an approved withdrawal).

| From | To | By |
|---|---|---|
| `draft` | `submitted`, `withdrawn`, `rejected` | provider |
| `submitted` | `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `revised` | `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `shortlisted` | `withdrawn`, `accepted`, `rejected`, `expired`, `revised` | provider, buyer, system |
| `withdrawn` | `revised` | provider |
| `accepted` | `rejected` | buyer, admin, system |
| `rejected` | `submitted`, `revised`, `shortlisted`, `expired` | buyer |
| `expired` | `submitted`, `revised`, `shortlisted` | provider |

### BID_SM

Column and services: bids.status — auction (new bid, approved withdrawal).

| From | To | By |
|---|---|---|
| `active` | `invalid`, `withdrawn` | provider, admin |
| `withdrawn` | — (final) | — |
| `invalid` | — (final) | — |

### AUCTION_WITHDRAWAL_SM

Column and services: auction_withdrawals.status — auction (staff decision).

| From | To | By |
|---|---|---|
| `requested` | `approved`, `rejected` | admin |
| `approved` | — (final) | — |
| `rejected` | — (final) | — |

### APPROVAL_REQUEST_SM

Column and services: approval_requests.status — requests (internal approvals).

| From | To | By |
|---|---|---|
| `pending` | `approved`, `rejected`, `cancelled` | buyer |
| `approved` | — (final) | — |
| `rejected` | — (final) | — |
| `cancelled` | — (final) | — |

<!-- generated:state-machines:end -->

## Request lifecycle

States: `draft`, `pending_approval`, `published`, `closed`, `awarded`, `partially_awarded`, `no_award`, `in_progress`, `completed`, `cancelled`, `expired`, `disputed`.

| From | Allowed to | Domain actors |
|---|---|---|
| `draft` | `pending_approval`, `published`, `cancelled` | buyer |
| `pending_approval` | `published`, `draft`, `cancelled` | buyer, system |
| `published` | `closed`, `awarded`, `partially_awarded`, `no_award`, `cancelled`, `expired`, `disputed` | buyer, system, admin |
| `closed` | `awarded`, `partially_awarded`, `no_award`, `cancelled`, `expired`, `published` | buyer, system |
| `awarded` | `in_progress`, `completed`, `cancelled`, `disputed`, `partially_awarded` | buyer, system |
| `partially_awarded` | `in_progress`, `completed`, `cancelled`, `disputed` | buyer, system |
| `no_award` | `published`, `closed`, `cancelled` | buyer |
| `in_progress` | `completed`, `disputed`, `cancelled` | buyer, system |
| `completed` | `disputed` | buyer, provider |
| `cancelled` | none | none |
| `expired` | `published`, `no_award`, `cancelled` | buyer, system |
| `disputed` | `in_progress`, `completed`, `cancelled` | admin, system |

**Actual API guards:** request creation/edit checks ownership/org capability (`request.create`); publishing requires `request.publish`, required dynamic fields/items, deadline/category validity, and no regulated-category contracting/publishing. Internal policy may produce pending_approval instead of published. Approval role/step/self-approval checks apply, not merely any buyer role. `request.cancel` checks allowed statuses/capability and records reason/audit. Worker deadlines can expire/close; sealed closure is not a guaranteed quote acceptance. No automatic auction award exists.

**Differences from pure machine:** saveDraft permits existing closed/no_award/expired edit paths, not represented as universal draft transitions. Award code checks specific request statuses and does not freely follow every `awarded → partially_awarded` arrow. Domain disputed/completed arrows may exist without a dedicated request lifecycle API for every one; project/contract/dispute services have separate state rules. Do not infer a general admin mutation API from these arrows.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> pending_approval: submit approval
  draft --> published: publish
  pending_approval --> published: policy approved
  pending_approval --> draft: rejected / returned
  published --> closed: close
  closed --> published: reopen (buyer)
  published --> awarded: award
  published --> partially_awarded: partial award
  awarded --> partially_awarded: pure-machine path (not all APIs)
  awarded --> in_progress: work starts
  partially_awarded --> in_progress: remaining work starts
  in_progress --> completed: all projects completed
  published --> no_award: no award
  published --> expired: deadline sweep
  published --> disputed: pure-machine path
  disputed --> in_progress: staff resolution
  disputed --> completed: staff resolution
  disputed --> cancelled: staff resolution
  completed --> disputed: dispute
  draft --> cancelled: cancel
  pending_approval --> cancelled: cancel
  published --> cancelled: cancel
  closed --> cancelled: cancel
  no_award --> cancelled: cancel
  expired --> cancelled: cancel
  cancelled --> [*]
```

Quotations require `OPEN_REQUEST_STATUSES = ["published"]` on submit, not every arrow above.

## Quote / RFQ / sealed lifecycle

States: `draft`, `submitted`, `revised`, `shortlisted`, `withdrawn`, `accepted`, `rejected`, `expired`.

| From | Allowed to | Domain actors |
|---|---|---|
| `draft` | `submitted`, `withdrawn` | provider |
| `submitted` | `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `revised` | `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired` | provider, buyer, system |
| `shortlisted` | `withdrawn`, `accepted`, `rejected`, `expired`, `revised` | provider, buyer, system |
| `withdrawn` | none | none |
| `accepted` | none | none |
| `rejected` | none | none |
| `expired` | none | none |

The coarse domain actors do not distinguish buyer/provider actions per transition. Services apply ownership and specific checks: provider creates/submits/revises/withdraws own eligible offer; buyer shortlists/requests revision/closes and awards. Accuracy confirmation is required at submit. Withdrawal/revision are audited; accepted/rejected/withdrawn/expired are terminal in the pure machine. Revised offers are distinct version snapshots.

**Sealed/RFQ are competition visibility modes, not new quote states.** Sealed buyer prices/items are masked until official close; provider sees own offer. Auction providers also have quotation records updated with bids, but confirmed bids cannot be silently withdrawn/raised through the quote editor; auction withdrawal is a separate staff-reviewed request. “Shortlisted” does not mean awarded and does not reveal identity.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> submitted: confirm and submit
  draft --> withdrawn: withdraw draft
  submitted --> revised: buyer revision request/provider revision
  revised --> shortlisted: shortlist
  submitted --> shortlisted: shortlist
  shortlisted --> revised: revision request
  submitted --> accepted: award
  revised --> accepted: award
  shortlisted --> accepted: award
  submitted --> rejected: reject / full award elsewhere
  revised --> rejected: reject
  shortlisted --> rejected: reject
  submitted --> expired: deadline sweep
  revised --> expired: deadline sweep
  shortlisted --> expired: deadline sweep
  submitted --> withdrawn: withdraw
  revised --> withdrawn: withdraw
  shortlisted --> withdrawn: withdraw
  accepted --> [*]
  rejected --> [*]
  withdrawn --> [*]
  expired --> [*]
```

**Expiry caveat:** deadline sweeper selects published requests; published requests are excluded from quote expiry processing. A quote deadline therefore does not universally produce `expired` for an open RFQ/sealed request. Submit also checks request publication/deadline.

## Reverse auction lifecycle

Persistent status values: `scheduled`, `running`, `closed`, `cancelled`. `effectiveStatus(a, serverNow)` derives status from server time: closed/cancelled stay terminal; `now >= endAt` → closed; before start → scheduled; otherwise running. A stored running/scheduled flag may not reflect effective deadline until a service/write/sweep updates it.

| Bid check | Guard |
|---|---|
| Scheduled/cancelled/closed | Reject with NOT_STARTED/CANCELLED/CLOSED; service maps to BAD_REQUEST where applicable |
| Amount validity | Finite, positive; first bid within announced min/max (inclusive bounds) |
| Confirmed repeat bid | Must be strictly lower than provider's own previous active bid; raising/same amount rejected |
| Minimum improvement | Absolute decrement or percentage of own previous amount; floating tolerance `0.000001` for decimal comparison; no decrement rule for first bid |
| Anti-snipe | Valid bid within last `antiSnipeWindowSec` extends endAt by `antiSnipeExtendSec`, only while `extensionsUsed < maxExtensions`; no extension beyond cap |
| Server time | Allowed window `[startAt, endAt)`; no client-clock authority |
| Idempotency | Same authenticated provider + `idempotencyKey` returns original bid, never new duplicate |
| Concurrency | Request row `SELECT ... FOR UPDATE`, then auction state/previous bid evaluated in same transaction; unique idempotency key, one active bid per provider |
| Expiry | Sweeper closes deadlines; **no automatic award** |
| Withdrawal | Separate auction withdrawal request for staff review; no silent removal/raise path |
| Ranking | Lowest active confirmed total first, earlier sequence breaks tie; bid totals start tax-exclusive |

Auction eligibility and request/regulated/verified/category/deadline checks happen in the service in addition to pure rules. Auction awards use the buyer award path; an auction does not auto-select the cheapest or permit multiple active awards for one provider.

```mermaid
stateDiagram-v2
  [*] --> scheduled: create auction
  scheduled --> running: server start time
  scheduled --> closed: end / sweep
  running --> closed: server end or expiry sweep
  running --> running: valid lower bid; capped anti-snipe extension
  scheduled --> cancelled: cancel
  running --> cancelled: cancel
  closed --> closed: buyer may award (separate award transaction)
  closed --> [*]
  cancelled --> [*]
  note right of closed
    Expiry is not an award.
    Awarding a bid is a buyer action.
  end note
```

## Award and partial award

An award is not a standalone state-machine enum in `statemachine.ts`. Service-created award rows have `pending_contract`, `active`, `completed`, `cancelled`, `disputed` (schema default `pending_contract`); schema/service transitions enforce selected state changes. Award creation records the chosen quotation, award lines and amount, contract/project(s), reveal records and audit in one request-row-locked transaction.

- Buyer must confirm; sealed competition must be officially closed; regulated categories cannot contract.
- Full award rejects other submitted offers. One active award per quotation/provider applies as implemented by award checks/unique indexes.
- Partial award requires `allowPartialAward=true` and item-specific quantities, consumes quantities within remaining caps, and can coexist with other awards for remaining quantities. Quantity/allocation validation is server-side.
- Partial awards share a quotation and can share payment/document prefixes. Do not assume `LAB-AWD`/`LAB-PAY` business-number uniqueness in every scenario.
- A previously fully awarded request is not freely re-awarded through the pure domain awarded→partially_awarded arrow.
- Award cancellation does not automatically undo all later financial/project records. Inspect the service; there is no automatic cascade.

## Contract / PO signing

Schema status values: `draft`, `issued`, `signed_buyer`, `signed_provider`, `active`, `completed`, `cancelled`, `disputed`. Award creation issues `service_contract`, `purchase_order` or `rental_agreement` as applicable. The schema still permits legacy `lpo`; do not assume new award code creates a separate government LPO integration. The UI/PO label is not submission to an external procurement authority.

**Actual service signing path (not `CONTRACT_STATUSES` transition machine):**

```mermaid
stateDiagram-v2
  [*] --> issued: award transaction
  issued --> signed_buyer: buyer signs typed name
  issued --> signed_provider: provider signs typed name
  signed_buyer --> active: provider countersigns
  signed_provider --> active: buyer countersigns
  active --> completed: delivery/project completion
  active --> disputed: dispute path
  issued --> cancelled: cancellation path
  signed_buyer --> cancelled: cancellation path
  signed_provider --> cancelled: cancellation path
  active --> cancelled: cancellation path
  completed --> disputed: dispute path
  disputed --> active: restoration path where supported
  disputed --> completed: staff resolution path
  disputed --> cancelled: staff resolution path
  completed --> [*]
  cancelled --> [*]
```

`contract.sign` verifies actual awarded party/authorized org signing, checks status/signature fields and required party access, writes typed names/timestamps, and activates on both signatures. This is typed acceptance, **not qualified electronic signature, certified identity verification or qualified timestamping**. Draft → issued is created by award; later signing guards take precedence over generic arrows. Some dispute/cancel paths in schema are not fully tested/reachable through a dedicated contract API; verify actual handler before assuming availability. Contract edits/material changes require supported award/project paths, not direct client status writes.

## Project / milestones / change orders / delivery

Project states: `awaiting_confirmation`, `scheduled`, `in_progress`, `awaiting_acceptance`, `completed`, `cancelled`, `disputed`.

| From | Domain allowed to | Actors |
|---|---|---|
| awaiting_confirmation | scheduled, cancelled | provider, buyer |
| scheduled | in_progress, cancelled | provider, buyer |
| in_progress | awaiting_acceptance, disputed, cancelled | provider, buyer |
| awaiting_acceptance | completed, in_progress, disputed | buyer |
| completed | disputed | buyer, provider |
| cancelled | none | none |
| disputed | in_progress, completed, cancelled | admin, system |

**Actual service transitions are narrower:** `project.start` requires active signed contract and accepted-award state, setting in-progress; it does not simply honor every pure arrow. Milestone complete is provider action; milestone accept/reject is buyer action with current milestone status/pending state checks. Delivery submission checks provider/authorized party and project progress. Buyer delivery accept completes the project, updates delivery/contract/project/request/provider counters; rejection returns project to in-progress and does not accept delivery. Domain completed/disputed paths do not mean arbitrary API calls can reverse completion. There is no automatic disbursement or invoice/payment mutation from delivery acceptance.

`change_orders` has its own `proposed`, `buyer_approved`, `provider_approved`, `approved`, `rejected`, `cancelled` state (schema defaults proposed). Proposal records both approvals initially false. **Either party must approve; the proposer cannot approve their own change.** Approved changes record value change and affect active invoice cap; no automatic money transfer.

```mermaid
stateDiagram-v2
  [*] --> awaiting_confirmation: award creates project
  awaiting_confirmation --> scheduled: schedule path
  awaiting_confirmation --> cancelled: cancellation
  scheduled --> in_progress: active-contract start
  scheduled --> cancelled: cancellation
  in_progress --> awaiting_acceptance: delivery submitted
  awaiting_acceptance --> completed: buyer accepts delivery
  awaiting_acceptance --> in_progress: buyer rejects delivery
  in_progress --> disputed: dispute path
  awaiting_acceptance --> disputed: dispute path
  completed --> disputed: dispute
  disputed --> in_progress: staff restoration
  disputed --> completed: staff resolution
  disputed --> cancelled: staff resolution
  cancelled --> [*]
  completed --> [*]
```

`site_visits` is defined in schema (requested/scheduled/confirmed/completed/cancelled/rescheduled); no complete site-visit state-machine/service flow is verified. Do not claim booking API functionality from the table alone.

## Invoice, payment and refund states

Invoice types: `invoice`, `payment_claim`, `receipt`, `credit_note`. Schema invoice status: `draft`, `issued`, `partially_paid`, `paid`, `overdue`, `cancelled`, `disputed`, `refunded`. Provider-created `createInvoice` is the actual invoice-issuance flow; no labbio tax-invoice issuance is implemented. Status fields reflect application record/reconciliation, not verified PSP settlement.

| Record | States | Actual behavior / caveat |
|---|---|---|
| Invoice | draft, issued, partially_paid, paid, overdue, cancelled, disputed, refunded | Provider creates/caps active invoice amount; confirmed payments update balances. No complete overdue sweep or credit-note/refund execution flow verified. |
| Payment | reported, confirmed, rejected, refunded | reportPayment creates reported record with idempotency key; counterparty confirmPayment can confirm/reject. Report already settling externally is not verified by the server. |
| Refund request | pending, processing, completed, failed, rejected, cancelled | `refund.request` creates pending request, but **immediately marks payment and invoice refunded**. No full processing/confirmation/execution workflow is verified. |

Invoice creation requires supported contract/active-project/delivery states and billing-party access; caps at remaining uninvoiced active contract value plus approved changes, using a tax snapshot/current applicable tax. It does not charge a card, invoice a commission, create a PSP charge or change funds. Confirmed payments, not reported pending records, affect invoice balances. Reporting party cannot confirm its own payment; full payment is rejected for overpay, while duplicate report idempotency returns original.

```mermaid
stateDiagram-v2
  state "Invoice (separate lifecycle)" as I {
    [*] --> draft
    draft --> issued: provider issues
    issued --> partially_paid: partial confirmed payment
    issued --> paid: confirmed full payment
    issued --> overdue: overdue transition (not verified API)
    partially_paid --> paid: remaining confirmed payment
    issued --> cancelled: cancellation path
    partially_paid --> cancelled: cancellation path
    issued --> disputed: dispute path
    partially_paid --> disputed: dispute path
    issued --> refunded: refund request (immediate status)
    partially_paid --> refunded: refund request (immediate status)
    paid --> refunded: refund request (immediate status)
    paid --> [*]
    cancelled --> [*]
    disputed --> [*]
    refunded --> [*]
  }
  state "Payment (separate lifecycle)" as P {
    [*] --> reported
    reported --> confirmed: counterparty confirms
    reported --> rejected: counterparty rejects
    confirmed --> refunded: refund request (recorded, pending execution)
    rejected --> [*]
    refunded --> [*]
  }
```

Arrows are separate row lifecycles, not a single shared state transition. `refunded` payment/invoice does not prove money was returned. Invoice and payment state-machine enums exist in schema but no separate exhaustive invoice/payment transition table exists in `domain/statemachine.ts`; actual service guards are narrower.

## Review, dispute, support and moderation states

| Entity | Schema states | Actual verified service flow |
|---|---|---|
| Review | pending_moderation, published, hidden, removed | create requires authorized completed project and unique author/project; optional buyer-review window; reply/report permitted with access checks. Moderation staff action determines visibility; no universal automatic moderation. |
| Dispute | open, under_review, awaiting_response, resolved, closed | open/respond authorized deal parties; evidence private; staff disputes.manage resolution required. Complete automatic escalation/transition coverage is not verified. |
| Dispute evidence | private; no status enum | Authorized dispute parties/staff upload/access; sensitive access audited. |
| Support ticket | open, in_progress, waiting_user, resolved, closed | User creates/owns ticket; staff support.manage handles/updates; conversation messages share participant boundaries. |
| Moderation report | pending, reviewing, resolved, dismissed | Authenticated report/moderation intake; staff moderation.manage can hide/suspend/warn/ban/dismiss depending on action. |
| Conversation | open, blocked, closed | Membership and block flags; contact filter pre-reveal. Staff participant checks differ from commercial-request access. |
| Conversation member | buyer, provider, support; blocked flag | Membership required; a blocked member cannot send; support/dispute/staff thread access is not blanket access. |
| Notification | no state enum | Read/unread via readAt, dedupe key, priority, user preferences. No external delivery. |
| Outbox event | pending, processing, done, failed | Worker picks/retries; email jobs fail if no transport; unknown types fail. No multi-replica coordinator. |
| Verification document | pending, approved, rejected | Upload private; staff verification.review approves/rejects, provider verification state changes. No automated malware/legal authenticity check. |

## Integrity, locks and transition limits

- Request lock serializes award/bid/publish/close critical paths. Auction provider/idempotency uniqueness, active award checks and quote uniqueness enforce important invariants.
- `document_counters` uses `SELECT ... FOR UPDATE` to allocate document numbers.
- **No FKs, cascades, triggers or database CHECK constraints** implement these lifecycles. A query missing state guards can violate pure domain invariants; domain/service mismatch is not repaired by DDL.
- Since R5 (Dec 2026) the transaction entities in the generated section above change status only through `moveStatus` / `moveAll` (check, `WHERE status = from`, audit entry). Moves a request makes on its own (award cancel, project start, completion, disputes, admin cancel, final-offer close, package publish, approval rejection) use `followRequest`; a move the machine does not list is kept and logged as `service_request.status_unlisted` (0 in the full integration run).
- Direct status writes that remain on purpose, with their own guards: auction bids and the bid's quotation (`revised` on a new bid, `withdrawn` on an approved withdrawal, both under the auction lock), auction withdrawal requests, internal approval requests, and the request version edit (`closed` back to `published`). They are listed for the final round in `docs/review/hub-final-review-ar.md`.
- `scripts/integrity-check.mjs` (`pnpm integrity:check`) proves the links, parties and paid amounts on a database without writing to it (A2).
- Generic `system` actor bypass must not be used to weaken actor/timing/tenant checks. API authorization remains separate from the pure state machine.
- Some domain arrows/tables are aspirational or legacy and not all reachable through APIs. Current acceptance coverage is listed in `docs/feature-matrix.md`; tests present are not automatically passing tests.
