# labbio — Architecture

## Stack (template `web-db-user`, Manus-managed)
React 19 + Vite + Tailwind CSS 4 + wouter 3 + tRPC 11 (superjson, httpBatchLink `/api/trpc`) + Express 4 server (`server/_core/index.ts`) + Drizzle ORM on MySQL/TiDB (ULID ids, decimal money strings, no FKs — application-level integrity + row locks). Manus OAuth login (`startLogin()` from `client/src/const.ts`). Private object storage for files. PDF via pdfkit + bidi-js + fontkit with Cairo/Inter fonts in `server/assets/fonts`.

## Folders
```
server/
  domain/        pure logic: constants (enums, flags), money, ids (ULID, tokens), docnum, statemachine, privacy (contact filter, aliasing), permissions, auction, matching
  services/      tRPC routers + business logic: core (actor, audit, notify, outbox, flags, settings, rateLimit, paging),
                 catalog, onboarding (me/buyer/provider/org), requests, quotes, auction, deals (award, contract, project, billing, review, dispute, support),
                 messaging (+notifications), admin, ai (flag-gated, OFF), workers (outbox dispatcher, deadline sweeper)
  http/          app.ts (uploads /api/files, private download /api/files/:id, PDFs /api/pdf/*, /api/scheduled/cron, robots, sitemap), dev.ts (demo login, non-prod)
  pdf/           textLayout.ts (bidi), doc.ts (layout), documents.ts (quotation/contract/invoice/receipt)
  seed.ts, seedDemo.ts, seedCmsContent.ts, routers.ts
drizzle/         schema.ts + SQL migrations 0000–0002
seed/            catalog.json (22 top / 112 sub / 502 services, AR+EN)
client/src/
  i18n/          index.tsx (provider, useL, useI18n{t,L,bi,locale,dir}, statusLabel), dict.ts
  lib/           trpc, format (fmtMoney/Date/Rel, toCsv, errMsg), theme, upload (authHeaders, uploadFiles, openPdf), me (useMe, workspaceOf, useUserPrefs, useNoIndex), utils (cn)
  components/app/ ui.tsx (Wordmark/Logo, PageHeader, EmptyState, ErrorState, SkeletonRows, PageSkeleton, StatCard, Money, Num, StatusBadge, Tag, Note, Section, Field, KV, Stepper, SimpleSelect, ConfirmDialog, FileUploader, Countdown, useNow), DataTable.tsx, AppShell.tsx, PublicLayout.tsx, CatIcon.tsx
  components/ui/ shadcn primitives (button, input, dialog, sheet, select, tabs, table, dropdown-menu, popover, tooltip, checkbox, switch, textarea, badge, card, skeleton, sonner, avatar…)
  pages/public/ pages/buyer/ pages/provider/ pages/company/ pages/admin/ pages/shared/ (DealsViews.tsx: post-award views shared by buyer & provider)
  App.tsx        lazy routes; private areas nested under AppShell; public pages under PublicLayout
```

## Security model
- `actorProcedure` builds `ctx.actor` (user, roles, memberships, provider, buyerProfile, staff, platformAdmin, settings). Every procedure checks ownership/capability server-side; org capability checks via `requireOrgCap`; tenant isolation by orgId checks; IDOR → 404 (`notFound`) to avoid existence leaks.
- Provider/buyer views are shaped server-side (`providerView`, `buyerView`, `quote.detail` sealed masking, `compare` sealed mode).
- Rate limits (`rateLimit`) on writes (booths keyed by user). Audit log for sensitive actions with required reason where relevant.
- Notifications/emails use alias labels pre-award.
- Uploads: multer memory (10 MB, max 5 files), magic-byte sniffing, sanitised names, `storagePutPrivate`, authorized `/api/files/:id` download.

