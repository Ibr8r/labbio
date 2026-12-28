# Permissions and privacy

Server-side checks are authoritative. UI visibility alone is not authorization. Domain capabilities are defined in `server/domain/permissions.ts`; actor/tenant checks are in `server/services/*` and `server/http/app.ts`.

## Identity and role layers

`users.role` is the legacy platform enum **`user | admin`** (default `user`); `users.status` is `active | suspended | closed`. `user_roles.role` is the multi-workspace enum below, scoped to an optional `orgId`, with `active/suspended` status. `teamRole` exists as legacy text but is not the modern staff capability mechanism. A user may hold multiple active roles/workspaces.

**App roles:** `buyer_individual`, `company_employee`, `provider_individual`, `provider_company`, `supplier`, `support`, `supervisor`, `super_admin`.

`loadActor` loads active memberships, buyer/provider profiles and settings, and requires active account status. `actorProcedure` rejects suspended/closed users. Staff is true for platform `users.role=admin` or a staff app role. **Platform `admin` grants platform-wide staff capability bypass (`requireStaff`), but does not itself implement sealed-bid access or every commercial data view.** The demo `admin.staff@demo.labbio.test` is `super_admin` and platform admin in development only.

### Staff roles and capabilities

`requireStaff(actor, capability)` accepts platform admin, or active role with the capability below. Staff without the capability returns `FORBIDDEN`.

| Staff role | Capabilities from `STAFF_CAPABILITIES` |
|---|---|
| `support` | `support.manage` |
| `supervisor` | `verification.review`, `disputes.manage`, `reports.view`, `support.manage`, `moderation.manage`, `audit.view` |
| `super_admin` | All ten staff capabilities |
| Platform admin (`users.role=admin`) | Capability bypass via `requireStaff`; actor/platform flags also distinguish platform admin |

Full staff capability set: `verification.review`, `users.manage`, `catalog.manage`, `flags.manage`, `audit.view`, `disputes.manage`, `support.manage`, `reports.view`, `settings.manage`, `moderation.manage`. An org owner is **not** staff by default. Staff roles do not create an implicit right to inspect sealed prices or all buyers' commercial records.

### Organization roles and capability map

Organizations are `buyer_company | provider_company | supplier`. Members use `orgRole`, with `invited | active | removed` membership status. An optional `userId`/email permits invited members; active access requires membership, not just matching email. The pure domain capability map is:

| Org role | Capabilities (full names in following list) |
|---|---|
| `owner` | All organization capabilities |
| `manager` | All except `org.billing`, `org.members.remove` |
| `procurement` | `request.create`, `request.publish`, `request.cancel`, `quote.view`, `quote.decide`, `contract.sign`, `reports.view`, `export`, `invoice.view` |
| `project_manager` | `request.create`, `quote.view`, `project.update`, `project.accept`, `reports.view`, `export` |
| `finance` | `quote.view`, `invoice.create`, `invoice.view`, `payment.confirm`, `reports.view`, `export`, `org.billing` |
| `approver` | `request.approve`, `quote.view`, `reports.view` |
| `employee` | `request.create`, `quote.view` |
| `reader` | `quote.view`, `reports.view` |

Capability names: `org.manage`, `org.billing`, `org.members.invite`, `org.members.remove`, `org.branches.manage`, `org.approvalPolicies.manage`, `request.create`, `request.publish`, `request.cancel`, `request.approve`, `quote.view`, `quote.decide`, `contract.sign`, `invoice.create`, `invoice.view`, `payment.confirm`, `project.update`, `project.accept`, `reports.view`, `export`.

`requireOrgCap(actor, orgId, cap)` requires an **active membership in the exact orgId** and the role capability; otherwise `FORBIDDEN`. Many procedures additionally require `request.buyerOrgId`/project buyer membership. Some finance endpoints still check the actual request/provider party rather than an org's capability alone. A map entry is a capability definition, not proof every listed capability is wired into an endpoint. Buyer company internal approval uses the org's active `approval_policies` JSON steps; `preventSelfApproval` and role checks apply, with the service handling the policy's step structure. It is not a general workflow for every entity type.

### Provider types and verification

