CREATE TABLE `approval_delegations` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`fromUserId` int NOT NULL,
	`toUserId` int NOT NULL,
	`startsAt` timestamp NOT NULL,
	`endsAt` timestamp NOT NULL,
	`reason` varchar(300),
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`cancelledAt` timestamp,
	CONSTRAINT `approval_delegations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `opportunity_alerts` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`name` varchar(120) NOT NULL,
	`categoryIds` json,
	`emirateCodes` json,
	`minBudget` decimal(18,4),
	`isActive` boolean NOT NULL DEFAULT true,
	`hits` int NOT NULL DEFAULT 0,
	`lastHitAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `opportunity_alerts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `approval_decisions` ADD `onBehalfOfUserId` int;--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD `alertsOnly` boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `ad_org` ON `approval_delegations` (`orgId`,`toUserId`);--> statement-breakpoint
CREATE INDEX `ad_from` ON `approval_delegations` (`orgId`,`fromUserId`);--> statement-breakpoint
CREATE INDEX `oa_profile` ON `opportunity_alerts` (`providerProfileId`,`isActive`);