# API — labbio

The API is a **tRPC v11** router mounted at `/api/trpc` (superjson transformer, request batching). The same typed router is the only source of client calls (`client/src/lib/trpc.ts`). Inputs are validated with Zod; money is passed and returned as decimal strings (scale 4 in storage, displayed with 2); IDs are ULID strings (26 chars).

## Authentication and error codes

- Session cookie (Manus OAuth; `demo:<email>` sign-in only when `APP_ENV`/`NODE_ENV` are not `production`, via `POST /api/dev/login`).
- tRPC errors: `UNAUTHORIZED` (not signed in), `FORBIDDEN` (authenticated but not allowed — wrong role, org capability missing, IDOR, self-approval, etc.), `NOT_FOUND` (object does not exist *or* the caller must not know it exists), `BAD_REQUEST` (validation / state-machine refusal), `TOO_MANY_REQUESTS` (per-process rate limits), `INTERNAL_SERVER_ERROR`.
- Access column: **public** = anyone; **signed-in** = any authenticated user (object-level checks still apply in the resolver); **staff: capability** = staff account holding that capability (see [permissions](permissions.md)).
- Object-level rules (ownership, tenant/org scope, per-request provider alias, sealed-bid masking, pre-award contact filtering) are enforced in the service layer, not only in the UI. Responses are filtered **before** leaving the server (no client-side hiding).

## HTTP endpoints (Express)

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/api/health` | public | Liveness (`{"status":"ok"}`); no DB dependency |
| GET | `/api/platform/config.js` | public | Public runtime config (project id, feature flags that are public) |
| GET | `/robots.txt`, `/sitemap.xml` | public | SEO; private areas are disallowed/noindex |
| GET | `/api/files/:id` | signed-in, per-object authorization | Private file download: owner, conversation member, dispute party, request owner / quoting provider, verification staff. Quarantined files return `451`; response is `302` to a short-lived signed URL with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`; non-request attachments are audited |
| POST | `/api/files` | signed-in, per-context | Upload (multipart, max 10 MB/file, max files per request): MIME + magic-byte sniffing, safe file name, private storage, `scanStatus=pending`. Contexts: `request`, `quotation`, `message` (requires `conversationId` the caller belongs to; linked to a message by `messaging.send`), `verification`, `dispute`, `delivery`, `portfolio` |
| GET | `/api/pdf/quotation/:id`, `/api/pdf/contract/:id`, `/api/pdf/invoice/:id`, `/api/pdf/receipt/:id` | signed-in, per-object | Arabic/English PDF (embedded Cairo/Inter fonts, bidi). Sealed quotes are zeroed for the buyer before the official close |
| POST | `/api/scheduled/cron` | platform (`X-labbio-cron-secret: LABBIO_CRON_SECRET`) | Worker sweep: closes expired auctions (never awards), expires requests, flushes outbox; disabled with 404 when the secret is not configured |
| GET | `/api/dev/demo-users`, POST `/api/dev/login` | **404 in production** | Local demo sign-in (labelled fictional users) |
| GET/POST | OAuth callback | — | Manus OAuth callback (`/_core`), issues the session cookie |

## tRPC routers

### `catalog`

| Procedure | Kind | Access |
|---|---|---|
| `tree` | query | public |
| `flat` | query | public |
| `get` | query | public |
| `search` | query | public |
| `regions` | query | public |
| `countries` | query | public |
| `taxRules` | query | public |
| `publicInfo` | query | public |

### `cms`

| Procedure | Kind | Access |
|---|---|---|
| `pages` | query | public |
| `page` | query | public |
| `faq` | query | public |
| `recentReviews` | query | public |

### `me`

| Procedure | Kind | Access |
|---|---|---|
| `bootstrap` | query | signed-in |
| `saveSettings` | mutation | signed-in |
| `switchWorkspace` | mutation | signed-in |

### `buyer`

| Procedure | Kind | Access |
|---|---|---|
| `completeOnboarding` | mutation | signed-in |

### `provider`

| Procedure | Kind | Access |
|---|---|---|
| `saveProfile` | mutation | signed-in |
| `profile` | query | signed-in |
| `docs` | query | signed-in |
| `publicStats` | query | signed-in |
| `dashboard` | query | signed-in |