Provider business type values in the schema are `independent`, `company`, `supplier`. Buyer company/provider/supplier organizations and workspace roles can coexist. Provider profile verification statuses are `not_submitted`, `pending`, `needs_information`, `verified`, `rejected`, `suspended`, `expired`; active provider status is separate. Matching requires **active and verified** provider state plus category/service-area eligibility. Verification documents are private; staff review changes verification. No purchased verified badge, qualification certification or compliance guarantee is implemented.

## Feature authorization

| Feature | Who can act | Guard / restriction |
|---|---|---|
| Requests: create/edit | Buyer; company employee with `request.create` for org-owned request | Ownership or org capability. Publish also requires request.publish; required dynamic fields/items/deadline and regulated-category blocks. |
| Request publish/update/cancel | Owner / capable company member | Draft/pending/closed/no-award/expired edit paths vary. Closed/awarded request cancellation returns bad-request restrictions; do not infer every state supports every edit. |
| Internal request approval | Authorized policy approver | No creator self-approval when policy disallows; policy step/role checks. |
| Opportunity/request provider view | Eligible active verified provider; invited scope honored | Matching by category ancestors, emirate and execution mode; buyer contact/private address/hidden budget redacted. Nonparticipant/IDOR request get may return null or not-found. |
| Quote submit/revise/withdraw | Eligible provider | Request open, deadline, specialty/area, active/verified profile; no duplicate quote per provider/request; revision resets prior offer to revised draft/submitted via service. |
| Quote shortlist/close/revision request | Authorized buyer or capable company member | Buyer access checks; revise/close is buyer-side action, not provider identity access. Revision/withdraw audit applies. |
| Sealed content | Owner buyer/provider and authorized staff limited views | Buyer price/items/identity masked until official close; provider sees own offer. Ordinary list/detail/compare/PDF respect masking. Staff commercial view/PDF not an unconditional sealed bypass. |
| Auction bid | Eligible invited/matched provider | Server-clock window, active verified status, RFQ exclusion, request lock, minimum/maximum/decrement/anti-snipe, idempotency key. |
| Auction withdrawal | Eligible bidding provider requests | Staff-review withdrawal request, not deleting/raising a confirmed bid. |
| Award | Buyer / capable company member | Request row lock; confirm=true; partial quantities/cap; sealed close; regulated-category contract block; award/contract/project/reveal transaction. Active unique award per quote/provider where applicable. |
| Contract signing | Actual awarded buyer/provider or authorized org signer | Contract issued/signed state, both parties typed names, active account/party access; no qualified e-signature verification. |
| Project/milestones | Award parties or appropriate org members | Provider completes milestones/delivery; buyer accepts/rejects. Party/org authorization; state guards. |
| Change order | Award parties | Proposal and both approvals; proposer cannot approve own proposal; only approved change affects value. |
| Invoice | Provider issues; buyer/org finance views; finance.org capability for creating? | Actual billing access checks parties; contract/active-project/completed-delivery gates vary. `invoice.create` domain capability is a buyer-company finance capability, not permission to issue a provider's tax invoice; actual invoice creator is provider. |
| Payment report/confirm | Deal counterparties | Reporter cannot confirm own reported payment; confirmed state transitions guarded; idempotency for reports; refund path lacks full confirmation. |
| Review create | Buyer/provider with authorized completed-project participation | One author/project unique, project completed; self-review not allowed; optional buyer review subject to disclosed review window. |
| Review reply/report | Provider replies to review; authenticated participants report | Reply ownership checks; reports queue moderation; no fabricated ratings from unreviewed providers. |
| Dispute open/respond/evidence/resolve | Deal parties; staff with disputes.manage to resolve | Party access for open/respond/evidence; staff resolution required. Messaging participant rules apply to dispute threads. |
| Support tickets | Authenticated user creates/views own; staff support.manage | Own ticket list/detail, staff with capability can handle/update; private message access excludes unrelated users. |
| Messaging/clarification | Matched eligible provider before award; awarded parties after; support/dispute participants | Conversation membership; contact filter pre-reveal; blocked member cannot send; external message contacts removed and flagged. |
| Files upload/download | Authenticated context owner with request/award/provider/project membership | Private file authorization and context; no anonymous private download; IDOR 404. Some PDF paths use zeroed/masked output. |
| Catalog/CMS admin | Staff `catalog.manage` / `settings.manage` as relevant | Catalog public read does not allow CRUD; flags need flags.manage; user suspension users.manage; verification.review staff capability. |
| Organization management | Owner/manager or exact capability | Org create self-owned; update org.manage; members invite/remove; branches/approval policy exact org capability. |
| AI | Authenticated user when enabled | Flags OFF; model adapter + PII scrub. No award/sign/payment mutation. |
| Demo login | Development only | 404 in NODE_ENV=production or APP_ENV=production; no production staff bypass. |

