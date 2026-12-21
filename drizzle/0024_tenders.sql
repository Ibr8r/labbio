CREATE TABLE `tender_addenda` (
	`id` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`seq` int NOT NULL,
	`title` varchar(300) NOT NULL,
	`body` text NOT NULL,
	`previousDeadline` timestamp,
	`newDeadline` timestamp,
	`issuedByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tender_addenda_id` PRIMARY KEY(`id`),
	CONSTRAINT `tad_tender_seq` UNIQUE(`tenderId`,`seq`)
);
--> statement-breakpoint
CREATE TABLE `tender_addendum_acks` (
	`id` varchar(26) NOT NULL,
	`addendumId` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`ackedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tender_addendum_acks_id` PRIMARY KEY(`id`),
	CONSTRAINT `tak_addendum_provider` UNIQUE(`addendumId`,`providerUserId`)
);
--> statement-breakpoint
CREATE TABLE `tender_applications` (
	`id` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`status` enum('submitted','approved','rejected','withdrawn') NOT NULL DEFAULT 'submitted',
	`answers` json,
	`documents` json,
	`coiConflict` boolean NOT NULL DEFAULT false,
	`coiNote` varchar(1000),
	`decidedByUserId` int,
	`decidedAt` timestamp,
	`decisionNote` varchar(1000),
	`autoApproved` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tender_applications_id` PRIMARY KEY(`id`),
	CONSTRAINT `tap_tender_provider` UNIQUE(`tenderId`,`providerUserId`)
);
--> statement-breakpoint
CREATE TABLE `tender_bid_bonds` (
	`id` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`bankName` varchar(200) NOT NULL,
	`guaranteeNo` varchar(100) NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`attachmentId` varchar(26),
	`status` enum('submitted','accepted','rejected','released') NOT NULL DEFAULT 'submitted',
	`reviewNote` varchar(600),
	`reviewedByUserId` int,
	`reviewedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tender_bid_bonds_id` PRIMARY KEY(`id`),
	CONSTRAINT `tbb_tender_provider` UNIQUE(`tenderId`,`providerUserId`)
);
--> statement-breakpoint
CREATE TABLE `tender_committee` (
	`id` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`role` enum('chair','member','observer') NOT NULL DEFAULT 'member',
	`coiStatus` enum('pending','none','conflict') NOT NULL DEFAULT 'pending',
	`coiNote` varchar(1000),
	`coiDeclaredAt` timestamp,
	`addedByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tender_committee_id` PRIMARY KEY(`id`),
	CONSTRAINT `tcm_tender_user` UNIQUE(`tenderId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `tender_evaluations` (
	`id` varchar(26) NOT NULL,
	`tenderId` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`evaluatorUserId` int NOT NULL,
	`scores` json NOT NULL,
	`comment` varchar(2000),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tender_evaluations_id` PRIMARY KEY(`id`),
	CONSTRAINT `tev_quote_evaluator` UNIQUE(`quotationId`,`evaluatorUserId`)
);
--> statement-breakpoint
CREATE TABLE `tenders` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`participation` enum('prequal','open','invite') NOT NULL DEFAULT 'prequal',
	`requirements` json,
	`prequalDeadline` timestamp,
	`twoEnvelope` boolean NOT NULL DEFAULT false,
	`technicalPassScore` int NOT NULL DEFAULT 70,
	`technicalCriteria` json,
	`priceWeight` int NOT NULL DEFAULT 40,
	`committeeEnabled` boolean NOT NULL DEFAULT false,
	`coiRequired` boolean NOT NULL DEFAULT true,
	`addendaEnabled` boolean NOT NULL DEFAULT true,
	`bidBondRequired` boolean NOT NULL DEFAULT false,
	`bidBondAmount` decimal(18,4),
	`bidBondValidityDays` int,
	`technicalResults` json,
	`technicalClosedAt` timestamp,
	`technicalClosedByUserId` int,
	`cancelledAt` timestamp,
	`cancelReason` varchar(600),
	`retenderOfRequestId` varchar(26),
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tenders_id` PRIMARY KEY(`id`),
	CONSTRAINT `tnd_request` UNIQUE(`requestId`)
);
--> statement-breakpoint
CREATE INDEX `tak_tender_provider` ON `tender_addendum_acks` (`tenderId`,`providerUserId`);--> statement-breakpoint
CREATE INDEX `tap_req_status` ON `tender_applications` (`requestId`,`status`);--> statement-breakpoint
CREATE INDEX `tev_tender` ON `tender_evaluations` (`tenderId`);--> statement-breakpoint
CREATE INDEX `tnd_org` ON `tenders` (`orgId`);