### `org`

| Procedure | Kind | Access |
|---|---|---|
| `create` | mutation | signed-in |
| `get` | query | signed-in |
| `update` | mutation | signed-in |
| `members` | query | signed-in |
| `invite` | mutation | signed-in |
| `revokeInvite` | mutation | signed-in |
| `updateRole` | mutation | signed-in |
| `inviteInfo` | query | signed-in |
| `acceptInvite` | mutation | signed-in |
| `branches` | query | signed-in |
| `saveBranch` | mutation | signed-in |
| `approvalPolicies` | query | signed-in |
| `saveApprovalPolicy` | mutation | signed-in |
| `myApprovals` | query | signed-in |

### `request`

| Procedure | Kind | Access |
|---|---|---|
| `saveDraft` | mutation | signed-in |
| `publish` | mutation | signed-in |
| `updatePublished` | mutation | signed-in |
| `cancel` | mutation | signed-in |
| `mine` | query | signed-in |
| `get` | query | signed-in |
| `publicPreview` | query | optional sign-in |
| `opportunities` | query | signed-in |
| `matchingCount` | query | signed-in |
| `providerView` | query | signed-in |
| `parseBoq` | mutation | signed-in |
| `duplicate` | mutation | signed-in |
| `decideApproval` | mutation | signed-in |

### `quote`

| Procedure | Kind | Access |
|---|---|---|
| `saveDraft` | mutation | signed-in |
| `submit` | mutation | signed-in |
| `withdraw` | mutation | signed-in |
| `mine` | query | signed-in |
| `forBuyer` | query | signed-in |
| `detail` | query | signed-in |
| `compare` | query | signed-in |
| `shortlist` | mutation | signed-in |
| `requestRevision` | mutation | signed-in |
| `close` | mutation | signed-in |

### `auction`

| Procedure | Kind | Access |
|---|---|---|
| `state` | query | signed-in |
| `bid` | mutation | signed-in |
| `requestWithdrawal` | mutation | signed-in |

### `award`

| Procedure | Kind | Access |
|---|---|---|
| `accept` | mutation | signed-in |
| `forRequest` | query | signed-in |
| `get` | query | signed-in |
| `cancel` | mutation | signed-in |

### `contract`

| Procedure | Kind | Access |
|---|---|---|
| `list` | query | signed-in |
| `get` | query | signed-in |
| `sign` | mutation | signed-in |

### `project`

| Procedure | Kind | Access |
|---|---|---|
| `list` | query | signed-in |
| `get` | query | signed-in |
| `start` | mutation | signed-in |
| `completeMilestone` | mutation | signed-in |
| `decideMilestone` | mutation | signed-in |
| `submitDelivery` | mutation | signed-in |
| `decideDelivery` | mutation | signed-in |
| `proposeChange` | mutation | signed-in |
| `decideChange` | mutation | signed-in |

### `billing`

| Procedure | Kind | Access |
|---|---|---|
| `createInvoice` | mutation | signed-in |
| `list` | query | signed-in |
| `get` | query | signed-in |
| `reportPayment` | mutation | signed-in |
| `confirmPayment` | mutation | signed-in |
| `requestRefund` | mutation | signed-in |
| `confirmRefund` | mutation | signed-in |

### `review`

| Procedure | Kind | Access |
|---|---|---|
| `create` | mutation | signed-in |
| `reply` | mutation | signed-in |
| `forProvider` | query | signed-in |
| `report` | mutation | signed-in |

### `dispute`

| Procedure | Kind | Access |
|---|---|---|
| `open` | mutation | signed-in |
| `list` | query | signed-in |
| `get` | query | signed-in |
| `respond` | mutation | signed-in |
| `resolve` | mutation | staff: disputes.manage |

### `support`

| Procedure | Kind | Access |
|---|---|---|
| `create` | mutation | signed-in |
| `mine` | query | signed-in |
| `get` | query | signed-in |

### `messaging`

