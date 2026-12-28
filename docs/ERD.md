# Entity relationship model

Generated from `drizzle/schema.ts` and the SQL migrations as reviewed on 2026-12-15. No foreign keys, CHECK constraints or FULLTEXT indexes are declared. **UNIQUE indexes enforce listed uniqueness; all other relationships and state rules are application-level.** `NOT NULL` columns without a SQL default must be supplied. `NULL` means nullable. Defaults below are SQL defaults, not merely TypeScript fallbacks. Monetary values and quantities are `DECIMAL(18,4)`; tax rates are `DECIMAL(6,4)`; all timestamp values are stored without timezone and treated as UTC. IDs are application ULIDs except auth user IDs (integer), country codes, and explicit natural-key primary keys.

## Column notation

- `INT` = signed 32-bit integer; `INT AUTO_INCREMENT` = generated auth user ID.
- `VARCHAR(n)` = bounded string; `JSON` = stored JSON; `DECIMAL(p,s)` = fixed precision/scale; `TIMESTAMP` = MySQL/TiDB timestamp (UTC convention).
- All `id VARCHAR(26)` and other ULID columns use application-generated strings; `id INT` is the Manus OAuth user identity. `NULL` indicates nullable columns. A default marked `none` on a nullable column means it stays `NULL` unless supplied.
- `TEXT` and `JSON` may be nullable even when the field has no `NOT NULL` suffix in its type label; the Nullable column is authoritative.
- No FK declarations means indexes are navigational aids, not enforced referential constraints. Do not infer cascade delete, tenant enforcement, or referential validity from a name alone.


## Auth

### `users` (schema export `users`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `INT` | no | `` |  |
| `openId` | `VARCHAR(64)` | no | none |  |
| `name` | `TEXT` | yes | none |  |
| `email` | `VARCHAR(320)` | yes | none |  |
| `loginMethod` | `VARCHAR(64)` | yes | none |  |
| `teamRole` | `VARCHAR(64)` | yes | none |  |
| `role` | `ENUM('USER','ADMIN')` | no | `user` | Enum: `user`, `admin`. |
| `status` | `ENUM('ACTIVE','SUSPENDED','CLOSED')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `suspended`, `closed`. |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |
| `lastSignedIn` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `users_openId_unique` (`openId`).

### `userSettings` (schema export `userSettings`)

Primary key: `userId` (userId).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `locale` | `ENUM('AR','EN')` | no | `ar` | Enum: `ar`, `en`. |
| `theme` | `VARCHAR(16)` | no | `light` |  |
| `activeWorkspace` | `VARCHAR(32)` | no | `buyer` |  |
| `notifPrefs` | `JSON` | yes | none |  |
| `quietHours` | `JSON` | yes | none |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `userRoles` (schema export `userRoles`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `role` | `ENUM('BUYER_INDIVIDUAL','COMPANY_EMPLOYEE','PROVIDER_INDIVIDUAL','PROVIDER_COMPANY','SUPPLIER','SUPPORT','SUPERVISOR','SUPER_ADMIN')` | no | none | Enum: `buyer_individual`, `company_employee`, `provider_individual`, `provider_company`, `supplier`, `support`, `supervisor`, `super_admin`. |
| `orgId` | `VARCHAR(26)` | yes | none |  |
| `status` | `ENUM('ACTIVE','SUSPENDED')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `suspended`. |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Organizations

