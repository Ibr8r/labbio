CREATE TABLE `approval_decisions` (
	`id` varchar(26) NOT NULL,
	`approvalRequestId` varchar(26) NOT NULL,
	`step` int NOT NULL,
	`approverUserId` int NOT NULL,
	`decision` enum('approved','rejected') NOT NULL,
	`comment` text,
	`decidedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `approval_decisions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `approval_policies` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`name` varchar(200) NOT NULL,
	`entityType` enum('service_request','purchase_order','change_order','award') NOT NULL,
	`isActive` boolean NOT NULL DEFAULT true,
	`minAmount` decimal(18,4),
	`maxAmount` decimal(18,4),
	`steps` json NOT NULL,
	`preventSelfApproval` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `approval_policies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `approval_requests` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`entityType` enum('service_request','purchase_order','change_order','award') NOT NULL,
	`entityId` varchar(26) NOT NULL,
	`policyId` varchar(26),
	`status` enum('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
	`requestedByUserId` int NOT NULL,
	`currentStep` int NOT NULL DEFAULT 1,
	`amount` decimal(18,4),
	`note` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`decidedAt` timestamp,
	CONSTRAINT `approval_requests_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` varchar(26) NOT NULL,
	`ownerUserId` int NOT NULL,
	`requestId` varchar(26),
	`quotationId` varchar(26),
	`messageId` varchar(26),
	`disputeId` varchar(26),
	`context` enum('request','quotation','message','verification','dispute','delivery','portfolio') NOT NULL,
	`storageKey` varchar(500) NOT NULL,
	`displayName` varchar(200) NOT NULL,
	`mime` varchar(120) NOT NULL,
	`size` int NOT NULL,
	`sha256` varchar(64),
	`scanStatus` enum('pending','clean','quarantined','rejected') NOT NULL DEFAULT 'pending',
	`scanNote` varchar(400),
	`visibility` enum('participants','buyer_only','owner_only','support') NOT NULL DEFAULT 'participants',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `attachments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `auction_extensions` (
	`id` varchar(26) NOT NULL,
	`auctionId` varchar(26) NOT NULL,
	`previousEndAt` timestamp NOT NULL,
	`newEndAt` timestamp NOT NULL,
	`triggeredByBidId` varchar(26),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `auction_extensions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `auction_withdrawals` (
	`id` varchar(26) NOT NULL,
	`bidId` varchar(26) NOT NULL,
	`auctionId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`reason` varchar(500) NOT NULL,
	`status` enum('requested','approved','rejected') NOT NULL DEFAULT 'requested',
	`reviewedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `auction_withdrawals_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `auctions` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`status` enum('scheduled','running','closed','cancelled') NOT NULL DEFAULT 'scheduled',
	`startAt` timestamp NOT NULL,
	`endAt` timestamp NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`decrementType` enum('amount','percent') NOT NULL DEFAULT 'amount',
	`decrementValue` decimal(18,4) NOT NULL,
	`minBid` decimal(18,4),
	`maxBid` decimal(18,4),
	`antiSnipeEnabled` boolean NOT NULL DEFAULT true,
	`antiSnipeWindowSec` int NOT NULL DEFAULT 120,
	`antiSnipeExtendSec` int NOT NULL DEFAULT 120,
	`maxExtensions` int NOT NULL DEFAULT 5,
	`extensionsUsed` int NOT NULL DEFAULT 0,
	`showBestPrice` boolean NOT NULL DEFAULT true,
	`rulesText` text,
	`version` int NOT NULL DEFAULT 1,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `auctions_id` PRIMARY KEY(`id`),
	CONSTRAINT `auctions_requestId_unique` UNIQUE(`requestId`)
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` varchar(26) NOT NULL,
	`actorUserId` int,
	`actorRole` varchar(40),
	`action` varchar(80) NOT NULL,
	`entityType` varchar(40) NOT NULL,
	`entityId` varchar(60),
	`reason` varchar(500),
	`before` json,
	`after` json,
	`requestId` varchar(60),
	`ip` varchar(60),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `award_items` (
	`id` varchar(26) NOT NULL,
	`awardId` varchar(26) NOT NULL,
	`requestItemId` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`quantity` decimal(18,4) NOT NULL,
	`unitPrice` decimal(18,4) NOT NULL,
	`lineTotal` decimal(18,4) NOT NULL,
	CONSTRAINT `award_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `awards` (
	`id` varchar(26) NOT NULL,
	`awardNo` varchar(32) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`amount` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`status` enum('active','cancelled') NOT NULL DEFAULT 'active',
	`reason` varchar(500),
	`decidedByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `awards_id` PRIMARY KEY(`id`),
	CONSTRAINT `awards_awardNo_unique` UNIQUE(`awardNo`),
	CONSTRAINT `aw_quote` UNIQUE(`quotationId`)
);
--> statement-breakpoint
CREATE TABLE `bids` (
	`id` varchar(26) NOT NULL,
	`auctionId` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`seq` int NOT NULL,
	`status` enum('active','withdrawn','invalid') NOT NULL DEFAULT 'active',
	`idempotencyKey` varchar(80) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `bids_id` PRIMARY KEY(`id`),
	CONSTRAINT `bid_idem` UNIQUE(`auctionId`,`idempotencyKey`)
);
--> statement-breakpoint
CREATE TABLE `branches` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`name` varchar(200) NOT NULL,
	`emirateCode` varchar(8),
	`city` varchar(100),
	`address` varchar(500),
	`phone` varchar(40),
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `branches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `buyer_profiles` (
	`userId` int NOT NULL,
	`fullName` varchar(200),
	`phone` varchar(40),
	`defaultEmirate` varchar(8),
	`defaultArea` varchar(120),
	`onboardedAt` timestamp,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `buyer_profiles_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` varchar(26) NOT NULL,
	`parentId` varchar(26),
	`level` int NOT NULL,
	`path` varchar(40) NOT NULL,
	`slug` varchar(160) NOT NULL,
	`nameAr` varchar(200) NOT NULL,
	`nameEn` varchar(200) NOT NULL,
	`descriptionAr` text,
	`descriptionEn` text,
	`icon` varchar(60),
	`imageKey` varchar(500),
	`aliases` json,
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`requiresLicense` boolean NOT NULL DEFAULT false,
	`isRegulated` boolean NOT NULL DEFAULT false,
	`regulatedReason` varchar(300),
	`countryAvailability` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `cat_slug` UNIQUE(`slug`),
	CONSTRAINT `cat_path` UNIQUE(`path`)
);
--> statement-breakpoint
CREATE TABLE `category_fields` (
	`id` varchar(26) NOT NULL,
	`categoryId` varchar(26) NOT NULL,
	`key` varchar(60) NOT NULL,
	`type` enum('text','number','unit','date','select','multiselect','file','location','boolean') NOT NULL,
	`labelAr` varchar(200) NOT NULL,
	`labelEn` varchar(200) NOT NULL,
	`required` boolean NOT NULL DEFAULT false,
	`options` json,
	`validation` json,
	`conditional` json,
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	CONSTRAINT `category_fields_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `change_orders` (
	`id` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`changeNo` int NOT NULL,
	`description` text NOT NULL,
	`priceDelta` decimal(18,4) NOT NULL DEFAULT '0',
	`timeDeltaDays` int NOT NULL DEFAULT 0,
	`status` enum('pending','buyer_approved','provider_approved','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
	`requestedByUserId` int NOT NULL,
	`buyerApprovedAt` timestamp,
	`providerApprovedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `change_orders_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cms_pages` (
	`id` varchar(26) NOT NULL,
	`slug` varchar(120) NOT NULL,
	`kind` enum('legal','help','faq','page','policy') NOT NULL DEFAULT 'page',
	`titleAr` varchar(200) NOT NULL,
	`titleEn` varchar(200) NOT NULL,
	`bodyAr` text NOT NULL,
	`bodyEn` text NOT NULL,
	`isPublished` boolean NOT NULL DEFAULT true,
	`needsLegalReview` boolean NOT NULL DEFAULT true,
	`sortOrder` int NOT NULL DEFAULT 0,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `cms_pages_id` PRIMARY KEY(`id`),
	CONSTRAINT `cms_pages_slug_unique` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `contracts` (
	`id` varchar(26) NOT NULL,
	`contractNo` varchar(32) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`awardId` varchar(26) NOT NULL,
	`type` enum('service_contract','purchase_order','lpo','rental_agreement') NOT NULL DEFAULT 'service_contract',
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`providerUserId` int NOT NULL,
	`providerOrgId` varchar(26),
	`status` enum('draft','issued','signed_buyer','signed_provider','active','completed','cancelled','disputed') NOT NULL DEFAULT 'issued',
	`snapshot` json NOT NULL,
	`total` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`version` int NOT NULL DEFAULT 1,
	`issuedAt` timestamp NOT NULL DEFAULT (now()),
	`buyerSignedAt` timestamp,
	`buyerSignedBy` int,
	`providerSignedAt` timestamp,
	`providerSignedBy` int,
	`identityRevealedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `contracts_id` PRIMARY KEY(`id`),
	CONSTRAINT `contracts_contractNo_unique` UNIQUE(`contractNo`)
);
--> statement-breakpoint
CREATE TABLE `conversation_members` (
	`id` varchar(26) NOT NULL,
	`conversationId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`role` enum('buyer','provider','support') NOT NULL,
	`lastReadAt` timestamp,
	`blocked` boolean NOT NULL DEFAULT false,
	CONSTRAINT `conversation_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `cm_unique` UNIQUE(`conversationId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26),
	`projectId` varchar(26),
	`quotationId` varchar(26),
	`type` enum('request','project','support','dispute') NOT NULL DEFAULT 'request',
	`subject` varchar(300),
	`lastMessageAt` timestamp NOT NULL DEFAULT (now()),
	`lastMessagePreview` varchar(200),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `conversations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cost_centers` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`branchId` varchar(26),
	`code` varchar(40) NOT NULL,
	`name` varchar(200) NOT NULL,
	`budgetAmount` decimal(18,4),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `cost_centers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `countries` (
	`code` varchar(2) NOT NULL,
	`nameAr` varchar(100) NOT NULL,
	`nameEn` varchar(100) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`timezone` varchar(64) NOT NULL,
	`isActive` boolean NOT NULL DEFAULT false,
	`settings` json,
	CONSTRAINT `countries_code` PRIMARY KEY(`code`)
);
--> statement-breakpoint
CREATE TABLE `delivery_receipts` (
	`id` varchar(26) NOT NULL,
	`receiptNo` varchar(32) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`type` enum('service_receipt','delivery_note','partial_delivery') NOT NULL DEFAULT 'service_receipt',
	`items` json,
	`notes` text,
	`status` enum('draft','submitted','accepted','rejected') NOT NULL DEFAULT 'submitted',
	`submittedByUserId` int NOT NULL,
	`acceptedByUserId` int,
	`acceptedAt` timestamp,
	`rejectionReason` varchar(400),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `delivery_receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `delivery_receipts_receiptNo_unique` UNIQUE(`receiptNo`)
);
--> statement-breakpoint
CREATE TABLE `dispute_evidence` (
	`id` varchar(26) NOT NULL,
	`disputeId` varchar(26) NOT NULL,
	`uploadedByUserId` int NOT NULL,
	`storageKey` varchar(500) NOT NULL,
	`displayName` varchar(120) NOT NULL,
	`mime` varchar(120) NOT NULL,
	`note` varchar(400),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `dispute_evidence_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `disputes` (
	`id` varchar(26) NOT NULL,
	`disputeNo` varchar(32) NOT NULL,
	`requestId` varchar(26),
	`projectId` varchar(26),
	`contractId` varchar(26),
	`openedByUserId` int NOT NULL,
	`againstUserId` int NOT NULL,
	`reason` enum('non_delivery','quality','scope_dispute','late','payment','other') NOT NULL,
	`description` text NOT NULL,
	`status` enum('open','under_review','awaiting_response','resolved_buyer','resolved_provider','resolved_split','cancelled','escalated') NOT NULL DEFAULT 'open',
	`resolution` text,
	`resolvedByUserId` int,
	`resolvedAt` timestamp,
	`dueAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `disputes_id` PRIMARY KEY(`id`),
	CONSTRAINT `disputes_disputeNo_unique` UNIQUE(`disputeNo`)
);
--> statement-breakpoint
CREATE TABLE `document_counters` (
	`key` varchar(60) NOT NULL,
	`value` int NOT NULL DEFAULT 0,
	CONSTRAINT `document_counters_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `faq_entries` (
	`id` varchar(26) NOT NULL,
	`questionAr` varchar(400) NOT NULL,
	`questionEn` varchar(400) NOT NULL,
	`answerAr` text NOT NULL,
	`answerEn` text NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`isPublished` boolean NOT NULL DEFAULT true,
	CONSTRAINT `faq_entries_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `feature_flags` (
	`key` varchar(60) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`descriptionAr` varchar(300),
	`descriptionEn` varchar(300),
	`updatedByUserId` int,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `feature_flags_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `identity_reveals` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`awardId` varchar(26),
	`revealedUserId` int NOT NULL,
	`revealedToUserId` int NOT NULL,
	`scope` varchar(80) NOT NULL,
	`revealedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `identity_reveals_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `integration_events` (
	`id` varchar(26) NOT NULL,
	`provider` varchar(40) NOT NULL,
	`eventType` varchar(80) NOT NULL,
	`externalId` varchar(120) NOT NULL,
	`payload` json,
	`signatureVerified` boolean NOT NULL DEFAULT false,
	`processedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `integration_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `ie_unique` UNIQUE(`provider`,`externalId`)
);
--> statement-breakpoint
CREATE TABLE `invoice_items` (
	`id` varchar(26) NOT NULL,
	`invoiceId` varchar(26) NOT NULL,
	`description` varchar(1000) NOT NULL,
	`quantity` decimal(18,4) NOT NULL,
	`unitPrice` decimal(18,4) NOT NULL,
	`taxRatePct` decimal(6,4) NOT NULL,
	`lineTotal` decimal(18,4) NOT NULL,
	CONSTRAINT `invoice_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` varchar(26) NOT NULL,
	`invoiceNo` varchar(32) NOT NULL,
	`type` enum('invoice','payment_claim','receipt','credit_note') NOT NULL DEFAULT 'invoice',
	`projectId` varchar(26),
	`contractId` varchar(26),
	`requestId` varchar(26),
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`providerUserId` int NOT NULL,
	`status` enum('draft','issued','pending','partially_paid','paid','overdue','failed','refunded','cancelled') NOT NULL DEFAULT 'draft',
	`currency` varchar(3) NOT NULL,
	`subtotal` decimal(18,4) NOT NULL,
	`taxTotal` decimal(18,4) NOT NULL,
	`total` decimal(18,4) NOT NULL,
	`amountPaid` decimal(18,4) NOT NULL DEFAULT '0',
	`dueDate` timestamp,
	`issuedAt` timestamp,
	`notes` text,
	`taxInvoiceBy` varchar(20) NOT NULL DEFAULT 'provider',
	`taxRuleSnapshot` json,
	`externalRef` varchar(120),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `invoices_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoices_invoiceNo_unique` UNIQUE(`invoiceNo`)
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` varchar(26) NOT NULL,
	`conversationId` varchar(26) NOT NULL,
	`senderUserId` int,
	`body` text NOT NULL,
	`messageType` enum('text','attachment','system','clarification') NOT NULL DEFAULT 'text',
	`contactBlocked` boolean NOT NULL DEFAULT false,
	`blockReason` varchar(200),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `milestones` (
	`id` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`title` varchar(300) NOT NULL,
	`dueDate` timestamp,
	`status` enum('pending','in_progress','completed','accepted','rejected') NOT NULL DEFAULT 'pending',
	`amount` decimal(18,4),
	`completedAt` timestamp,
	`acceptedAt` timestamp,
	`notes` text,
	`sortOrder` int NOT NULL DEFAULT 0,
	CONSTRAINT `milestones_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `moderation_reports` (
	`id` varchar(26) NOT NULL,
	`reporterUserId` int NOT NULL,
	`targetType` enum('message','review','quotation','request','attachment','user') NOT NULL,
	`targetId` varchar(26) NOT NULL,
	`reason` varchar(120) NOT NULL,
	`details` text,
	`status` enum('open','investigating','actioned','dismissed') NOT NULL DEFAULT 'open',
	`handledByUserId` int,
	`resolution` varchar(400),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `moderation_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`type` varchar(60) NOT NULL,
	`titleAr` varchar(300) NOT NULL,
	`titleEn` varchar(300) NOT NULL,
	`bodyAr` varchar(600),
	`bodyEn` varchar(600),
	`link` varchar(300),
	`priority` enum('low','normal','high','security') NOT NULL DEFAULT 'normal',
	`dedupeKey` varchar(120),
	`readAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `notifications_id` PRIMARY KEY(`id`),
	CONSTRAINT `nt_dedupe` UNIQUE(`userId`,`dedupeKey`)
);
--> statement-breakpoint
CREATE TABLE `organization_members` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`userId` int,
	`email` varchar(320),
	`orgRole` enum('owner','manager','procurement','project_manager','finance','approver','employee','reader') NOT NULL,
	`status` enum('invited','active','removed') NOT NULL,
	`invitedByUserId` int,
	`inviteTokenHash` varchar(128),
	`inviteExpiresAt` timestamp,
	`acceptedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `organization_members_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` varchar(26) NOT NULL,
	`name` varchar(200) NOT NULL,
	`legalName` varchar(300),
	`type` enum('buyer_company','provider_company','supplier') NOT NULL,
	`countryCode` varchar(2) NOT NULL DEFAULT 'AE',
	`emirateCode` varchar(8),
	`taxRegNo` varchar(40),
	`email` varchar(320),
	`phone` varchar(40),
	`website` varchar(300),
	`logoKey` varchar(500),
	`status` enum('active','suspended') NOT NULL DEFAULT 'active',
	`verificationStatus` enum('not_submitted','pending','needs_information','verified','rejected','suspended','expired') NOT NULL DEFAULT 'not_submitted',
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `organizations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `outbox_events` (
	`id` varchar(26) NOT NULL,
	`type` varchar(80) NOT NULL,
	`aggregateType` varchar(40) NOT NULL,
	`aggregateId` varchar(40) NOT NULL,
	`payload` json NOT NULL,
	`status` enum('pending','processing','done','failed') NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`availableAt` timestamp NOT NULL DEFAULT (now()),
	`lockedUntil` timestamp,
	`dedupeKey` varchar(120),
	`lastError` varchar(500),
	`processedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `outbox_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `ob_dedupe` UNIQUE(`dedupeKey`)
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` varchar(26) NOT NULL,
	`paymentNo` varchar(32) NOT NULL,
	`invoiceId` varchar(26) NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`method` enum('bank_transfer','cash','cheque','online_provider') NOT NULL DEFAULT 'bank_transfer',
	`status` enum('reported','pending_confirmation','confirmed','failed','refunded') NOT NULL DEFAULT 'reported',
	`reportedByUserId` int NOT NULL,
	`confirmedByUserId` int,
	`reference` varchar(120),
	`note` varchar(400),
	`idempotencyKey` varchar(80),
	`paidAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `payments_paymentNo_unique` UNIQUE(`paymentNo`),
	CONSTRAINT `pay_idem` UNIQUE(`idempotencyKey`)
);
--> statement-breakpoint
CREATE TABLE `plans` (
	`id` varchar(26) NOT NULL,
	`key` varchar(40) NOT NULL,
	`nameAr` varchar(120) NOT NULL,
	`nameEn` varchar(120) NOT NULL,
	`price` decimal(18,4) NOT NULL DEFAULT '0',
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`interval` enum('monthly','yearly','one_time') NOT NULL DEFAULT 'monthly',
	`features` json,
	`isActive` boolean NOT NULL DEFAULT false,
	CONSTRAINT `plans_id` PRIMARY KEY(`id`),
	CONSTRAINT `plans_key_unique` UNIQUE(`key`)
);
--> statement-breakpoint
CREATE TABLE `portfolio_items` (
	`id` varchar(26) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`title` varchar(200) NOT NULL,
	`description` text,
	`imageKey` varchar(500),
	`anonymizedSummary` varchar(500),
	`consentConfirmed` boolean NOT NULL DEFAULT false,
	`status` enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `portfolio_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` varchar(26) NOT NULL,
	`projectNo` varchar(32) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`awardId` varchar(26) NOT NULL,
	`contractId` varchar(26) NOT NULL,
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`providerUserId` int NOT NULL,
	`providerOrgId` varchar(26),
	`title` varchar(300) NOT NULL,
	`status` enum('awaiting_confirmation','scheduled','in_progress','awaiting_acceptance','completed','cancelled','disputed') NOT NULL DEFAULT 'awaiting_confirmation',
	`scopeSnapshot` json,
	`priceSnapshot` json,
	`startDate` timestamp,
	`endDate` timestamp,
	`rentalReturnDate` timestamp,
	`progress` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `projects_id` PRIMARY KEY(`id`),
	CONSTRAINT `projects_projectNo_unique` UNIQUE(`projectNo`)
);
--> statement-breakpoint
CREATE TABLE `provider_categories` (
	`id` varchar(26) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`categoryId` varchar(26) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `provider_categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `pc_unique` UNIQUE(`providerProfileId`,`categoryId`)
);
--> statement-breakpoint
CREATE TABLE `provider_profiles` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`displayName` varchar(200) NOT NULL,
	`legalName` varchar(300),
	`businessType` enum('independent','company','supplier') NOT NULL,
	`orgId` varchar(26),
	`licenseNo` varchar(60),
	`licenseAuthority` varchar(120),
	`experienceYears` int NOT NULL DEFAULT 0,
	`bio` text,
	`headline` varchar(300),
	`businessHours` json,
	`capacityNote` varchar(300),
	`verificationStatus` enum('not_submitted','pending','needs_information','verified','rejected','suspended','expired') NOT NULL DEFAULT 'not_submitted',
	`verificationExpiresAt` timestamp,
	`verificationNote` text,
	`status` enum('active','suspended') NOT NULL DEFAULT 'active',
	`ratingSum` int NOT NULL DEFAULT 0,
	`reviewCount` int NOT NULL DEFAULT 0,
	`completedCount` int NOT NULL DEFAULT 0,
	`quotesSubmitted` int NOT NULL DEFAULT 0,
	`quotesWon` int NOT NULL DEFAULT 0,
	`responseMinutesSum` bigint NOT NULL DEFAULT 0,
	`responseCount` int NOT NULL DEFAULT 0,
	`onboardedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `provider_profiles_id` PRIMARY KEY(`id`),
	CONSTRAINT `provider_profiles_userId_unique` UNIQUE(`userId`)
);
--> statement-breakpoint
CREATE TABLE `quotation_items` (
	`id` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`requestItemId` varchar(26),
	`description` varchar(1000) NOT NULL,
	`quantity` decimal(18,4) NOT NULL,
	`unit` varchar(40),
	`unitPrice` decimal(18,4) NOT NULL,
	`discountPct` decimal(6,4) NOT NULL DEFAULT '0',
	`taxRatePct` decimal(6,4) NOT NULL DEFAULT '0',
	`lineNet` decimal(18,4) NOT NULL,
	`taxAmount` decimal(18,4) NOT NULL,
	`lineTotal` decimal(18,4) NOT NULL,
	`isAlternative` boolean NOT NULL DEFAULT false,
	`sortOrder` int NOT NULL DEFAULT 0,
	CONSTRAINT `quotation_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `quotation_versions` (
	`id` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`version` int NOT NULL,
	`snapshot` json NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `quotation_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `qv_unique` UNIQUE(`quotationId`,`version`)
);
--> statement-breakpoint
CREATE TABLE `quotations` (
	`id` varchar(26) NOT NULL,
	`quoteNo` varchar(32) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`providerOrgId` varchar(26),
	`alias` varchar(4) NOT NULL,
	`version` int NOT NULL DEFAULT 1,
	`status` enum('draft','submitted','revised','withdrawn','shortlisted','accepted','rejected','expired') NOT NULL DEFAULT 'draft',
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`pricingModel` enum('fixed','hourly','daily','monthly','unit_price','unit_rental') NOT NULL DEFAULT 'fixed',
	`subtotal` decimal(18,4) NOT NULL DEFAULT '0',
	`discountTotal` decimal(18,4) NOT NULL DEFAULT '0',
	`transportFee` decimal(18,4) NOT NULL DEFAULT '0',
	`installationFee` decimal(18,4) NOT NULL DEFAULT '0',
	`taxTotal` decimal(18,4) NOT NULL DEFAULT '0',
	`taxInclusive` boolean NOT NULL DEFAULT false,
	`grandTotal` decimal(18,4) NOT NULL DEFAULT '0',
	`timelineDays` int,
	`warrantyMonths` int,
	`validUntil` timestamp,
	`paymentTerms` varchar(400),
	`inclusions` text,
	`exclusions` text,
	`alternatives` text,
	`notes` text,
	`taxSnapshot` json,
	`submittedAt` timestamp,
	`decidedAt` timestamp,
	`decisionReason` varchar(500),
	`withdrawnReason` varchar(500),
	`shortlisted` boolean NOT NULL DEFAULT false,
	`needsReconfirmation` boolean NOT NULL DEFAULT false,
	`forRequestVersion` int NOT NULL,
	`currentVersionId` varchar(26),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `quotations_id` PRIMARY KEY(`id`),
	CONSTRAINT `quotations_quoteNo_unique` UNIQUE(`quoteNo`),
	CONSTRAINT `qt_req_provider` UNIQUE(`requestId`,`providerUserId`)
);
--> statement-breakpoint
CREATE TABLE `refunds` (
	`id` varchar(26) NOT NULL,
	`paymentId` varchar(26) NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`reason` varchar(400) NOT NULL,
	`status` enum('pending','processed','rejected') NOT NULL DEFAULT 'pending',
	`approvedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `refunds_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `regions` (
	`id` varchar(26) NOT NULL,
	`countryCode` varchar(2) NOT NULL,
	`code` varchar(16) NOT NULL,
	`nameAr` varchar(100) NOT NULL,
	`nameEn` varchar(100) NOT NULL,
	`parentId` varchar(26),
	`kind` enum('emirate','city','area') NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	CONSTRAINT `regions_id` PRIMARY KEY(`id`),
	CONSTRAINT `rg_code` UNIQUE(`countryCode`,`code`)
);
--> statement-breakpoint
CREATE TABLE `request_field_values` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`fieldId` varchar(26) NOT NULL,
	`value` json,
	CONSTRAINT `request_field_values_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_invitations` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`invitedByUserId` int NOT NULL,
	`status` enum('sent','accepted','declined') NOT NULL DEFAULT 'sent',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `request_invitations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_items` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`itemNo` int NOT NULL,
	`description` varchar(1000) NOT NULL,
	`specs` text,
	`quantity` decimal(18,4) NOT NULL DEFAULT '1',
	`unit` varchar(40),
	`deliveryDate` timestamp,
	`alternativesAllowed` boolean NOT NULL DEFAULT false,
	`isMandatory` boolean NOT NULL DEFAULT true,
	`awardedQuantity` decimal(18,4) NOT NULL DEFAULT '0',
	`rentalPeriodValue` int,
	`rentalPeriodUnit` varchar(16),
	`sortOrder` int NOT NULL DEFAULT 0,
	CONSTRAINT `request_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_versions` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`version` int NOT NULL,
	`snapshot` json NOT NULL,
	`changedByUserId` int NOT NULL,
	`changeSummary` varchar(500),
	`isMaterial` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `request_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `rv_unique` UNIQUE(`requestId`,`version`)
);
--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`authorUserId` int NOT NULL,
	`targetUserId` int NOT NULL,
	`targetType` enum('provider','buyer') NOT NULL,
	`rating` int NOT NULL,
	`qualityRating` int,
	`commitmentRating` int,
	`priceRating` int,
	`communicationRating` int,
	`comment` text,
	`status` enum('published','hidden','flagged','removed') NOT NULL DEFAULT 'published',
	`moderationNote` varchar(400),
	`replyText` text,
	`replyAt` timestamp,
	`editCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `reviews_id` PRIMARY KEY(`id`),
	CONSTRAINT `rv_once` UNIQUE(`projectId`,`authorUserId`)
);
--> statement-breakpoint
CREATE TABLE `saved_searches` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`name` varchar(120) NOT NULL,
	`filters` json NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `saved_searches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `service_areas` (
	`id` varchar(26) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`emirateCode` varchar(8) NOT NULL,
	`city` varchar(100),
	CONSTRAINT `service_areas_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `service_requests` (
	`id` varchar(26) NOT NULL,
	`requestNo` varchar(32) NOT NULL,
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`branchId` varchar(26),
	`costCenterId` varchar(26),
	`title` varchar(300) NOT NULL,
	`description` text,
	`categoryId` varchar(26),
	`requestType` enum('service','recurring','supply','rental','multiphase','tender','rfi','rfq','rfp') NOT NULL DEFAULT 'service',
	`competitionMode` enum('rfq','auction','sealed') NOT NULL DEFAULT 'rfq',
	`status` enum('draft','pending_approval','published','closed','awarded','partially_awarded','no_award','in_progress','completed','cancelled','expired','disputed') NOT NULL DEFAULT 'draft',
	`version` int NOT NULL DEFAULT 1,
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`budget` decimal(18,4),
	`budgetVisible` boolean NOT NULL DEFAULT false,
	`emirateCode` varchar(8),
	`city` varchar(120),
	`area` varchar(200),
	`privateAddress` json,
	`executionMode` enum('onsite','remote','hybrid') NOT NULL DEFAULT 'onsite',
	`urgency` enum('low','normal','high') NOT NULL DEFAULT 'normal',
	`startDate` timestamp,
	`quotesDeadline` timestamp NOT NULL,
	`warrantyMonths` int,
	`paymentTerms` varchar(400),
	`siteVisitRequired` boolean NOT NULL DEFAULT false,
	`visitWindow` varchar(200),
	`evaluationCriteria` json,
	`allowPartialAward` boolean NOT NULL DEFAULT false,
	`visibility` enum('public','invited','approved_suppliers') NOT NULL DEFAULT 'public',
	`contactName` varchar(200),
	`contactPhone` varchar(40),
	`contactEmail` varchar(320),
	`searchText` text,
	`createdByUserId` int NOT NULL,
	`publishedAt` timestamp,
	`closedAt` timestamp,
	`cancelledReason` varchar(400),
	`sourceTemplateId` varchar(26),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `service_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `service_requests_requestNo_unique` UNIQUE(`requestNo`)
);
--> statement-breakpoint
CREATE TABLE `site_visits` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`proposedAt` timestamp NOT NULL,
	`status` enum('requested','approved','declined','completed','cancelled') NOT NULL DEFAULT 'requested',
	`decidedByUserId` int,
	`note` varchar(400),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `site_visits_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26),
	`userId` int,
	`planId` varchar(26) NOT NULL,
	`status` enum('trialing','active','past_due','cancelled') NOT NULL DEFAULT 'trialing',
	`startAt` timestamp NOT NULL,
	`endAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `subscriptions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `support_tickets` (
	`id` varchar(26) NOT NULL,
	`ticketNo` varchar(32) NOT NULL,
	`userId` int NOT NULL,
	`subject` varchar(300) NOT NULL,
	`requestId` varchar(26),
	`category` varchar(60),
	`status` enum('open','in_progress','pending_user','resolved','closed') NOT NULL DEFAULT 'open',
	`priority` enum('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
	`assignedToUserId` int,
	`slaDueAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `support_tickets_id` PRIMARY KEY(`id`),
	CONSTRAINT `support_tickets_ticketNo_unique` UNIQUE(`ticketNo`)
);
--> statement-breakpoint
CREATE TABLE `system_settings` (
	`key` varchar(60) NOT NULL,
	`value` json NOT NULL,
	`updatedByUserId` int,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `system_settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `tax_rules` (
	`id` varchar(26) NOT NULL,
	`countryCode` varchar(2) NOT NULL,
	`nameAr` varchar(120) NOT NULL,
	`nameEn` varchar(120) NOT NULL,
	`rate` decimal(6,4) NOT NULL,
	`isInclusive` boolean NOT NULL DEFAULT false,
	`effectiveFrom` timestamp NOT NULL,
	`effectiveTo` timestamp,
	`isActive` boolean NOT NULL DEFAULT true,
	CONSTRAINT `tax_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `user_roles` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`role` enum('buyer_individual','company_employee','provider_individual','provider_company','supplier','support','supervisor','super_admin') NOT NULL,
	`orgId` varchar(26),
	`status` enum('active','suspended') NOT NULL DEFAULT 'active',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `user_roles_id` PRIMARY KEY(`id`),
	CONSTRAINT `ur_user_role_org` UNIQUE(`userId`,`role`,`orgId`)
);
--> statement-breakpoint
CREATE TABLE `user_settings` (
	`userId` int NOT NULL,
	`locale` enum('ar','en') NOT NULL DEFAULT 'ar',
	`theme` varchar(16) NOT NULL DEFAULT 'light',
	`activeWorkspace` varchar(32) NOT NULL DEFAULT 'buyer',
	`notifPrefs` json,
	`quietHours` json,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `user_settings_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `verification_documents` (
	`id` varchar(26) NOT NULL,
	`ownerUserId` int NOT NULL,
	`providerProfileId` varchar(26),
	`orgId` varchar(26),
	`type` enum('trade_license','identity','insurance','certification','other') NOT NULL,
	`storageKey` varchar(500) NOT NULL,
	`displayName` varchar(120) NOT NULL,
	`mime` varchar(120) NOT NULL,
	`size` int NOT NULL,
	`sha256` varchar(64),
	`expiresAt` timestamp,
	`status` enum('pending','approved','rejected','expired','quarantined') NOT NULL DEFAULT 'pending',
	`reviewedByUserId` int,
	`reviewedAt` timestamp,
	`reviewNote` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `verification_documents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `users` ADD `status` enum('active','suspended','closed') DEFAULT 'active' NOT NULL;--> statement-breakpoint
CREATE INDEX `au_status_end` ON `auctions` (`status`,`endAt`);--> statement-breakpoint
CREATE INDEX `al_entity` ON `audit_logs` (`entityType`,`entityId`);--> statement-breakpoint
CREATE INDEX `al_actor` ON `audit_logs` (`actorUserId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `aw_req` ON `awards` (`requestId`,`status`);--> statement-breakpoint
CREATE INDEX `bid_provider` ON `bids` (`auctionId`,`providerUserId`,`status`);--> statement-breakpoint
CREATE INDEX `cat_parent` ON `categories` (`parentId`);--> statement-breakpoint
CREATE INDEX `cat_level` ON `categories` (`level`);--> statement-breakpoint
CREATE INDEX `nt_user` ON `notifications` (`userId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `om_org` ON `organization_members` (`orgId`);--> statement-breakpoint
CREATE INDEX `om_user` ON `organization_members` (`userId`);--> statement-breakpoint
CREATE INDEX `ob_poll` ON `outbox_events` (`status`,`availableAt`);--> statement-breakpoint
CREATE INDEX `qt_req` ON `quotations` (`requestId`,`status`);--> statement-breakpoint
CREATE INDEX `qt_provider` ON `quotations` (`providerUserId`,`status`);--> statement-breakpoint
CREATE INDEX `rv_target` ON `reviews` (`targetUserId`,`status`);--> statement-breakpoint
CREATE INDEX `sr_buyer` ON `service_requests` (`buyerUserId`,`status`);--> statement-breakpoint
CREATE INDEX `sr_org` ON `service_requests` (`buyerOrgId`,`status`);--> statement-breakpoint
CREATE INDEX `sr_status_deadline` ON `service_requests` (`status`,`quotesDeadline`);--> statement-breakpoint
CREATE INDEX `sr_category` ON `service_requests` (`categoryId`);