## ABAC and tenant isolation

The `Actor` has `user`, active `roles`, active `memberships`, `provider`, `buyerProfile`, `settings`, `staff`, `platformAdmin`. It is not a role-only token claim: profiles/memberships are loaded from DB. No tenant ID is trusted from the client without membership/capability checks.

- Buyer/org request access requires `buyerUserId` ownership or active organization membership/capability on `buyerOrgId`. A mere invitation/removed membership is insufficient for active actions.
- Provider access requires actual profile ownership/verified eligibility and request matching/invitation where appropriate. Buyer/org/provider association is never inferred from email alone.
- Quotes/awards/contracts/projects/invoices/payments are resolved by IDs, then checked for request ownership, provider user, buyer org membership or actual awarded parties. A client cannot supply another provider's user ID and impersonate it.
- Conversations require a member record and relevant request/project/deal context. New pre-award provider contact requires match eligibility. A provider cannot join another provider's buyer thread.
- Support/disputes have their own participant/staff boundaries; support capability does not grant all commercial records.
- Sensitive IDOR/nonmember paths generally return `NOT_FOUND` (`null` for some getters) to avoid existence leaks. Other action failures can return `FORBIDDEN`, `BAD_REQUEST` or `CONFLICT`. This is not uniformly 404 for every API.
- Org ownership and role changes are audited. Organization membership orgId and capabilities are checked server-side; staff review/approval is separate from organization self-service.
- No database FK/row-level-security policy exists. The application uses explicit queries, transactions and row locks. `pnpm integrity:check` (`scripts/integrity-check.mjs`, read-only) checks the links and the parties of the transaction chain on a database (A2); it does not prove every cross-tenant edge case is impossible.

### Transaction actions: one answer for every screen (R2, R5)

`server/services/availableActions.ts` (`projectActions`) answers "what may this person do now in this project" with `{ key, targetId }` entries. Each entry repeats the procedure's own checks: the side and company capability through `partyAccess` / `PROJECT_SIDE_CAP` (`server/services/dealsCore.ts`) and the state the procedure requires. A button shown from this list is one the server accepts; the list grants nothing the procedures do not already allow, and the procedures still check everything again.

| Key | Procedure | Side / capability |
|---|---|---|
| `contract.sign` | deals.signContract | either party (contract.sign) |
| `project.start` | deals.setProjectStatus | provider (project.update), active contract, scheduled project |
| `milestone.complete` / `milestone.accept` | deals milestones | provider (project.update) / buyer (project.accept) |
| `delivery.submit` / `delivery.accept` | deals receipts | provider (project.update) / buyer (project.accept) |
| `change.propose` / `change.decide` | deals change orders | either party (project.update); the decision belongs to the side that did not propose (or has not approved yet) |
| `invoice.create` | billing.create | provider (invoice.create) |
| `payment.report` / `payment.confirm` | billing.reportPayment / confirmPayment | either party (payment.confirm); a payment is confirmed only by the side that did not report it |
| `refund.request` / `refund.confirm` | billing.requestRefund / confirmRefund | provider requests, buyer confirms (payment.confirm) |
| `dispute.open` | disputes.open | either party, project in `DISPUTABLE_PROJECT`, no dispute already open |
| `review.leave` | reviews.create | either party (quote.view) once the project is completed, one review per side |
| `warranty.open` / `respond` / `fix` / `confirm` | warranty.* | buyer opens and confirms (project.accept); provider responds and fixes (project.update); open claims are capped by `MAX_OPEN_CLAIMS` |

Unit and integration tests compare this list against the procedures for each role (finance, reader, provider, outsider).

## Privacy response rules