## Frontend conventions
- Locale: `const { t, L, bi, locale, dir } = useI18n()`. Strings: dictionary keys `t("nav.requests")` or one-off `L("عربي","English")`. Every user-facing string must be bilingual. Bilingual DB rows → `bi(row)` (needs `nameAr`/`nameEn`; for other fields use `locale === "ar" ? x.titleAr : x.titleEn`).
- Layout: logical properties only (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, `text-start`). Arrows use `rtl:rotate-180`.
- Numbers/money: `<Money value currency />` or `<Num>` (LTR, Latin digits). Dates `fmtDate(d, locale)`.
- Lists: `DataTable` (search/sort/filter/pagination/CSV). Detail pages: `PageHeader`, `Section`, `KV`, `StatusBadge kind status`.
- Loading: `PageSkeleton`/`SkeletonRows`; error: `ErrorState`; empty: `EmptyState`. Mutations: `toast.success/error` with `errMsg(e, t)`.
- Forms: local state + zod-like client validation; show field errors via `Field error`; disable submit while pending (`Spinner`).
- Links: wouter `<Link href>`; navigate with `const [, nav] = useLocation()`.
- tRPC: `trpc.<router>.<proc>.useQuery(input)`, `useMutation({onSuccess})`; invalidate with `trpc.useUtils()`.
- Never render provider identity before award; never render sealed prices before close; show `PrivacyNote` where relevant.

## Data model (summary)
categories (tree 3 levels) → category_fields (dynamic request fields); service_requests (+items, field_values, versions, invitations, approvals, auctions, bids); quotations (+quote_lines, revisions) with alias per request; award + identity_reveals; contracts (+LPO) ; projects (+milestones, change_orders, deliveries); invoices (+lines, payments, refunds); reviews; disputes (+evidence, responses); conversations/messages; notifications; outbox; audit_log; verification_documents; organizations (+members, branches, approval_policies); feature_flags; settings; tax_rules; countries/regions; cms_pages; faq_entries; moderation_reports; support_tickets. Full ERD in `docs/ERD.md`.

## Design
Candidate styles (sampled): (1) "Civic ledger" — institutional editorial, ruled tables, navy authority, p=0.06; (2) "Soft industrial" — heavy rounded slabs, construction-utility energy, p=0.08; (3) "Quiet workshop" — calm neutral surfaces, teal accents, generous whitespace, p=0.07. **Chosen: Quiet workshop**, adapted to procurement: trustworthy, calm, dense-where-it-matters.

- Design movement: Swiss-influenced "quiet workshop" — functional modernism with warm restraint.
- Core principles: clarity over decoration; the number is the hero; privacy is visible; everything reversible/explained.
- Color philosophy: deep navy = institutional trust (structure, sidebars, headings); teal = action and verified status; canvas #F5F7FA keeps tables calm; gold reserved for "value"/"best value" facts; sand for warm section breaks. Dark theme inverts canvas to deep navy-black.
- Layout paradigm: asymmetric — left (start) navy rail for workspace navigation, content column with strong headers, tables as the primary surface; public pages use a split hero (message + "how it works" ledger) rather than a centered card grid.
- Signature elements: (1) the teal ring mark ("lens/target" — compare, choose); (2) ruled tables with hairline borders and tabular numerals; (3) privacy shield notes ("Provider A" alias chips).
- Interaction: optimistic but honest — every mutation shows pending spinner, success toast, error toast with server message; destructive actions need ConfirmDialog with reason where audited.
- Animation: minimal; 150–200 ms ease-out fades/slides for sheets/dialogs only; respect prefers-reduced-motion; countdowns tick at 1 s; no decorative motion.
- Typography: Inter (Latin) + Cairo (Arabic) via Google Fonts; Tajawal fallback; weights 400/500/600/700/800; headings 600–700 tight tracking in Latin, none in Arabic; numbers tabular.
- Brand essence: "The fair way to buy services in the UAE — compare offers without exposing anyone until you choose." Personality: calm, fair, practical.
- Brand voice: plain, respectful, concrete. Examples: «اطلب ما تحتاجه. قارن بهدوء. اختر بثقة.» / "Tell us what you need. Compare calmly. Choose with confidence."
- Wordmark & logo: lowercase "labbio", Inter 800 tight; "lab" navy + "bio" teal; mark = navy rounded square, teal ring, teal dot, four white ticks (target/lens). Icon PNGs: `assets/images/icon.png`, `client/public/labbio-icon.png`.
- Signature brand color: teal #0D9488.

## Key decisions (see docs/decisions.md)
Manus OAuth only (no passwords/SMS/UAE PASS). Manual payment reporting + confirmation instead of PSP. Contact filter + alias pre-award. Sealed data masked in server responses. Auction bids row-locked + idempotency key. AI assistant OFF by default. Public provider directory not built (anonymity). Regulated categories flagged from seed, contracting disabled until reviewed.