### `organizations` (schema export `organizations`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `name` | `VARCHAR(200)` | no | none |  |
| `legalName` | `VARCHAR(300)` | yes | none |  |
| `type` | `ENUM('BUYER_COMPANY','PROVIDER_COMPANY','SUPPLIER')` | no | none | Enum: `buyer_company`, `provider_company`, `supplier`. |
| `countryCode` | `VARCHAR(2)` | no | `AE` |  |
| `emirateCode` | `VARCHAR(8)` | yes | none |  |
| `taxRegNo` | `VARCHAR(40)` | yes | none |  |
| `email` | `VARCHAR(320)` | yes | none |  |
| `phone` | `VARCHAR(40)` | yes | none |  |
| `website` | `VARCHAR(300)` | yes | none |  |
| `logoKey` | `VARCHAR(500)` | yes | none |  |
| `status` | `ENUM('ACTIVE','SUSPENDED')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `suspended`. |
| `verificationStatus` | `ENUM('NOT_SUBMITTED','PENDING','NEEDS_INFORMATION','VERIFIED','REJECTED','SUSPENDED','EXPIRED')` | no | `not_submitted` | Enum: `not_submitted`, `pending`, `needs_information`, `verified`, `rejected`, `suspended`, `expired`. |
| `createdByUserId` | `INT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `organizationMembers` (schema export `organizationMembers`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | yes | none | Logical auth user reference (users.id). |
| `email` | `VARCHAR(320)` | yes | none |  |
| `orgRole` | `ENUM('OWNER','MANAGER','PROCUREMENT','PROJECT_MANAGER','FINANCE','APPROVER','EMPLOYEE','READER')` | no | none | Enum: `owner`, `manager`, `procurement`, `project_manager`, `finance`, `approver`, `employee`, `reader`. |
| `status` | `ENUM('INVITED','ACTIVE','REMOVED')` | no | none | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `invited`, `active`, `removed`. |
| `invitedByUserId` | `INT` | yes | none |  |
| `inviteTokenHash` | `VARCHAR(128)` | yes | none |  |
| `inviteExpiresAt` | `TIMESTAMP` | yes | none |  |
| `acceptedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `branches` (schema export `branches`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | no | none |  |
| `name` | `VARCHAR(200)` | no | none |  |
| `emirateCode` | `VARCHAR(8)` | yes | none |  |
| `city` | `VARCHAR(100)` | yes | none |  |
| `address` | `VARCHAR(500)` | yes | none |  |
| `phone` | `VARCHAR(40)` | yes | none |  |
| `isActive` | `BOOLEAN` | no | `true` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `costCenters` (schema export `costCenters`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | no | none |  |
| `branchId` | `VARCHAR(26)` | yes | none |  |
| `code` | `VARCHAR(40)` | no | none |  |
| `name` | `VARCHAR(200)` | no | none |  |
| `budgetAmount` | `DECIMAL(18,4)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `approvalPolicies` (schema export `approvalPolicies`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | no | none |  |
| `name` | `VARCHAR(200)` | no | none |  |
| `entityType` | `ENUM('SERVICE_REQUEST','PURCHASE_ORDER','CHANGE_ORDER','AWARD')` | no | none | Enum: `service_request`, `purchase_order`, `change_order`, `award`. |
| `isActive` | `BOOLEAN` | no | `true` |  |
| `minAmount` | `DECIMAL(18,4)` | yes | none |  |
| `maxAmount` | `DECIMAL(18,4)` | yes | none |  |
| `steps` | `JSON` | no | none | [{step:1, orgRole:'manager'\|'finance'\|'approver'\|'procurement', userId?, slaHours}] |
| `preventSelfApproval` | `BOOLEAN` | no | `true` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `approvalRequests` (schema export `approvalRequests`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | no | none |  |
| `entityType` | `ENUM('SERVICE_REQUEST','PURCHASE_ORDER','CHANGE_ORDER','AWARD')` | no | none | Enum: `service_request`, `purchase_order`, `change_order`, `award`. |
| `entityId` | `VARCHAR(26)` | no | none |  |
| `policyId` | `VARCHAR(26)` | yes | none |  |
| `status` | `ENUM('PENDING','APPROVED','REJECTED','CANCELLED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `approved`, `rejected`, `cancelled`. |
| `requestedByUserId` | `INT` | no | none |  |
| `currentStep` | `INT` | no | `1` |  |
| `amount` | `DECIMAL(18,4)` | yes | none |  |
| `note` | `TEXT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `decidedAt` | `TIMESTAMP` | yes | none |  |

### `approvalDecisions` (schema export `approvalDecisions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `approvalRequestId` | `VARCHAR(26)` | no | none |  |
| `step` | `INT` | no | none |  |
| `approverUserId` | `INT` | no | none |  |
| `decision` | `ENUM('APPROVED','REJECTED')` | no | none | Enum: `approved`, `rejected`. |
| `comment` | `TEXT` | yes | none |  |
| `decidedAt` | `TIMESTAMP` | no | `` |  |


## Profiles

### `buyerProfiles` (schema export `buyerProfiles`)

Primary key: `userId` (userId).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `fullName` | `VARCHAR(200)` | yes | none |  |
| `phone` | `VARCHAR(40)` | yes | none |  |
| `defaultEmirate` | `VARCHAR(8)` | yes | none |  |
| `defaultArea` | `VARCHAR(120)` | yes | none |  |
| `onboardedAt` | `TIMESTAMP` | yes | none |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `providerProfiles` (schema export `providerProfiles`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `displayName` | `VARCHAR(200)` | no | none | Random display name: never derived from the user's file name. |
| `legalName` | `VARCHAR(300)` | yes | none |  |
| `businessType` | `ENUM('INDEPENDENT','COMPANY','SUPPLIER')` | no | none | Enum: `independent`, `company`, `supplier`. |
| `orgId` | `VARCHAR(26)` | yes | none |  |
| `licenseNo` | `VARCHAR(60)` | yes | none |  |
| `licenseAuthority` | `VARCHAR(120)` | yes | none |  |
| `experienceYears` | `INT` | no | `0` |  |
| `bio` | `TEXT` | yes | none |  |
| `headline` | `VARCHAR(300)` | yes | none |  |
| `businessHours` | `JSON` | yes | none |  |
| `capacityNote` | `VARCHAR(300)` | yes | none |  |
| `verificationStatus` | `ENUM('NOT_SUBMITTED','PENDING','NEEDS_INFORMATION','VERIFIED','REJECTED','SUSPENDED','EXPIRED')` | no | `not_submitted` | Enum: `not_submitted`, `pending`, `needs_information`, `verified`, `rejected`, `suspended`, `expired`. |
| `verificationExpiresAt` | `TIMESTAMP` | yes | none |  |
| `verificationNote` | `TEXT` | yes | none |  |
| `status` | `ENUM('ACTIVE','SUSPENDED')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `suspended`. |
| `ratingSum` | `INT` | no | `0` |  |
| `reviewCount` | `INT` | no | `0` |  |
| `completedCount` | `INT` | no | `0` |  |
| `quotesSubmitted` | `INT` | no | `0` |  |
| `quotesWon` | `INT` | no | `0` |  |
| `responseMinutesSum` | `BIGINT` | no | `0` |  |
| `responseCount` | `INT` | no | `0` |  |
| `onboardedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `provider_profiles_userId_unique` (`userId`).

### `providerCategories` (schema export `providerCategories`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `providerProfileId` | `VARCHAR(26)` | no | none |  |
| `categoryId` | `VARCHAR(26)` | no | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `serviceAreas` (schema export `serviceAreas`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `providerProfileId` | `VARCHAR(26)` | no | none |  |
| `emirateCode` | `VARCHAR(8)` | no | none |  |
| `city` | `VARCHAR(100)` | yes | none |  |

### `portfolioItems` (schema export `portfolioItems`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `providerProfileId` | `VARCHAR(26)` | no | none |  |
| `title` | `VARCHAR(200)` | no | none |  |
| `description` | `TEXT` | yes | none |  |
| `imageKey` | `VARCHAR(500)` | yes | none |  |
| `anonymizedSummary` | `VARCHAR(500)` | yes | none |  |
| `consentConfirmed` | `BOOLEAN` | no | `false` |  |
| `status` | `ENUM('PENDING','APPROVED','REJECTED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `approved`, `rejected`. |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `verificationDocuments` (schema export `verificationDocuments`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `ownerUserId` | `INT` | no | none |  |
| `providerProfileId` | `VARCHAR(26)` | yes | none |  |
| `orgId` | `VARCHAR(26)` | yes | none |  |
| `type` | `ENUM('TRADE_LICENSE','IDENTITY','INSURANCE','CERTIFICATION','OTHER')` | no | none | Enum: `trade_license`, `identity`, `insurance`, `certification`, `other`. |
| `storageKey` | `VARCHAR(500)` | no | none |  |
| `displayName` | `VARCHAR(120)` | no | none | Random display name: never derived from the user's file name. |
| `mime` | `VARCHAR(120)` | no | none |  |
| `size` | `INT` | no | none |  |
| `sha256` | `VARCHAR(64)` | yes | none |  |
| `expiresAt` | `TIMESTAMP` | yes | none |  |
| `status` | `ENUM('PENDING','APPROVED','REJECTED','EXPIRED','QUARANTINED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `approved`, `rejected`, `expired`, `quarantined`. |
| `reviewedByUserId` | `INT` | yes | none |  |
| `reviewedAt` | `TIMESTAMP` | yes | none |  |
| `reviewNote` | `TEXT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Catalog

### `countries` (schema export `countries`)

Primary key: `code` (code).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `code` | `VARCHAR(2)` | no | none |  |
| `nameAr` | `VARCHAR(100)` | no | none |  |
| `nameEn` | `VARCHAR(100)` | no | none |  |
| `currency` | `VARCHAR(3)` | no | none |  |
| `timezone` | `VARCHAR(64)` | no | none |  |
| `isActive` | `BOOLEAN` | no | `false` |  |
| `settings` | `JSON` | yes | none |  |

### `regions` (schema export `regions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `countryCode` | `VARCHAR(2)` | no | none |  |
| `code` | `VARCHAR(16)` | no | none |  |
| `nameAr` | `VARCHAR(100)` | no | none |  |
| `nameEn` | `VARCHAR(100)` | no | none |  |
| `parentId` | `VARCHAR(26)` | yes | none |  |
| `kind` | `ENUM('EMIRATE','CITY','AREA')` | no | none | Enum: `emirate`, `city`, `area`. |
| `sortOrder` | `INT` | no | `0` |  |
| `isActive` | `BOOLEAN` | no | `true` |  |

### `categories` (schema export `categories`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `parentId` | `VARCHAR(26)` | yes | none |  |
| `level` | `INT` | no | none |  |
| `path` | `VARCHAR(40)` | no | none |  |
| `slug` | `VARCHAR(160)` | no | none |  |
| `nameAr` | `VARCHAR(200)` | no | none |  |
| `nameEn` | `VARCHAR(200)` | no | none |  |
| `descriptionAr` | `TEXT` | yes | none |  |
| `descriptionEn` | `TEXT` | yes | none |  |
| `icon` | `VARCHAR(60)` | yes | none |  |
| `imageKey` | `VARCHAR(500)` | yes | none |  |
| `aliases` | `JSON` | yes | none |  |
| `sortOrder` | `INT` | no | `0` |  |
| `isActive` | `BOOLEAN` | no | `true` |  |
| `requiresLicense` | `BOOLEAN` | no | `false` |  |
| `isRegulated` | `BOOLEAN` | no | `false` | Regulated: contracting disabled until the market/licensing review is complete. |
| `regulatedReason` | `VARCHAR(300)` | yes | none |  |
| `countryAvailability` | `JSON` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `categoryFields` (schema export `categoryFields`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `categoryId` | `VARCHAR(26)` | no | none |  |
| `key` | `VARCHAR(60)` | no | none |  |
| `type` | `ENUM('TEXT','NUMBER','UNIT','DATE','SELECT','MULTISELECT','FILE','LOCATION','BOOLEAN')` | no | none | Enum: `text`, `number`, `unit`, `date`, `select`, `multiselect`, `file`, `location`, `boolean`. |
| `labelAr` | `VARCHAR(200)` | no | none |  |
| `labelEn` | `VARCHAR(200)` | no | none |  |
| `required` | `BOOLEAN` | no | `false` |  |
| `options` | `JSON` | yes | none |  |
| `validation` | `JSON` | yes | none |  |
| `conditional` | `JSON` | yes | none | [{field, equals, value}] — field shown only when condition holds |
| `sortOrder` | `INT` | no | `0` |  |
| `isActive` | `BOOLEAN` | no | `true` |  |


## Requests

### `serviceRequests` (schema export `serviceRequests`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestNo` | `VARCHAR(32)` | no | none |  |
| `buyerUserId` | `INT` | no | none |  |
| `buyerOrgId` | `VARCHAR(26)` | yes | none |  |
| `branchId` | `VARCHAR(26)` | yes | none |  |
| `costCenterId` | `VARCHAR(26)` | yes | none |  |
| `title` | `VARCHAR(300)` | no | none |  |
| `description` | `TEXT` | yes | none |  |
| `categoryId` | `VARCHAR(26)` | yes | none |  |
| `requestType` | `ENUM('SERVICE','RECURRING','SUPPLY','RENTAL','MULTIPHASE','TENDER','RFI','RFQ','RFP')` | no | `service` | Enum: `service`, `recurring`, `supply`, `rental`, `multiphase`, `tender`, `rfi`, `rfq`, `rfp`. |
| `competitionMode` | `ENUM('RFQ','AUCTION','SEALED')` | no | `rfq` | Enum: `rfq`, `auction`, `sealed`. |
| `status` | `ENUM('DRAFT','PENDING_APPROVAL','PUBLISHED','CLOSED','AWARDED','PARTIALLY_AWARDED','NO_AWARD','IN_PROGRESS','COMPLETED','CANCELLED','EXPIRED','DISPUTED')` | no | `draft` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `draft`, `pending_approval`, `published`, `closed`, `awarded`, `partially_awarded`, `no_award`, `in_progress`, `completed`, `cancelled`, `expired`, `disputed`. |
| `version` | `INT` | no | `1` |  |
| `currency` | `VARCHAR(3)` | no | `AED` |  |
| `budget` | `DECIMAL(18,4)` | yes | none |  |
| `budgetVisible` | `BOOLEAN` | no | `false` |  |
| `emirateCode` | `VARCHAR(8)` | yes | none |  |
| `city` | `VARCHAR(120)` | yes | none |  |
| `area` | `VARCHAR(200)` | yes | none |  |
| `privateAddress` | `JSON` | yes | none | {line1, notes} — PRIVATE, never sent to providers before a reveal. |
| `executionMode` | `ENUM('ONSITE','REMOTE','HYBRID')` | no | `onsite` | Enum: `onsite`, `remote`, `hybrid`. |
| `urgency` | `ENUM('LOW','NORMAL','HIGH')` | no | `normal` | Enum: `low`, `normal`, `high`. |
| `startDate` | `TIMESTAMP` | yes | none |  |
| `quotesDeadline` | `TIMESTAMP` | no | none |  |
| `warrantyMonths` | `INT` | yes | none |  |
| `paymentTerms` | `VARCHAR(400)` | yes | none |  |
| `siteVisitRequired` | `BOOLEAN` | no | `false` |  |
| `visitWindow` | `VARCHAR(200)` | yes | none |  |
| `evaluationCriteria` | `JSON` | yes | none |  |
| `allowPartialAward` | `BOOLEAN` | no | `false` |  |
| `visibility` | `ENUM('PUBLIC','INVITED','APPROVED_SUPPLIERS')` | no | `public` | Enum: `public`, `invited`, `approved_suppliers`. |
| `contactName` | `VARCHAR(200)` | yes | none |  |
| `contactPhone` | `VARCHAR(40)` | yes | none |  |
| `contactEmail` | `VARCHAR(320)` | yes | none |  |
| `searchText` | `TEXT` | yes | none |  |
| `createdByUserId` | `INT` | no | none |  |
| `publishedAt` | `TIMESTAMP` | yes | none |  |
| `closedAt` | `TIMESTAMP` | yes | none |  |
| `cancelledReason` | `VARCHAR(400)` | yes | none |  |
| `sourceTemplateId` | `VARCHAR(26)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `service_requests_requestNo_unique` (`requestNo`).

### `requestVersions` (schema export `requestVersions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `version` | `INT` | no | none |  |
| `snapshot` | `JSON` | no | none |  |
| `changedByUserId` | `INT` | no | none |  |
| `changeSummary` | `VARCHAR(500)` | yes | none |  |
| `isMaterial` | `BOOLEAN` | no | `false` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `requestItems` (schema export `requestItems`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `itemNo` | `INT` | no | none |  |
| `description` | `VARCHAR(1000)` | no | none |  |
| `specs` | `TEXT` | yes | none |  |
| `quantity` | `DECIMAL(18,4)` | no | `1` |  |
| `unit` | `VARCHAR(40)` | yes | none |  |
| `deliveryDate` | `TIMESTAMP` | yes | none |  |
| `alternativesAllowed` | `BOOLEAN` | no | `false` |  |
| `isMandatory` | `BOOLEAN` | no | `true` |  |
| `awardedQuantity` | `DECIMAL(18,4)` | no | `0` |  |
| `rentalPeriodValue` | `INT` | yes | none |  |
| `rentalPeriodUnit` | `VARCHAR(16)` | yes | none |  |
| `sortOrder` | `INT` | no | `0` |  |

### `requestFieldValues` (schema export `requestFieldValues`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `fieldId` | `VARCHAR(26)` | no | none |  |
| `value` | `JSON` | yes | none |  |

### `requestInvitations` (schema export `requestInvitations`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `invitedByUserId` | `INT` | no | none |  |
| `status` | `ENUM('SENT','ACCEPTED','DECLINED')` | no | `sent` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `sent`, `accepted`, `declined`. |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `savedSearches` (schema export `savedSearches`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `name` | `VARCHAR(120)` | no | none |  |
| `filters` | `JSON` | no | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `attachments` (schema export `attachments`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `ownerUserId` | `INT` | no | none |  |
| `requestId` | `VARCHAR(26)` | yes | none |  |
| `quotationId` | `VARCHAR(26)` | yes | none |  |
| `messageId` | `VARCHAR(26)` | yes | none |  |
| `disputeId` | `VARCHAR(26)` | yes | none |  |
| `context` | `ENUM('REQUEST','QUOTATION','MESSAGE','VERIFICATION','DISPUTE','DELIVERY','PORTFOLIO')` | no | none | Enum: `request`, `quotation`, `message`, `verification`, `dispute`, `delivery`, `portfolio`. |
| `storageKey` | `VARCHAR(500)` | no | none |  |
| `displayName` | `VARCHAR(200)` | no | none | Random display name: never derived from the user's file name. |
| `mime` | `VARCHAR(120)` | no | none |  |
| `size` | `INT` | no | none |  |
| `sha256` | `VARCHAR(64)` | yes | none |  |
| `scanStatus` | `ENUM('PENDING','CLEAN','QUARANTINED','REJECTED')` | no | `pending` | Enum: `pending`, `clean`, `quarantined`, `rejected`. |
| `scanNote` | `VARCHAR(400)` | yes | none |  |
| `visibility` | `ENUM('PARTICIPANTS','BUYER_ONLY','OWNER_ONLY','SUPPORT')` | no | `participants` | Enum: `participants`, `buyer_only`, `owner_only`, `support`. |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Auctions

### `auctions` (schema export `auctions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `status` | `ENUM('SCHEDULED','RUNNING','CLOSED','CANCELLED')` | no | `scheduled` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `scheduled`, `running`, `closed`, `cancelled`. |
| `startAt` | `TIMESTAMP` | no | none |  |
| `endAt` | `TIMESTAMP` | no | none |  |
| `currency` | `VARCHAR(3)` | no | `AED` |  |
| `decrementType` | `ENUM('AMOUNT','PERCENT')` | no | `amount` | Enum: `amount`, `percent`. |
| `decrementValue` | `DECIMAL(18,4)` | no | none |  |
| `minBid` | `DECIMAL(18,4)` | yes | none |  |
| `maxBid` | `DECIMAL(18,4)` | yes | none |  |
| `antiSnipeEnabled` | `BOOLEAN` | no | `true` |  |
| `antiSnipeWindowSec` | `INT` | no | `120` |  |
| `antiSnipeExtendSec` | `INT` | no | `120` |  |
| `maxExtensions` | `INT` | no | `5` |  |
| `extensionsUsed` | `INT` | no | `0` |  |
| `showBestPrice` | `BOOLEAN` | no | `true` |  |
| `rulesText` | `TEXT` | yes | none |  |
| `version` | `INT` | no | `1` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `auctions_requestId_unique` (`requestId`).

### `auctionExtensions` (schema export `auctionExtensions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `auctionId` | `VARCHAR(26)` | no | none |  |
| `previousEndAt` | `TIMESTAMP` | no | none |  |
| `newEndAt` | `TIMESTAMP` | no | none |  |
| `triggeredByBidId` | `VARCHAR(26)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `bids` (schema export `bids`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `auctionId` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `quotationId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `amount` | `DECIMAL(18,4)` | no | none |  |
| `seq` | `INT` | no | none |  |
| `status` | `ENUM('ACTIVE','WITHDRAWN','INVALID')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `withdrawn`, `invalid`. |
| `idempotencyKey` | `VARCHAR(80)` | no | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `auctionWithdrawals` (schema export `auctionWithdrawals`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `bidId` | `VARCHAR(26)` | no | none |  |
| `auctionId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `reason` | `VARCHAR(500)` | no | none |  |
| `status` | `ENUM('REQUESTED','APPROVED','REJECTED')` | no | `requested` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `requested`, `approved`, `rejected`. |
| `reviewedByUserId` | `INT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Quotations

### `quotations` (schema export `quotations`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `quoteNo` | `VARCHAR(32)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `providerProfileId` | `VARCHAR(26)` | no | none |  |
| `providerOrgId` | `VARCHAR(26)` | yes | none |  |
| `alias` | `VARCHAR(4)` | no | none | Per-request anonymous alias: A, B, C ... unique per request. |
| `version` | `INT` | no | `1` |  |
| `status` | `ENUM('DRAFT','SUBMITTED','REVISED','WITHDRAWN','SHORTLISTED','ACCEPTED','REJECTED','EXPIRED')` | no | `draft` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `draft`, `submitted`, `revised`, `withdrawn`, `shortlisted`, `accepted`, `rejected`, `expired`. |
| `currency` | `VARCHAR(3)` | no | `AED` |  |
| `pricingModel` | `ENUM('FIXED','HOURLY','DAILY','MONTHLY','UNIT_PRICE','UNIT_RENTAL')` | no | `fixed` | Enum: `fixed`, `hourly`, `daily`, `monthly`, `unit_price`, `unit_rental`. |
| `subtotal` | `DECIMAL(18,4)` | no | `0` |  |
| `discountTotal` | `DECIMAL(18,4)` | no | `0` |  |
| `transportFee` | `DECIMAL(18,4)` | no | `0` |  |
| `installationFee` | `DECIMAL(18,4)` | no | `0` |  |
| `taxTotal` | `DECIMAL(18,4)` | no | `0` |  |
| `taxInclusive` | `BOOLEAN` | no | `false` |  |
| `grandTotal` | `DECIMAL(18,4)` | no | `0` |  |
| `timelineDays` | `INT` | yes | none |  |
| `warrantyMonths` | `INT` | yes | none |  |
| `validUntil` | `TIMESTAMP` | yes | none |  |
| `paymentTerms` | `VARCHAR(400)` | yes | none |  |
| `inclusions` | `TEXT` | yes | none |  |
| `exclusions` | `TEXT` | yes | none |  |
| `alternatives` | `TEXT` | yes | none |  |
| `notes` | `TEXT` | yes | none |  |
| `taxSnapshot` | `JSON` | yes | none |  |
| `submittedAt` | `TIMESTAMP` | yes | none |  |
| `decidedAt` | `TIMESTAMP` | yes | none |  |
| `decisionReason` | `VARCHAR(500)` | yes | none |  |
| `withdrawnReason` | `VARCHAR(500)` | yes | none |  |
| `shortlisted` | `BOOLEAN` | no | `false` |  |
| `needsReconfirmation` | `BOOLEAN` | no | `false` |  |
| `forRequestVersion` | `INT` | no | none |  |
| `currentVersionId` | `VARCHAR(26)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `quotations_quoteNo_unique` (`quoteNo`).

### `quotationVersions` (schema export `quotationVersions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `quotationId` | `VARCHAR(26)` | no | none |  |
| `version` | `INT` | no | none |  |
| `snapshot` | `JSON` | no | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `quotationItems` (schema export `quotationItems`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `quotationId` | `VARCHAR(26)` | no | none |  |
| `requestItemId` | `VARCHAR(26)` | yes | none |  |
| `description` | `VARCHAR(1000)` | no | none |  |
| `quantity` | `DECIMAL(18,4)` | no | none |  |
| `unit` | `VARCHAR(40)` | yes | none |  |
| `unitPrice` | `DECIMAL(18,4)` | no | none |  |
| `discountPct` | `DECIMAL(6,4)` | no | `0` |  |
| `taxRatePct` | `DECIMAL(6,4)` | no | `0` |  |
| `lineNet` | `DECIMAL(18,4)` | no | none |  |
| `taxAmount` | `DECIMAL(18,4)` | no | none |  |
| `lineTotal` | `DECIMAL(18,4)` | no | none |  |
| `isAlternative` | `BOOLEAN` | no | `false` |  |
| `sortOrder` | `INT` | no | `0` |  |


## Delivery

### `awards` (schema export `awards`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `awardNo` | `VARCHAR(32)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `quotationId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `buyerUserId` | `INT` | no | none |  |
| `buyerOrgId` | `VARCHAR(26)` | yes | none |  |
| `amount` | `DECIMAL(18,4)` | no | none |  |
| `currency` | `VARCHAR(3)` | no | none |  |
| `status` | `ENUM('ACTIVE','CANCELLED')` | no | `active` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `active`, `cancelled`. |
| `reason` | `VARCHAR(500)` | yes | none |  |
| `decidedByUserId` | `INT` | no | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `awards_awardNo_unique` (`awardNo`).

### `awardItems` (schema export `awardItems`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `awardId` | `VARCHAR(26)` | no | none |  |
| `requestItemId` | `VARCHAR(26)` | no | none |  |
| `quotationId` | `VARCHAR(26)` | no | none |  |
| `quantity` | `DECIMAL(18,4)` | no | none |  |
| `unitPrice` | `DECIMAL(18,4)` | no | none |  |
| `lineTotal` | `DECIMAL(18,4)` | no | none |  |

### `contracts` (schema export `contracts`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `contractNo` | `VARCHAR(32)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `awardId` | `VARCHAR(26)` | no | none |  |
| `type` | `ENUM('SERVICE_CONTRACT','PURCHASE_ORDER','LPO','RENTAL_AGREEMENT')` | no | `service_contract` | Enum: `service_contract`, `purchase_order`, `lpo`, `rental_agreement`. |
| `buyerUserId` | `INT` | no | none |  |
| `buyerOrgId` | `VARCHAR(26)` | yes | none |  |
| `providerUserId` | `INT` | no | none |  |
| `providerOrgId` | `VARCHAR(26)` | yes | none |  |
| `status` | `ENUM('DRAFT','ISSUED','SIGNED_BUYER','SIGNED_PROVIDER','ACTIVE','COMPLETED','CANCELLED','DISPUTED')` | no | `issued` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `draft`, `issued`, `signed_buyer`, `signed_provider`, `active`, `completed`, `cancelled`, `disputed`. |
| `snapshot` | `JSON` | no | none |  |
| `total` | `DECIMAL(18,4)` | no | none |  |
| `currency` | `VARCHAR(3)` | no | none |  |
| `version` | `INT` | no | `1` |  |
| `issuedAt` | `TIMESTAMP` | no | `` |  |
| `buyerSignedAt` | `TIMESTAMP` | yes | none |  |
| `buyerSignedBy` | `INT` | yes | none |  |
| `providerSignedAt` | `TIMESTAMP` | yes | none |  |
| `providerSignedBy` | `INT` | yes | none |  |
| `identityRevealedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `contracts_contractNo_unique` (`contractNo`).

### `projects` (schema export `projects`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `projectNo` | `VARCHAR(32)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `awardId` | `VARCHAR(26)` | no | none |  |
| `contractId` | `VARCHAR(26)` | no | none |  |
| `buyerUserId` | `INT` | no | none |  |
| `buyerOrgId` | `VARCHAR(26)` | yes | none |  |
| `providerUserId` | `INT` | no | none |  |
| `providerOrgId` | `VARCHAR(26)` | yes | none |  |
| `title` | `VARCHAR(300)` | no | none |  |
| `status` | `ENUM('AWAITING_CONFIRMATION','SCHEDULED','IN_PROGRESS','AWAITING_ACCEPTANCE','COMPLETED','CANCELLED','DISPUTED')` | no | `awaiting_confirmation` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `awaiting_confirmation`, `scheduled`, `in_progress`, `awaiting_acceptance`, `completed`, `cancelled`, `disputed`. |
| `scopeSnapshot` | `JSON` | yes | none |  |
| `priceSnapshot` | `JSON` | yes | none |  |
| `startDate` | `TIMESTAMP` | yes | none |  |
| `endDate` | `TIMESTAMP` | yes | none |  |
| `rentalReturnDate` | `TIMESTAMP` | yes | none |  |
| `progress` | `INT` | no | `0` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `projects_projectNo_unique` (`projectNo`).

### `milestones` (schema export `milestones`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `projectId` | `VARCHAR(26)` | no | none |  |
| `title` | `VARCHAR(300)` | no | none |  |
| `dueDate` | `TIMESTAMP` | yes | none |  |
| `status` | `ENUM('PENDING','IN_PROGRESS','COMPLETED','ACCEPTED','REJECTED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `in_progress`, `completed`, `accepted`, `rejected`. |
| `amount` | `DECIMAL(18,4)` | yes | none |  |
| `completedAt` | `TIMESTAMP` | yes | none |  |
| `acceptedAt` | `TIMESTAMP` | yes | none |  |
| `notes` | `TEXT` | yes | none |  |
| `sortOrder` | `INT` | no | `0` |  |

### `changeOrders` (schema export `changeOrders`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `projectId` | `VARCHAR(26)` | no | none |  |
| `changeNo` | `INT` | no | none |  |
| `description` | `TEXT` | no | none |  |
| `priceDelta` | `DECIMAL(18,4)` | no | `0` |  |
| `timeDeltaDays` | `INT` | no | `0` |  |
| `status` | `ENUM('PENDING','BUYER_APPROVED','PROVIDER_APPROVED','APPROVED','REJECTED','CANCELLED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `buyer_approved`, `provider_approved`, `approved`, `rejected`, `cancelled`. |
| `requestedByUserId` | `INT` | no | none |  |
| `buyerApprovedAt` | `TIMESTAMP` | yes | none |  |
| `providerApprovedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `deliveryReceipts` (schema export `deliveryReceipts`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `receiptNo` | `VARCHAR(32)` | no | none |  |
| `projectId` | `VARCHAR(26)` | no | none |  |
| `type` | `ENUM('SERVICE_RECEIPT','DELIVERY_NOTE','PARTIAL_DELIVERY')` | no | `service_receipt` | Enum: `service_receipt`, `delivery_note`, `partial_delivery`. |
| `items` | `JSON` | yes | none |  |
| `notes` | `TEXT` | yes | none |  |
| `status` | `ENUM('DRAFT','SUBMITTED','ACCEPTED','REJECTED')` | no | `submitted` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `draft`, `submitted`, `accepted`, `rejected`. |
| `submittedByUserId` | `INT` | no | none |  |
| `acceptedByUserId` | `INT` | yes | none |  |
| `acceptedAt` | `TIMESTAMP` | yes | none |  |
| `rejectionReason` | `VARCHAR(400)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `delivery_receipts_receiptNo_unique` (`receiptNo`).

### `siteVisits` (schema export `siteVisits`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `providerUserId` | `INT` | no | none |  |
| `proposedAt` | `TIMESTAMP` | no | none |  |
| `status` | `ENUM('REQUESTED','APPROVED','DECLINED','COMPLETED','CANCELLED')` | no | `requested` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `requested`, `approved`, `declined`, `completed`, `cancelled`. |
| `decidedByUserId` | `INT` | yes | none |  |
| `note` | `VARCHAR(400)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Billing

### `invoices` (schema export `invoices`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `invoiceNo` | `VARCHAR(32)` | no | none |  |
| `type` | `ENUM('INVOICE','PAYMENT_CLAIM','RECEIPT','CREDIT_NOTE')` | no | `invoice` | Enum: `invoice`, `payment_claim`, `receipt`, `credit_note`. |
| `projectId` | `VARCHAR(26)` | yes | none |  |
| `contractId` | `VARCHAR(26)` | yes | none |  |
| `requestId` | `VARCHAR(26)` | yes | none |  |
| `buyerUserId` | `INT` | no | none |  |
| `buyerOrgId` | `VARCHAR(26)` | yes | none |  |
| `providerUserId` | `INT` | no | none |  |
| `providerOrgId` | `VARCHAR(26)` | yes | none |  |
| `status` | `ENUM('DRAFT','ISSUED','PENDING','PARTIALLY_PAID','PAID','OVERDUE','FAILED','REFUNDED','CANCELLED')` | no | `draft` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `draft`, `issued`, `pending`, `partially_paid`, `paid`, `overdue`, `failed`, `refunded`, `cancelled`. |
| `currency` | `VARCHAR(3)` | no | none |  |
| `subtotal` | `DECIMAL(18,4)` | no | none |  |
| `taxTotal` | `DECIMAL(18,4)` | no | none |  |
| `total` | `DECIMAL(18,4)` | no | none |  |
| `amountPaid` | `DECIMAL(18,4)` | no | `0` |  |
| `dueDate` | `TIMESTAMP` | yes | none |  |
| `issuedAt` | `TIMESTAMP` | yes | none |  |
| `notes` | `TEXT` | yes | none |  |
| `taxInvoiceBy` | `VARCHAR(20)` | no | `provider` | labbio issues no tax invoices itself: tax invoice is issued by the legally responsible party. |
| `taxRuleSnapshot` | `JSON` | yes | none |  |
| `externalRef` | `VARCHAR(120)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `invoices_invoiceNo_unique` (`invoiceNo`).

### `invoiceItems` (schema export `invoiceItems`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `invoiceId` | `VARCHAR(26)` | no | none |  |
| `description` | `VARCHAR(1000)` | no | none |  |
| `quantity` | `DECIMAL(18,4)` | no | none |  |
| `unitPrice` | `DECIMAL(18,4)` | no | none |  |
| `taxRatePct` | `DECIMAL(6,4)` | no | none |  |
| `lineTotal` | `DECIMAL(18,4)` | no | none |  |

### `payments` (schema export `payments`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `paymentNo` | `VARCHAR(32)` | no | none |  |
| `invoiceId` | `VARCHAR(26)` | no | none |  |
| `amount` | `DECIMAL(18,4)` | no | none |  |
| `currency` | `VARCHAR(3)` | no | none |  |
| `method` | `ENUM('BANK_TRANSFER','CASH','CHEQUE','ONLINE_PROVIDER')` | no | `bank_transfer` | Enum: `bank_transfer`, `cash`, `cheque`, `online_provider`. |
| `status` | `ENUM('REPORTED','PENDING_CONFIRMATION','CONFIRMED','FAILED','REFUNDED')` | no | `reported` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `reported`, `pending_confirmation`, `confirmed`, `failed`, `refunded`. |
| `reportedByUserId` | `INT` | no | none |  |
| `confirmedByUserId` | `INT` | yes | none |  |
| `reference` | `VARCHAR(120)` | yes | none |  |
| `note` | `VARCHAR(400)` | yes | none |  |
| `idempotencyKey` | `VARCHAR(80)` | yes | none |  |
| `paidAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `payments_paymentNo_unique` (`paymentNo`).

### `refunds` (schema export `refunds`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `paymentId` | `VARCHAR(26)` | no | none |  |
| `amount` | `DECIMAL(18,4)` | no | none |  |
| `reason` | `VARCHAR(400)` | no | none |  |
| `status` | `ENUM('PENDING','PROCESSED','REJECTED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `processed`, `rejected`. |
| `approvedByUserId` | `INT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Trust

### `reviews` (schema export `reviews`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `projectId` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `authorUserId` | `INT` | no | none |  |
| `targetUserId` | `INT` | no | none |  |
| `targetType` | `ENUM('PROVIDER','BUYER')` | no | none | Enum: `provider`, `buyer`. |
| `rating` | `INT` | no | none |  |
| `qualityRating` | `INT` | yes | none |  |
| `commitmentRating` | `INT` | yes | none |  |
| `priceRating` | `INT` | yes | none |  |
| `communicationRating` | `INT` | yes | none |  |
| `comment` | `TEXT` | yes | none |  |
| `status` | `ENUM('PUBLISHED','HIDDEN','FLAGGED','REMOVED')` | no | `published` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `published`, `hidden`, `flagged`, `removed`. |
| `moderationNote` | `VARCHAR(400)` | yes | none |  |
| `replyText` | `TEXT` | yes | none |  |
| `replyAt` | `TIMESTAMP` | yes | none |  |
| `editCount` | `INT` | no | `0` |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `conversations` (schema export `conversations`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | yes | none |  |
| `projectId` | `VARCHAR(26)` | yes | none |  |
| `quotationId` | `VARCHAR(26)` | yes | none |  |
| `type` | `ENUM('REQUEST','PROJECT','SUPPORT','DISPUTE')` | no | `request` | Enum: `request`, `project`, `support`, `dispute`. |
| `subject` | `VARCHAR(300)` | yes | none |  |
| `lastMessageAt` | `TIMESTAMP` | no | `` |  |
| `lastMessagePreview` | `VARCHAR(200)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `conversationMembers` (schema export `conversationMembers`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `conversationId` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `role` | `ENUM('BUYER','PROVIDER','SUPPORT')` | no | none | Enum: `buyer`, `provider`, `support`. |
| `lastReadAt` | `TIMESTAMP` | yes | none |  |
| `blocked` | `BOOLEAN` | no | `false` |  |

### `messages` (schema export `messages`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `conversationId` | `VARCHAR(26)` | no | none |  |
| `senderUserId` | `INT` | yes | none |  |
| `body` | `TEXT` | no | none |  |
| `messageType` | `ENUM('TEXT','ATTACHMENT','SYSTEM','CLARIFICATION')` | no | `text` | Enum: `text`, `attachment`, `system`, `clarification`. |
| `contactBlocked` | `BOOLEAN` | no | `false` |  |
| `blockReason` | `VARCHAR(200)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `notifications` (schema export `notifications`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `type` | `VARCHAR(60)` | no | none |  |
| `titleAr` | `VARCHAR(300)` | no | none |  |
| `titleEn` | `VARCHAR(300)` | no | none |  |
| `bodyAr` | `VARCHAR(600)` | yes | none |  |
| `bodyEn` | `VARCHAR(600)` | yes | none |  |
| `link` | `VARCHAR(300)` | yes | none |  |
| `priority` | `ENUM('LOW','NORMAL','HIGH','SECURITY')` | no | `normal` | Enum: `low`, `normal`, `high`, `security`. |
| `dedupeKey` | `VARCHAR(120)` | yes | none |  |
| `readAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `disputes` (schema export `disputes`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `disputeNo` | `VARCHAR(32)` | no | none |  |
| `requestId` | `VARCHAR(26)` | yes | none |  |
| `projectId` | `VARCHAR(26)` | yes | none |  |
| `contractId` | `VARCHAR(26)` | yes | none |  |
| `openedByUserId` | `INT` | no | none |  |
| `againstUserId` | `INT` | no | none |  |
| `reason` | `ENUM('NON_DELIVERY','QUALITY','SCOPE_DISPUTE','LATE','PAYMENT','OTHER')` | no | none | Enum: `non_delivery`, `quality`, `scope_dispute`, `late`, `payment`, `other`. |
| `description` | `TEXT` | no | none |  |
| `status` | `ENUM('OPEN','UNDER_REVIEW','AWAITING_RESPONSE','RESOLVED_BUYER','RESOLVED_PROVIDER','RESOLVED_SPLIT','CANCELLED','ESCALATED')` | no | `open` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `open`, `under_review`, `awaiting_response`, `resolved_buyer`, `resolved_provider`, `resolved_split`, `cancelled`, `escalated`. |
| `resolution` | `TEXT` | yes | none |  |
| `resolvedByUserId` | `INT` | yes | none |  |
| `resolvedAt` | `TIMESTAMP` | yes | none |  |
| `dueAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `disputes_disputeNo_unique` (`disputeNo`).

### `disputeEvidence` (schema export `disputeEvidence`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `disputeId` | `VARCHAR(26)` | no | none |  |
| `uploadedByUserId` | `INT` | no | none |  |
| `storageKey` | `VARCHAR(500)` | no | none |  |
| `displayName` | `VARCHAR(120)` | no | none | Random display name: never derived from the user's file name. |
| `mime` | `VARCHAR(120)` | no | none |  |
| `note` | `VARCHAR(400)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `supportTickets` (schema export `supportTickets`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `ticketNo` | `VARCHAR(32)` | no | none |  |
| `userId` | `INT` | no | none | Logical auth user reference (users.id). |
| `subject` | `VARCHAR(300)` | no | none |  |
| `requestId` | `VARCHAR(26)` | yes | none |  |
| `category` | `VARCHAR(60)` | yes | none |  |
| `status` | `ENUM('OPEN','IN_PROGRESS','PENDING_USER','RESOLVED','CLOSED')` | no | `open` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `open`, `in_progress`, `pending_user`, `resolved`, `closed`. |
| `priority` | `ENUM('LOW','NORMAL','HIGH','URGENT')` | no | `normal` | Enum: `low`, `normal`, `high`, `urgent`. |
| `assignedToUserId` | `INT` | yes | none |  |
| `slaDueAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `support_tickets_ticketNo_unique` (`ticketNo`).

### `moderationReports` (schema export `moderationReports`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `reporterUserId` | `INT` | no | none |  |
| `targetType` | `ENUM('MESSAGE','REVIEW','QUOTATION','REQUEST','ATTACHMENT','USER')` | no | none | Enum: `message`, `review`, `quotation`, `request`, `attachment`, `user`. |
| `targetId` | `VARCHAR(26)` | no | none |  |
| `reason` | `VARCHAR(120)` | no | none |  |
| `details` | `TEXT` | yes | none |  |
| `status` | `ENUM('OPEN','INVESTIGATING','ACTIONED','DISMISSED')` | no | `open` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `open`, `investigating`, `actioned`, `dismissed`. |
| `handledByUserId` | `INT` | yes | none |  |
| `resolution` | `VARCHAR(400)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |


## Platform

### `plans` (schema export `plans`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `key` | `VARCHAR(40)` | no | none |  |
| `nameAr` | `VARCHAR(120)` | no | none |  |
| `nameEn` | `VARCHAR(120)` | no | none |  |
| `price` | `DECIMAL(18,4)` | no | `0` |  |
| `currency` | `VARCHAR(3)` | no | `AED` |  |
| `interval` | `ENUM('MONTHLY','YEARLY','ONE_TIME')` | no | `monthly` | Enum: `monthly`, `yearly`, `one_time`. |
| `features` | `JSON` | yes | none |  |
| `isActive` | `BOOLEAN` | no | `false` |  |

Indexes / unique constraints: UNIQUE `plans_key_unique` (`key`).

### `subscriptions` (schema export `subscriptions`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `orgId` | `VARCHAR(26)` | yes | none |  |
| `userId` | `INT` | yes | none | Logical auth user reference (users.id). |
| `planId` | `VARCHAR(26)` | no | none |  |
| `status` | `ENUM('TRIALING','ACTIVE','PAST_DUE','CANCELLED')` | no | `trialing` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `trialing`, `active`, `past_due`, `cancelled`. |
| `startAt` | `TIMESTAMP` | no | none |  |
| `endAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `featureFlags` (schema export `featureFlags`)

Primary key: `key` (key).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `key` | `VARCHAR(60)` | no | none |  |
| `enabled` | `BOOLEAN` | no | `false` |  |
| `descriptionAr` | `VARCHAR(300)` | yes | none |  |
| `descriptionEn` | `VARCHAR(300)` | yes | none |  |
| `updatedByUserId` | `INT` | yes | none |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `taxRules` (schema export `taxRules`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `countryCode` | `VARCHAR(2)` | no | none |  |
| `nameAr` | `VARCHAR(120)` | no | none |  |
| `nameEn` | `VARCHAR(120)` | no | none |  |
| `rate` | `DECIMAL(6,4)` | no | none |  |
| `isInclusive` | `BOOLEAN` | no | `false` |  |
| `effectiveFrom` | `TIMESTAMP` | no | none |  |
| `effectiveTo` | `TIMESTAMP` | yes | none |  |
| `isActive` | `BOOLEAN` | no | `true` |  |

### `systemSettings` (schema export `systemSettings`)

Primary key: `key` (key).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `key` | `VARCHAR(60)` | no | none |  |
| `value` | `JSON` | no | none |  |
| `updatedByUserId` | `INT` | yes | none |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

### `auditLogs` (schema export `auditLogs`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `actorUserId` | `INT` | yes | none |  |
| `actorRole` | `VARCHAR(40)` | yes | none |  |
| `action` | `VARCHAR(80)` | no | none |  |
| `entityType` | `VARCHAR(40)` | no | none |  |
| `entityId` | `VARCHAR(60)` | yes | none |  |
| `reason` | `VARCHAR(500)` | yes | none |  |
| `before` | `JSON` | yes | none |  |
| `after` | `JSON` | yes | none |  |
| `requestId` | `VARCHAR(60)` | yes | none |  |
| `ip` | `VARCHAR(60)` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `identityReveals` (schema export `identityReveals`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `requestId` | `VARCHAR(26)` | no | none |  |
| `awardId` | `VARCHAR(26)` | yes | none |  |
| `revealedUserId` | `INT` | no | none |  |
| `revealedToUserId` | `INT` | no | none |  |
| `scope` | `VARCHAR(80)` | no | none |  |
| `revealedByUserId` | `INT` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `outboxEvents` (schema export `outboxEvents`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `type` | `VARCHAR(80)` | no | none |  |
| `aggregateType` | `VARCHAR(40)` | no | none |  |
| `aggregateId` | `VARCHAR(40)` | no | none |  |
| `payload` | `JSON` | no | none |  |
| `status` | `ENUM('PENDING','PROCESSING','DONE','FAILED')` | no | `pending` | `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. Enum: `pending`, `processing`, `done`, `failed`. |
| `attempts` | `INT` | no | `0` |  |
| `availableAt` | `TIMESTAMP` | no | `` |  |
| `lockedUntil` | `TIMESTAMP` | yes | none |  |
| `dedupeKey` | `VARCHAR(120)` | yes | none |  |
| `lastError` | `VARCHAR(500)` | yes | none |  |
| `processedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `integrationEvents` (schema export `integrationEvents`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `provider` | `VARCHAR(40)` | no | none |  |
| `eventType` | `VARCHAR(80)` | no | none |  |
| `externalId` | `VARCHAR(120)` | no | none |  |
| `payload` | `JSON` | yes | none |  |
| `signatureVerified` | `BOOLEAN` | no | `false` |  |
| `processedAt` | `TIMESTAMP` | yes | none |  |
| `createdAt` | `TIMESTAMP` | no | `` |  |

### `cmsPages` (schema export `cmsPages`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `slug` | `VARCHAR(120)` | no | none |  |
| `kind` | `ENUM('LEGAL','HELP','FAQ','PAGE','POLICY')` | no | `page` | Enum: `legal`, `help`, `faq`, `page`, `policy`. |
| `titleAr` | `VARCHAR(200)` | no | none |  |
| `titleEn` | `VARCHAR(200)` | no | none |  |
| `bodyAr` | `TEXT` | no | none |  |
| `bodyEn` | `TEXT` | no | none |  |
| `isPublished` | `BOOLEAN` | no | `true` |  |
| `needsLegalReview` | `BOOLEAN` | no | `true` | Legal drafts require professional review before launch. |
| `sortOrder` | `INT` | no | `0` |  |
| `updatedAt` | `TIMESTAMP` | no | `` |  |

Indexes / unique constraints: UNIQUE `cms_pages_slug_unique` (`slug`).

### `faqEntries` (schema export `faqEntries`)

Primary key: `id` (id).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `id` | `VARCHAR(26)` | no | none |  |
| `questionAr` | `VARCHAR(400)` | no | none |  |
| `questionEn` | `VARCHAR(400)` | no | none |  |
| `answerAr` | `TEXT` | no | none |  |
| `answerEn` | `TEXT` | no | none |  |
| `sortOrder` | `INT` | no | `0` |  |
| `isPublished` | `BOOLEAN` | no | `true` |  |

### `documentCounters` (schema export `documentCounters`)

Primary key: `key` (key).

| Column | SQL type | Nullable | SQL default | Enum values / notes |
|---|---|---|---|---|
| `key` | `VARCHAR(60)` | no | none |  |
| `value` | `INT` | no | `0` |  |

## Logical relationships and integrity

Relationships below are names from the schema, not enforced foreign keys. Child rows are application-managed; no automatic cascades exist. Every aggregate mutation that changes related rows should use a transaction; buyer/provider organization authorization is checked against explicit membership and capabilities. **Not verified:** a schema alone cannot establish that every historical orphan is prevented by every service path.

| Parent → child / related entities | Cardinality / meaning | Integrity responsibility |
|---|---|---|
| users → user_roles, user_settings, buyer_profiles, provider_profiles | One identity can hold multiple workspace roles and at most one profile per kind; provider userId unique | Natural-key uniqueness, service checks |
| users.phone; phone_otp_challenges.phone / userId → users | A verified mobile number belongs to at most one account; challenges store only an HMAC of the code and double as the SMS send log for rate limits | UNIQUE(users.phone), service checks |
| organizations → organization_members, branches, cost_centers | One organization has members and optional branches/cost centers; membership orgId/userId is not a tenant key by itself | Explicit org capability checks; member lookup and transaction checks |
| provider_profiles → provider_categories, service_areas, portfolio_items, verification_documents | Provider profile has specialties, service areas, portfolio and private documents | Profile ownership and app-level joins |
| countries → regions; regions → regions.parentId | Country contains regions; region parent supports hierarchy | Seeded data; no enforced FK |
| categories → categories.parentId, category_fields | Self-referencing category tree; category has fields | Unique slug/path; seeded tree; admin service validates references |
| service_requests → request_items, request_field_values, request_versions, request_invitations, attachments | Request aggregate, version history, lines, fields, invitations and files | Transactional save/publish; request owner or org capability |
| service_requests → quotations, auctions, awards, contracts, projects | One request can have multiple quotes/awards/projects; auction is unique per request | App-level invariants, quote uniqueness and award quote uniqueness |
| auctions → auction_extensions, bids, auction_withdrawals | One auction has timestamped extensions, bids and withdrawal requests | Auction FOR UPDATE lock; bid idempotency; server clock |
| quotations → quotation_versions, quotation_items | Immutable version snapshots plus current line items | Transactional draft/revise/submit and app-level checks |
| awards → award_items, contracts | Award records quantities/prices and creates a contract; contract per award | Award transaction checks active award uniqueness |
| contracts → projects | Awarded work becomes project(s); service creates projects from awards | Explicit service joins; contract signing gates |
| projects → milestones, change_orders, delivery_receipts | Progress, bilateral changes, delivery/service acceptance | Party membership; transitions; transactions |
| projects → invoices → invoice_items, payments → refunds | Financial records reference awarded parties and project/contract | Signed-contract gate; invoice cap; payment counterparty confirmation |
| projects → reviews | Each author may review each project once; target is provider or buyer | UNIQUE(projectId, authorUserId), completed-project gate |
| service_requests/projects → conversations → conversation_members/messages → attachments | Private discussions, support/dispute threads and attachments | Conversation membership checks; contact filtering |
| users → notifications; outbox_events → integration_events | In-app notifications and durable outbound event intent; delivery is not configured | Dedupe keys; worker retries; not a promise of external delivery |
| disputes → dispute_evidence | Party/staff evidence and resolution record | Party membership or staff visibility; audited outcomes |
| organizations → approval_policies → approval_requests → approval_decisions | Multi-step approval chain; policy references entityId generically | Step/role checks, optional preventSelfApproval, transactions |
| service_requests/contracts/projects → identity_reveals | Authorized reveal events to specific users | Only accepted awards expose parties; recorded reveal scope |
| users / staff actors → audit_logs | Actor, action, entity, reason and optional before/after JSON | Application audit helper; no exhaustive trigger-based guarantee |

**Important negative guarantees:** there are no FKs, CHECK constraints, triggers, full-text indexes, PSP charge tables, or password tables in this schema. integration_events, subscriptions, and outbox rows are storage types, not evidence of a configured payment/subscription provider. Categories can be flagged regulated; app logic must prevent contracting until review.

## Mermaid ER diagram (main entities)

Only ids and relation labels are included to keep the diagram valid and readable. Logical relationships are not FK constraints.

```mermaid
erDiagram
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    INT id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  [object Object] {
    VARCHAR(26) id PK
  }
  users ||--o{ organizations : "creates"
  organizations ||--o{ serviceRequests : "buyer_org"
  users ||--o{ serviceRequests : "buyer"
  categories ||--o{ serviceRequests : "classifies"
  serviceRequests ||--o{ quotations : "receives"
  serviceRequests ||--o| auctions : "runs"
  auctions ||--o{ bids : "receives"
  serviceRequests ||--o{ awards : "awards"
  quotations ||--o| awards : "selected"
  awards ||--o{ contracts : "forms"
  contracts ||--o{ projects : "executes"
  projects ||--o{ invoices : "billed_by"
  invoices ||--o{ payments : "paid_by"
  projects ||--o{ reviews : "reviewed"
  projects ||--o{ disputes : "disputed"
  serviceRequests ||--o{ conversations : "discussion"
  projects ||--o{ conversations : "discussion"
  conversations ||--o{ messages : "contains"
  users ||--o{ notifications : "receives"
  users ||--o{ outboxEvents : "no_direct_fk"
  users ||--o{ auditLogs : "acts"
```

<!-- generated:erd-appendix:start -->

## Tables added since the hand-written model (generated)

Generated from `drizzle/schema.ts` by `scripts/gen-erd-appendix.ts`: 61 table(s) the sections above do not describe yet. Column types are the database types; there are still no foreign keys.

### `account_number_aliases` (schema export `accountNumberAliases`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `oldNo` | varchar(32) PK | no | none |
| `entity` | varchar(32) | no | none |
| `entityId` | varchar(26) | no | none |
| `newNo` | varchar(16) | no | none |
| `createdAt` | timestamp | no | `sql` |

### `account_numbers` (schema export `accountNumbers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `no` | varchar(16) PK | no | none |
| `createdAt` | timestamp | no | `sql` |

### `ai_conversations` (schema export `aiConversations`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `ownerUserId` | int | no | none |
| `orgId` | varchar(26) | yes | none |
| `account` | varchar(40) | yes | none |
| `mode` | enum('buyer','provider','company','admin') | no | `buyer` |
| `title` | varchar(200) | yes | none |
| `status` | enum('active','archived') | no | `active` |
| `lastMessageAt` | timestamp | no | `sql` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `aic_owner_status`, `aic_org_status`.

### `ai_messages` (schema export `aiMessages`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `conversationId` | varchar(26) | no | none |
| `role` | enum('user','assistant') | no | none |
| `content` | text | no | none |
| `provider` | varchar(40) | yes | none |
| `model` | varchar(120) | yes | none |
| `promptVersion` | varchar(40) | no | none |
| `promptTokens` | int | yes | none |
| `completionTokens` | int | yes | none |
| `intent` | varchar(40) | yes | none |
| `answered` | boolean | no | `true` |
| `feedback` | enum('up','down') | yes | none |
| `resolvedAt` | timestamp | yes | none |
| `resolvedByUserId` | int | yes | none |
| `faqEntryId` | varchar(26) | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `aim_conversation_created`, `aim_review`.

### `approval_delegations` (schema export `approvalDelegations`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `fromUserId` | int | no | none |
| `toUserId` | int | no | none |
| `startsAt` | timestamp | no | none |
| `endsAt` | timestamp | no | none |
| `reason` | varchar(300) | yes | none |
| `createdByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `cancelledAt` | timestamp | yes | none |

Indexes: `ad_org`, `ad_from`.

### `building_members` (schema export `buildingMembers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `buildingId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `role` | enum('manager','resident') | no | `resident` |
| `unitLabel` | varchar(60) | yes | none |
| `status` | enum('active','left','removed') | no | `active` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `bm_one`.

Indexes: `bm_user`.

### `building_request_notes` (schema export `buildingRequestNotes`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `buildingId` | varchar(26) | no | none |
| `requestId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `body` | varchar(1000) | no | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `brn_request`.

### `buildings` (schema export `buildings`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `code` | varchar(16) | no | none |
| `name` | varchar(160) | no | none |
| `emirateCode` | varchar(8) | no | none |
| `area` | varchar(200) | yes | none |
| `communityName` | varchar(120) | yes | none |
| `managerUserId` | int | no | none |
| `status` | enum('active','closed') | no | `active` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `bld_manager`.

### `buyer_sites` (schema export `buyerSites`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `name` | varchar(120) | no | none |
| `kind` | varchar(30) | no | none |
| `emirateCode` | varchar(8) | yes | none |
| `city` | varchar(120) | yes | none |
| `area` | varchar(200) | yes | none |
| `addressLine` | varchar(300) | yes | none |
| `details` | json | yes | none |
| `isActive` | boolean | no | `true` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `bs_user`.

### `canned_replies` (schema export `cannedReplies`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `titleAr` | varchar(120) | no | none |
| `titleEn` | varchar(120) | no | none |
| `bodyAr` | text | no | none |
| `bodyEn` | text | no | none |
| `category` | varchar(40) | yes | none |
| `isActive` | boolean | no | `true` |
| `createdByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

### `category_groups` (schema export `categoryGroups`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `key` | varchar(40) | no | none |
| `nameAr` | varchar(200) | no | none |
| `nameEn` | varchar(200) | no | none |
| `icon` | varchar(60) | yes | none |
| `sortOrder` | int | no | `0` |
| `isActive` | boolean | no | `true` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `cg_key`.

### `category_migration_map` (schema export `categoryMigrationMap`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `oldCategoryId` | varchar(26) | no | none |
| `oldPath` | varchar(40) | no | none |
| `oldSlug` | varchar(160) | no | none |
| `oldLevel` | int | no | none |
| `oldNameAr` | varchar(200) | no | none |
| `oldNameEn` | varchar(200) | no | none |
| `newCategoryId` | varchar(26) | yes | none |
| `method` | enum('reused','merged','archived') | no | none |
| `moved` | json | yes | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `cmm_old`.

Indexes: `cmm_old_slug`, `cmm_new`.

### `category_suggestions` (schema export `categorySuggestions`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | yes | none |
| `text` | varchar(1000) | no | none |
| `suggestedCategoryId` | varchar(26) | yes | none |
| `proposedNameAr` | varchar(200) | yes | none |
| `proposedNameEn` | varchar(200) | yes | none |
| `proposedParentId` | varchar(26) | yes | none |
| `source` | enum('ai','rules') | no | `rules` |
| `status` | enum('pending','accepted','added','rejected') | no | `pending` |
| `resolvedCategoryId` | varchar(26) | yes | none |
| `reviewedBy` | int | yes | none |
| `reviewedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `cs_status`.

### `contract_signatures` (schema export `contractSignatures`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `contractId` | varchar(26) | no | none |
| `side` | enum('buyer','provider') | no | none |
| `signerUserId` | int | no | none |
| `typedName` | varchar(200) | no | none |
| `method` | enum('typed_electronic_acceptance') | no | `typed_electronic_acceptance` |
| `documentHash` | varchar(64) | no | none |
| `signedAt` | timestamp | no | `sql` |
| `ipAddress` | varchar(64) | yes | none |
| `userAgent` | varchar(500) | yes | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `cs_contract_side`.

Indexes: `cs_contract`.

### `email_templates` (schema export `emailTemplates`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `type` | varchar(60) | no | none |
| `subjectAr` | varchar(200) | yes | none |
| `subjectEn` | varchar(200) | yes | none |
| `introAr` | text | yes | none |
| `introEn` | text | yes | none |
| `buttonAr` | varchar(60) | yes | none |
| `buttonEn` | varchar(60) | yes | none |
| `footerAr` | varchar(400) | yes | none |
| `footerEn` | varchar(400) | yes | none |
| `isActive` | boolean | no | `true` |
| `updatedByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `email_templates_type`.

### `error_events` (schema export `errorEvents`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `fingerprint` | varchar(64) | no | none |
| `source` | enum('server','client') | no | none |
| `kind` | varchar(30) | no | none |
| `message` | varchar(1000) | no | none |
| `stack` | text | yes | none |
| `path` | varchar(300) | yes | none |
| `procedure` | varchar(120) | yes | none |
| `code` | varchar(60) | yes | none |
| `userAgent` | varchar(300) | yes | none |
| `release` | varchar(60) | yes | none |
| `lastUserId` | int | yes | none |
| `count` | int | no | `1` |
| `status` | enum('open','resolved','ignored') | no | `open` |
| `resolvedBy` | int | yes | none |
| `resolvedAt` | timestamp | yes | none |
| `firstSeenAt` | timestamp | no | `sql` |
| `lastSeenAt` | timestamp | no | `sql` |

Unique: `ee_fingerprint`.

Indexes: `ee_status`.

### `favorite_providers` (schema export `favoriteProviders`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `providerUserId` | int | no | none |
| `note` | varchar(300) | yes | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `fav_user_provider`.

### `final_offer_responses` (schema export `finalOfferResponses`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `roundId` | varchar(26) | no | none |
| `quotationId` | varchar(26) | no | none |
| `previousTotal` | decimal(18,4) | no | none |
| `finalTotal` | decimal(18,4) | no | none |
| `version` | int | no | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `forr_round_quote`.

### `final_offer_rounds` (schema export `finalOfferRounds`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `requestId` | varchar(26) | no | none |
| `roundNo` | int | no | none |
| `quotationIds` | json | no | none |
| `deadline` | timestamp | no | none |
| `message` | varchar(1000) | yes | none |
| `status` | enum('open','closed','cancelled') | no | `open` |
| `createdByUserId` | int | no | none |
| `closedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `for_req_round`.

Indexes: `for_status_deadline`.

### `hood_answers` (schema export `hoodAnswers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `questionId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `body` | varchar(1000) | no | none |
| `status` | enum('shown','removed') | no | `shown` |
| `createdAt` | timestamp | no | `sql` |

Indexes: `ha_question`.

### `hood_listings` (schema export `hoodListings`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `kind` | enum('sell','gift') | no | none |
| `section` | enum('furniture','appliances','ac','electronics','leftovers','kids','other') | no | none |
| `title` | varchar(120) | no | none |
| `description` | text | yes | none |
| `priceAed` | decimal(10,2) | yes | none |
| `itemCondition` | enum('new','good','used','needs_repair') | no | `used` |
| `photoKeys` | json | yes | none |
| `emirateCode` | varchar(8) | yes | none |
| `area` | varchar(200) | yes | none |
| `communityName` | varchar(120) | yes | none |
| `nearLat` | decimal(7,3) | yes | none |
| `nearLng` | decimal(7,3) | yes | none |
| `status` | enum('active','reserved','done','removed') | no | `active` |
| `removedReason` | varchar(200) | yes | none |
| `expiresAt` | timestamp | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `hl_live`, `hl_user`.

### `hood_questions` (schema export `hoodQuestions`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `body` | varchar(500) | no | none |
| `categoryId` | varchar(26) | yes | none |
| `emirateCode` | varchar(8) | yes | none |
| `area` | varchar(200) | yes | none |
| `communityName` | varchar(120) | yes | none |
| `nearLat` | decimal(7,3) | yes | none |
| `nearLng` | decimal(7,3) | yes | none |
| `status` | enum('open','closed','removed') | no | `open` |
| `removedReason` | varchar(200) | yes | none |
| `expiresAt` | timestamp | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `hq_live`, `hq_user`.

### `maintenance_plans` (schema export `maintenancePlans`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `projectId` | varchar(26) | no | none |
| `contractId` | varchar(26) | no | none |
| `startDate` | timestamp | no | none |
| `endDate` | timestamp | no | none |
| `termMonths` | int | no | none |
| `visitFrequency` | enum('monthly','quarterly','semiannual','annual') | no | none |
| `billingCycle` | enum('monthly','quarterly','semiannual','annual','upfront') | no | none |
| `responseHours` | int | no | none |
| `includedCallouts` | int | no | `0` |
| `scopeNote` | varchar(2000) | yes | none |
| `status` | enum('proposed','active','declined','ended','cancelled') | no | `proposed` |
| `decisionNote` | varchar(500) | yes | none |
| `proposedByUserId` | int | no | none |
| `decidedByUserId` | int | yes | none |
| `activatedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `mp_project`, `mp_status_end`.

### `maintenance_visits` (schema export `maintenanceVisits`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `planId` | varchar(26) | no | none |
| `seq` | int | no | none |
| `kind` | enum('planned','callout') | no | `planned` |
| `dueDate` | timestamp | no | none |
| `status` | enum('scheduled','done','confirmed','missed','cancelled') | no | `scheduled` |
| `request` | varchar(1000) | yes | none |
| `report` | text | yes | none |
| `doneAt` | timestamp | yes | none |
| `confirmedAt` | timestamp | yes | none |
| `buyerNote` | varchar(1000) | yes | none |
| `extraCharge` | boolean | no | `false` |
| `createdAt` | timestamp | no | `sql` |

Unique: `mv_plan_seq`.

Indexes: `mv_status_due`.

### `market_index_builds` (schema export `marketIndexBuilds`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `lockSlot` | varchar(8) | yes | none |
| `status` | enum('running','ok','failed') | no | none |
| `trigger` | enum('schedule','manual') | no | none |
| `triggeredByUserId` | int | yes | none |
| `startedAt` | timestamp | no | none |
| `finishedAt` | timestamp | yes | none |
| `durationMs` | int | yes | none |
| `linesRead` | int | no | `0` |
| `linesEligible` | int | no | `0` |
| `cellsBuilt` | int | no | `0` |
| `cellsPublished` | int | no | `0` |
| `detail` | json | yes | none |
| `error` | varchar(500) | yes | none |

Unique: `mib_lock`.

Indexes: `mib_started`.

### `market_index_cells` (schema export `marketIndexCells`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `buildId` | varchar(26) | no | none |
| `dataset` | enum('live','demo') | no | none |
| `cellKey` | varchar(191) | no | none |
| `series` | enum('offer','award','confirmed','list') | no | none |
| `categoryId` | varchar(26) | no | none |
| `kind` | enum('service','supply','rental','maintenance') | no | none |
| `basis` | enum('unit','lump','rental_period') | no | none |
| `unit` | varchar(24) | yes | none |
| `emirateCode` | varchar(8) | yes | none |
| `buyerType` | enum('all','individual','business') | no | none |
| `periodKind` | enum('month','quarter','year') | no | none |
| `period` | varchar(8) | no | none |
| `n` | int | no | none |
| `providers` | int | no | none |
| `buyers` | int | no | none |
| `topShare` | decimal(5,4) | no | none |
| `p05` | decimal(14,2) | yes | none |
| `p25` | decimal(14,2) | yes | none |
| `p50` | decimal(14,2) | yes | none |
| `p75` | decimal(14,2) | yes | none |
| `p95` | decimal(14,2) | yes | none |
| `trimmedMean` | decimal(14,2) | yes | none |
| `cv` | decimal(8,3) | yes | none |
| `confidence` | enum('high','medium','hidden') | no | none |
| `suppressedReason` | varchar(40) | yes | none |
| `builtAt` | timestamp | no | none |

Unique: `mic_cell`.

Indexes: `mic_cat`, `mic_conf`.

### `neighbourhood_campaigns` (schema export `neighbourhoodCampaigns`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `titleAr` | varchar(160) | no | none |
| `titleEn` | varchar(160) | no | none |
| `bodyAr` | text | yes | none |
| `bodyEn` | text | yes | none |
| `categoryId` | varchar(26) | yes | none |
| `emirates` | json | yes | none |
| `startsAt` | timestamp | no | none |
| `endsAt` | timestamp | no | none |
| `active` | boolean | no | `true` |
| `createdBy` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `nc_live`.

### `neighbourhood_offer_bookings` (schema export `neighbourhoodOfferBookings`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `offerId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `units` | int | no | none |
| `status` | enum('booked','cancelled','ordered') | no | `booked` |
| `requestId` | varchar(26) | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `nob_one`.

Indexes: `nob_user`.

### `neighbourhood_offers` (schema export `neighbourhoodOffers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `providerProfileId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `packageId` | varchar(26) | no | none |
| `emirateCode` | varchar(8) | no | none |
| `area` | varchar(200) | yes | none |
| `communityName` | varchar(120) | yes | none |
| `nearLat` | decimal(7,3) | yes | none |
| `nearLng` | decimal(7,3) | yes | none |
| `visitDate` | timestamp | no | none |
| `bookBy` | timestamp | no | none |
| `minHomes` | int | no | none |
| `maxHomes` | int | no | none |
| `discountPct` | decimal(5,2) | no | none |
| `notes` | text | yes | none |
| `status` | enum('open','cancelled') | no | `open` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `no_live`, `no_provider`.

### `opportunity_alerts` (schema export `opportunityAlerts`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `providerProfileId` | varchar(26) | no | none |
| `name` | varchar(120) | no | none |
| `categoryIds` | json | yes | none |
| `emirateCodes` | json | yes | none |
| `minBudget` | decimal(18,4) | yes | none |
| `isActive` | boolean | no | `true` |
| `hits` | int | no | `0` |
| `lastHitAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `oa_profile`.

### `org_api_keys` (schema export `orgApiKeys`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `name` | varchar(80) | no | none |
| `prefix` | varchar(16) | no | none |
| `keyHash` | varchar(64) | no | none |
| `createdByUserId` | int | no | none |
| `lastUsedAt` | timestamp | yes | none |
| `revokedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `oak_org`.

### `org_provider_exclusions` (schema export `orgProviderExclusions`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `providerProfileId` | varchar(26) | no | none |
| `reason` | varchar(300) | yes | none |
| `createdByUserId` | int | no | none |
| `removedAt` | timestamp | yes | none |
| `removedByUserId` | int | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `ope_org`, `ope_provider`.

### `org_webhooks` (schema export `orgWebhooks`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `url` | varchar(500) | no | none |
| `secret` | varchar(80) | no | none |
| `events` | json | no | none |
| `status` | enum('active','paused') | no | `active` |
| `createdByUserId` | int | no | none |
| `lastStatus` | varchar(40) | yes | none |
| `lastAt` | timestamp | yes | none |
| `failCount` | int | no | `0` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `owh_org`.

### `payment_stages` (schema export `paymentStages`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `projectId` | varchar(26) | no | none |
| `contractId` | varchar(26) | no | none |
| `seq` | int | no | none |
| `label` | varchar(120) | no | none |
| `pct` | decimal(5,2) | no | none |
| `amount` | decimal(18,4) | no | none |
| `trigger` | enum('signing','milestone','delivery','acceptance','date') | no | none |
| `milestoneId` | varchar(26) | yes | none |
| `dueDate` | timestamp | yes | none |
| `dueAt` | timestamp | yes | none |
| `status` | enum('active','cancelled') | no | `active` |
| `createdAt` | timestamp | no | `sql` |

Unique: `pay_stage_seq`.

Indexes: `pay_stage_project`.

### `phone_otp_challenges` (schema export `phoneOtpChallenges`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `phone` | varchar(20) | no | none |
| `channel` | enum('sms','email') | no | `sms` |
| `email` | varchar(320) | yes | none |
| `purpose` | enum('login','link') | no | none |
| `userId` | int | yes | none |
| `codeHash` | varchar(64) | no | none |
| `attempts` | int | no | `0` |
| `ipHash` | varchar(64) | yes | none |
| `sendStatus` | enum('pending','sent','failed') | no | `pending` |
| `expiresAt` | timestamp | no | none |
| `consumedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `poc_phone_created`, `poc_ip_created`, `poc_created`, `poc_email_created`.

### `platform_feedback` (schema export `platformFeedback`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `score` | int | yes | none |
| `comment` | varchar(1000) | yes | none |
| `accountKind` | varchar(20) | no | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `pf_user`, `pf_time`.

### `request_group_members` (schema export `requestGroupMembers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `requestId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `units` | int | no | none |
| `privateAddress` | json | yes | none |
| `note` | varchar(300) | yes | none |
| `status` | enum('joined','left') | no | `joined` |
| `projectId` | varchar(26) | yes | none |
| `joinedAt` | timestamp | no | `sql` |
| `leftAt` | timestamp | yes | none |

Unique: `rgm_request_user`.

Indexes: `rgm_user`.

### `request_questions` (schema export `requestQuestions`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `requestId` | varchar(26) | no | none |
| `askedByUserId` | int | no | none |
| `question` | varchar(1000) | no | none |
| `answer` | text | yes | none |
| `answeredByUserId` | int | yes | none |
| `answeredAt` | timestamp | yes | none |
| `status` | enum('open','answered','hidden') | no | `open` |
| `createdAt` | timestamp | no | `sql` |

Indexes: `rq_req_status`, `rq_asker`.

### `request_templates` (schema export `requestTemplates`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `name` | varchar(120) | no | none |
| `sourceRequestId` | varchar(26) | yes | none |
| `payload` | json | no | none |
| `createdByUserId` | int | no | none |
| `useCount` | int | no | `0` |
| `lastUsedAt` | timestamp | yes | none |
| `archivedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `rt_org`.

### `request_views` (schema export `requestViews`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `requestId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `firstViewedAt` | timestamp | no | `sql` |
| `lastViewedAt` | timestamp | no | `sql` |

Unique: `rv_req_provider`.

### `scheduled_broadcasts` (schema export `scheduledBroadcasts`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `payload` | json | no | none |
| `sendAt` | timestamp | no | none |
| `status` | varchar(12) | no | `scheduled` |
| `createdByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `sentAt` | timestamp | yes | none |
| `recipientCount` | int | yes | none |
| `note` | varchar(300) | yes | none |

Indexes: `scheduled_broadcasts_due`.

### `service_packages` (schema export `servicePackages`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `packageNo` | varchar(32) | no | none |
| `providerProfileId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `categoryId` | varchar(26) | no | none |
| `title` | varchar(200) | no | none |
| `description` | text | no | none |
| `includes` | text | yes | none |
| `price` | decimal(18,4) | no | none |
| `currency` | varchar(3) | no | `AED` |
| `unitLabel` | varchar(60) | yes | none |
| `maxUnits` | int | no | `1` |
| `durationDays` | int | yes | none |
| `warrantyMonths` | int | yes | none |
| `emirates` | json | yes | none |
| `status` | enum('active','paused','archived') | no | `active` |
| `ordersCount` | int | no | `0` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `sp_provider`, `sp_category`.

### `site_visit_slots` (schema export `siteVisitSlots`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `requestId` | varchar(26) | no | none |
| `startsAt` | timestamp | no | none |
| `endsAt` | timestamp | no | none |
| `status` | enum('open','booked','visited','missed','cancelled') | no | `open` |
| `providerUserId` | int | yes | none |
| `providerProfileId` | varchar(26) | yes | none |
| `bookedAt` | timestamp | yes | none |
| `reminderSentAt` | timestamp | yes | none |
| `outcomeAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `svs_request`, `svs_provider`.

### `staff_notes` (schema export `staffNotes`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `entityType` | varchar(20) | no | none |
| `entityId` | varchar(40) | no | none |
| `body` | text | no | none |
| `authorUserId` | int | no | none |
| `pinned` | boolean | no | `false` |
| `createdAt` | timestamp | no | `sql` |
| `removedAt` | timestamp | yes | none |
| `removedByUserId` | int | yes | none |

Indexes: `staff_notes_entity`.

### `staff_totp` (schema export `staffTotp`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `secretEnc` | varchar(200) | no | none |
| `enabledAt` | timestamp | yes | none |
| `lastStep` | bigint | yes | none |
| `recoveryHashes` | json | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `staff_totp_user`.

### `supplier_inventory` (schema export `supplierInventory`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `productId` | varchar(26) | no | none |
| `warehouseLabel` | varchar(120) | no | `Default` |
| `warehouseId` | varchar(26) | yes | none |
| `quantity` | decimal(18,4) | no | `0` |
| `reservedQuantity` | decimal(18,4) | no | `0` |
| `reorderPoint` | decimal(18,4) | no | `0` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `si_product_warehouse`.

Indexes: `si_org`, `si_product`.

### `supplier_price_tiers` (schema export `supplierPriceTiers`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `productId` | varchar(26) | no | none |
| `minQty` | decimal(18,4) | no | none |
| `unitPrice` | decimal(18,4) | no | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `spt_product_qty`.

Indexes: `spt_product`.

### `supplier_products` (schema export `supplierProducts`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `createdByUserId` | int | no | none |
| `sku` | varchar(80) | yes | none |
| `name` | varchar(240) | no | none |
| `description` | text | yes | none |
| `categoryId` | varchar(26) | yes | none |
| `kind` | enum('product','service') | no | `product` |
| `status` | enum('draft','active','archived') | no | `draft` |
| `unit` | varchar(32) | no | `unit` |
| `currency` | varchar(3) | no | `AED` |
| `minOrderQty` | decimal(18,4) | no | `1` |
| `leadTimeDays` | int | yes | none |
| `warrantyMonths` | int | yes | none |
| `price` | decimal(18,4) | yes | none |
| `taxRatePct` | decimal(6,4) | yes | none |
| `brand` | varchar(120) | yes | none |
| `barcode` | varchar(64) | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `sp_org`, `sp_org_status`, `sp_org_sku`.

### `supplier_returns` (schema export `supplierReturns`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `returnNo` | varchar(32) | no | none |
| `orgId` | varchar(26) | no | none |
| `projectId` | varchar(26) | no | none |
| `buyerUserId` | int | no | none |
| `buyerOrgId` | varchar(26) | yes | none |
| `items` | json | no | none |
| `reason` | varchar(500) | no | none |
| `status` | enum('requested','approved','rejected','received','closed') | no | `requested` |
| `amount` | decimal(18,4) | no | `0` |
| `currency` | varchar(3) | no | `AED` |
| `restockWarehouseId` | varchar(26) | yes | none |
| `decisionNote` | varchar(500) | yes | none |
| `requestedByUserId` | int | no | none |
| `decidedByUserId` | int | yes | none |
| `decidedAt` | timestamp | yes | none |
| `receivedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `sr_org_status`, `sr_project`.

### `supplier_stock_movements` (schema export `supplierStockMovements`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `productId` | varchar(26) | no | none |
| `inventoryId` | varchar(26) | no | none |
| `warehouseId` | varchar(26) | yes | none |
| `type` | enum('receipt','adjustment','transfer_in','transfer_out','reservation','release','shipment','return') | no | none |
| `quantityDelta` | decimal(18,4) | no | `0` |
| `reservedDelta` | decimal(18,4) | no | `0` |
| `balanceAfter` | decimal(18,4) | no | none |
| `reason` | varchar(300) | yes | none |
| `refType` | varchar(40) | yes | none |
| `refId` | varchar(26) | yes | none |
| `userId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |

Indexes: `ssm_org_created`, `ssm_product`, `ssm_ref`.

### `supplier_warehouses` (schema export `supplierWarehouses`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `orgId` | varchar(26) | no | none |
| `branchId` | varchar(26) | yes | none |
| `code` | varchar(40) | no | none |
| `name` | varchar(160) | no | none |
| `emirateCode` | varchar(8) | yes | none |
| `city` | varchar(100) | yes | none |
| `address` | varchar(500) | yes | none |
| `isActive` | boolean | no | `true` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `sw_org_code`.

Indexes: `sw_org`.

### `tender_addenda` (schema export `tenderAddenda`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderId` | varchar(26) | no | none |
| `requestId` | varchar(26) | no | none |
| `seq` | int | no | none |
| `title` | varchar(300) | no | none |
| `body` | text | no | none |
| `previousDeadline` | timestamp | yes | none |
| `newDeadline` | timestamp | yes | none |
| `issuedByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `tad_tender_seq`.

### `tender_addendum_acks` (schema export `tenderAddendumAcks`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `addendumId` | varchar(26) | no | none |
| `tenderId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `ackedAt` | timestamp | no | `sql` |

Unique: `tak_addendum_provider`.

Indexes: `tak_tender_provider`.

### `tender_applications` (schema export `tenderApplications`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderId` | varchar(26) | no | none |
| `requestId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `providerProfileId` | varchar(26) | no | none |
| `status` | enum('submitted','approved','rejected','withdrawn') | no | `submitted` |
| `answers` | json | yes | none |
| `documents` | json | yes | none |
| `coiConflict` | boolean | no | `false` |
| `coiNote` | varchar(1000) | yes | none |
| `decidedByUserId` | int | yes | none |
| `decidedAt` | timestamp | yes | none |
| `decisionNote` | varchar(1000) | yes | none |
| `autoApproved` | boolean | no | `false` |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `tap_tender_provider`.

Indexes: `tap_req_status`.

### `tender_bid_bonds` (schema export `tenderBidBonds`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderId` | varchar(26) | no | none |
| `providerUserId` | int | no | none |
| `amount` | decimal(18,4) | no | none |
| `currency` | varchar(3) | no | `AED` |
| `bankName` | varchar(200) | no | none |
| `guaranteeNo` | varchar(100) | no | none |
| `expiresAt` | timestamp | no | none |
| `attachmentId` | varchar(26) | yes | none |
| `status` | enum('submitted','accepted','rejected','released') | no | `submitted` |
| `reviewNote` | varchar(600) | yes | none |
| `reviewedByUserId` | int | yes | none |
| `reviewedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `tbb_tender_provider`.

### `tender_committee` (schema export `tenderCommittee`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderId` | varchar(26) | no | none |
| `userId` | int | no | none |
| `role` | enum('chair','member','observer') | no | `member` |
| `coiStatus` | enum('pending','none','conflict') | no | `pending` |
| `coiNote` | varchar(1000) | yes | none |
| `coiDeclaredAt` | timestamp | yes | none |
| `addedByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |

Unique: `tcm_tender_user`.

### `tender_evaluations` (schema export `tenderEvaluations`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderId` | varchar(26) | no | none |
| `quotationId` | varchar(26) | no | none |
| `evaluatorUserId` | int | no | none |
| `scores` | json | no | none |
| `comment` | varchar(2000) | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `tev_quote_evaluator`.

Indexes: `tev_tender`.

### `tenders` (schema export `tenders`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `tenderNo` | varchar(32) | yes | none |
| `requestId` | varchar(26) | no | none |
| `orgId` | varchar(26) | no | none |
| `participation` | enum('prequal','open','invite') | no | `prequal` |
| `requirements` | json | yes | none |
| `prequalDeadline` | timestamp | yes | none |
| `twoEnvelope` | boolean | no | `false` |
| `technicalPassScore` | int | no | `70` |
| `technicalCriteria` | json | yes | none |
| `priceWeight` | int | no | `40` |
| `committeeEnabled` | boolean | no | `false` |
| `coiRequired` | boolean | no | `true` |
| `addendaEnabled` | boolean | no | `true` |
| `bidBondRequired` | boolean | no | `false` |
| `bidBondAmount` | decimal(18,4) | yes | none |
| `bidBondValidityDays` | int | yes | none |
| `technicalResults` | json | yes | none |
| `technicalClosedAt` | timestamp | yes | none |
| `technicalClosedByUserId` | int | yes | none |
| `cancelledAt` | timestamp | yes | none |
| `cancelReason` | varchar(600) | yes | none |
| `retenderOfRequestId` | varchar(26) | yes | none |
| `createdByUserId` | int | no | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Unique: `tnd_request`.

Indexes: `tnd_org`.

### `terms_acceptances` (schema export `termsAcceptances`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `slug` | varchar(120) | no | none |
| `version` | int | no | none |
| `ipMasked` | varchar(64) | yes | none |
| `acceptedAt` | timestamp | no | `sql` |

Unique: `ta_user_slug_version`.

### `user_sessions` (schema export `userSessions`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `userId` | int | no | none |
| `method` | varchar(20) | no | none |
| `userAgent` | varchar(300) | yes | none |
| `ipMasked` | varchar(64) | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `lastSeenAt` | timestamp | no | `sql` |
| `expiresAt` | timestamp | no | none |
| `revokedAt` | timestamp | yes | none |
| `revokedReason` | varchar(30) | yes | none |
| `reauthAt` | timestamp | yes | none |
| `totpAt` | timestamp | yes | none |

Indexes: `us_user`.

### `warranty_claims` (schema export `warrantyClaims`)

| Column | Type | Nullable | Default |
|---|---|---|---|
| `id` | varchar(26) PK | no | none |
| `claimNo` | varchar(32) | no | none |
| `projectId` | varchar(26) | no | none |
| `openedByUserId` | int | no | none |
| `description` | text | no | none |
| `status` | enum('open','accepted','fixed','closed','declined') | no | `open` |
| `providerNote` | text | yes | none |
| `visitAt` | timestamp | yes | none |
| `respondedAt` | timestamp | yes | none |
| `fixedAt` | timestamp | yes | none |
| `closedAt` | timestamp | yes | none |
| `createdAt` | timestamp | no | `sql` |
| `updatedAt` | timestamp | no | `sql` |

Indexes: `wc_project`.

## Transaction-chain links checked on data (generated)

These links are kept by the code (no foreign keys). `pnpm integrity:check` proves each one on a database without writing to it, together with party and paid-amount checks.

| Child column | Parent table |
|---|---|
| `quotations.requestId` | `service_requests` |
| `awards.requestId` | `service_requests` |
| `awards.quotationId` | `quotations` |
| `contracts.requestId` | `service_requests` |
| `contracts.awardId` | `awards` |
| `projects.requestId` | `service_requests` |
| `projects.awardId` | `awards` |
| `projects.contractId` | `contracts` |
| `milestones.projectId` | `projects` |
| `change_orders.projectId` | `projects` |
| `delivery_receipts.projectId` | `projects` |
| `payment_stages.projectId` | `projects` |
| `payment_stages.contractId` | `contracts` |
| `payment_stages.milestoneId` | `milestones` |
| `invoices.projectId` | `projects` |
| `invoices.contractId` | `contracts` |
| `invoices.requestId` | `service_requests` |
| `invoices.creditForInvoiceId` | `invoices` |
| `invoices.paymentStageId` | `payment_stages` |
| `payments.invoiceId` | `invoices` |
| `refunds.paymentId` | `payments` |
| `disputes.requestId` | `service_requests` |
| `disputes.projectId` | `projects` |
| `disputes.contractId` | `contracts` |
| `warranty_claims.projectId` | `projects` |
| `reviews.projectId` | `projects` |
| `reviews.requestId` | `service_requests` |

<!-- generated:erd-appendix:end -->
