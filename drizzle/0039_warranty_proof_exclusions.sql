CREATE TABLE `org_provider_exclusions` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`reason` varchar(300),
	`createdByUserId` int NOT NULL,
	`removedAt` timestamp,
	`removedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `org_provider_exclusions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `warranty_claims` (
	`id` varchar(26) NOT NULL,
	`claimNo` varchar(32) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`openedByUserId` int NOT NULL,
	`description` text NOT NULL,
	`status` enum('open','accepted','fixed','closed','declined') NOT NULL DEFAULT 'open',
	`providerNote` text,
	`visitAt` timestamp,
	`respondedAt` timestamp,
	`fixedAt` timestamp,
	`closedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `warranty_claims_id` PRIMARY KEY(`id`),
	CONSTRAINT `warranty_claims_claimNo_unique` UNIQUE(`claimNo`)
);
--> statement-breakpoint
ALTER TABLE `attachments` ADD `projectId` varchar(26);--> statement-breakpoint
ALTER TABLE `attachments` ADD `milestoneId` varchar(26);--> statement-breakpoint
ALTER TABLE `attachments` ADD `warrantyClaimId` varchar(26);--> statement-breakpoint
ALTER TABLE `projects` ADD `warrantyMonths` int;--> statement-breakpoint
ALTER TABLE `projects` ADD `warrantyEndsAt` timestamp;--> statement-breakpoint
CREATE INDEX `ope_org` ON `org_provider_exclusions` (`orgId`,`removedAt`);--> statement-breakpoint
CREATE INDEX `ope_provider` ON `org_provider_exclusions` (`providerProfileId`,`removedAt`);--> statement-breakpoint
CREATE INDEX `wc_project` ON `warranty_claims` (`projectId`,`status`);--> statement-breakpoint
CREATE INDEX `att_project` ON `attachments` (`projectId`);