| Procedure | Kind | Access |
|---|---|---|
| `open` | mutation | signed-in |
| `list` | query | signed-in |
| `messages` | query | signed-in |
| `send` | mutation | signed-in |
| `setBlocked` | mutation | signed-in |
| `reportMessage` | mutation | signed-in |

### `notification`

| Procedure | Kind | Access |
|---|---|---|
| `list` | query | signed-in |
| `markRead` | mutation | signed-in |
| `markAllRead` | mutation | signed-in |
| `unreadCount` | query | signed-in |

### `admin`

| Procedure | Kind | Access |
|---|---|---|
| `dashboard` | query | staff: reports.view |
| `verificationQueue` | query | staff: verification.review |
| `verificationDetail` | query | staff: verification.review |
| `reviewVerification` | mutation | staff: verification.review |
| `reviewDocument` | mutation | staff: verification.review |
| `users` | query | staff: users.manage |
| `setUserStatus` | mutation | staff: users.manage |
| `grantStaffRole` | mutation | staff: users.manage |
| `catalog` | query | staff: catalog.manage |
| `saveCategory` | mutation | staff: catalog.manage |
| `mergeCategory` | mutation | staff: catalog.manage |
| `flags` | query | staff: flags.manage |
| `setFlag` | mutation | staff: flags.manage |
| `settings` | query | staff: settings.manage |
| `saveSettings` | mutation | staff: settings.manage |
| `cmsPages` | query | staff: settings.manage |
| `saveCmsPage` | mutation | staff: settings.manage |
| `faq` | query | staff: settings.manage |
| `saveFaq` | mutation | staff: settings.manage |
| `deleteFaq` | mutation | staff: settings.manage |
| `audit` | query | staff: audit.view |
| `moderation` | query | staff: moderation.manage |
| `resolveModeration` | mutation | staff: moderation.manage |
| `tickets` | query | staff: support.manage |
| `updateTicket` | mutation | staff: support.manage |
| `logView` | mutation | signed-in |

### `ai`

| Procedure | Kind | Access |
|---|---|---|
| `status` | query | signed-in |
| `conversationCreate` | mutation | signed-in; organization id must be a current membership |
| `conversationList` | query | signed-in; owner only |
| `conversationGet` | query | signed-in; owner only |
| `conversationArchive` | mutation | signed-in; owner only |
| `conversationSend` | mutation | signed-in; owner only; `ai.assistant` flag |
| `chat` | mutation | signed-in |
| `suggestCategory` | mutation | signed-in |
| `priceGuidance` | query | signed-in |
| `rewriteQuotationText` | mutation | signed-in |

AI procedures use the server-side built-in provider only; the configured model defaults to `gpt-6-luna` and can be changed with `LABBIO_AI_MODEL`. AI feature flags remain OFF by default. Chat history supplied by a client is treated as untrusted transcript data, not as privileged assistant instructions. `suggestCategory` requests JSON Schema output and validates it with Zod before querying real active catalog rows. AI does not publish requests, modify quotations, award work, reveal sealed identities or initiate financial actions.

The protected `admin.aiStatus` query requires the `ai.manage` staff capability and checks whether the configured model appears in the live model catalog. A failed check returns `available: false`; it does not enable AI or fabricate a response.

The admin UI at `/admin/ai` is read-only in this phase. Feature activation remains controlled by the existing flags management flow and is not performed automatically by the health check.

## Notes on key privacy-bearing procedures

- `quote.compare` returns a discriminated result (`{ sealed: true }` with counts/aliases only before the official close; `{ sealed: false, rows }` after). Sealed prices never reach the buyer's browser before close (also in list, detail and PDFs).
- `request.providerView` returns the provider-visible request (no buyer contact details, no private address, no hidden budget) or `null` when the caller is not eligible.
- `auction.state` returns a buyer/provider union view; bids are validated with server time, minimum decrement (amount or %), anti-snipe cap, idempotency key and row locking. Expiry never awards.
- `award.accept` is atomic (award + contract + project + identity reveal); a second award is refused.
- `billing.confirmRefund` may only be called by the buyer side for a provider's pending refund request; the payment/invoice change to refunded only then.
- `admin.*` procedures require a staff capability; non-staff receive `FORBIDDEN` (covered by integration tests).