- **Alias pre-award:** provider label `Provider A/B/…`, derived from per-request quote creation order. Alias is not a public user ID. Pre-award provider identity, legal/license/tax details are not exposed in buyer quote views.
- **Buyer privacy:** provider views redact contact name/phone/email, private address, private budget and internal user/org identifiers where needed. `budgetVisible=false` hides budget pre-award.
- **Sealed masking:** buyer `quote.compare`, `quote.detail` and quotation PDF output hide prices/items before official close; buyer may see count/alias/timeline-neutral metadata. The service derives close using server time. Ordinary sealed quote lists are also masked.
- **Contact filter:** `filterContactInfo` removes email/URL/social/phone-like contacts and Arabic requests to move off-platform. Flags/warnings identify filtered content. It runs before award for private messages/clarifications and relevant free text. It is heuristic and not a proof against reidentification or every obfuscation.
- **Post-award reveal:** `identity_reveals` records scoped award buyer/provider reveal. Deal parties and authorized org members may access project/contract details needed for delivery. Revealing one awarded provider does not globally reveal rejected offers or the entire provider directory.
- **Attachments:** storage keys private, generated filenames sanitized, no private object bytes in JSON; authorized GET redirects to a short-lived storage URL. Uploaded MIME/extension/magic bytes checked; malware `scanStatus=pending` is disclosed. A public CDN direct path for private files is not provided by application code.
- **Audit:** audit `before`/`after` JSON redacts sensitive fields (`privateAddress`, contact fields, storageKey, openId, email/phone/displayName/legalName/taxRegNo, inviteTokenHash etc.), at depth 5 and arrays limited to 50. This is not a substitute for sealed-content masking or immutable retention.

## Audit points

`audit()` inserts `audit_logs` with actor/action/entity/reason and scrubbed before/after. Most service mutations call it inside their transaction; some access events (PDF/private file/verification document/conversation join) also call it. **Not every read/export or every mutation is audited**, and there is no trigger-based exhaustive audit guarantee. `audit.view` staff capability permits the audit API.

Static audited actions found by source grep:

```text
ai.chat
ai.priceGuidance
ai.rewriteQuotation
ai.suggestCategory
approval.approve
approval.reject
attachment.access
attachment.upload
auction.bid
auction.extension
auction.withdrawalRequest
award.cancel
award.create
catalog.create
catalog.merge
catalog.update
change.approved
change.propose
cms.update
contract.sign
conversation.join
delivery.accept
delivery.reject
delivery.submit
dispute.open
dispute.resolve
dispute.respond
flag.set
identity.reveal
invoice.create
message.contact_blocked
milestone.complete
moderation.report
org.approvalPolicy.save
org.branch.save
org.create
org.invite
org.member.acceptInvite
org.member.remove
org.member.updateRole
org.update
payment.report
pdf.contract
pdf.invoice
pdf.quotation
project.scheduled
project.start
provider.saveProfile
quote.requestRevision
quote.withdraw
refund.request
request.cancel
request.close
request.materialChange
request.publish
request.submitApproval
request.update
review.create
review.reply
settings.save
ticket.create
ticket.update
user.status
verification.document_access
verification.upload
```

Dynamic audit actions also include `verification.approve/reject`, `verification_document.approve/reject`, `quote.submit` / `quote.revise`, `milestone.accept/reject`, `payment.confirm/reject`, `conversation.block/unblock`, `staff.grant/revoke`, moderation dismissal/hide/suspend/warn/ban depending on `input.action`. Reference implementation for exact interpolation is `grep -R 'audit(' server/services server/http`.

## Rate limits

Limits are per-process in-memory buckets; they reset/empty on restart and are **not shared across replicas**. Excess calls throw `TOO_MANY_REQUESTS` with “Too many requests, please retry later”. Generic core helper is `rateLimit(key, limit, windowMs)`.

| Operation | Bucket / limit / window |
|---|---|
| Provider profile save | user, 30 / 60 s |
| Organization create | user, 5 / 1 h |
| Org invite | user, 20 / 1 h |
| Request saveDraft | user, 120 / 60 s |
| Request publish | user, 20 / 1 h |
| BOQ parse | user, 30 / 10 min |
| Quote saveDraft | user, 90 / 60 s |
| Auction bid | user, 30 / 60 s |
| Award accept | user, 30 / 60 s |
| Support ticket creation | user, 20 / 60 s |
| Message send | user, 60 / 60 s |
| AI chat | user, 30 / 1 h |
| AI category suggestion | user, 30 / 1 h |
| AI quote drafting | user, 30 / 1 h |

No explicit rate-limit helper is applied to every read/write route. HTTP upload limits are separate (10 MB, 5 files, JSON 50 MB); a scheduler auth failure does not replace rate limiting. External malware scanning/network quotas are not configured.
