CREATE TABLE `org_api_keys` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`name` varchar(80) NOT NULL,
	`prefix` varchar(16) NOT NULL,
	`keyHash` varchar(64) NOT NULL,
	`createdByUserId` int NOT NULL,
	`lastUsedAt` timestamp,
	`revokedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `org_api_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `org_api_keys_keyHash_unique` UNIQUE(`keyHash`)
);
--> statement-breakpoint
CREATE TABLE `org_webhooks` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`url` varchar(500) NOT NULL,
	`secret` varchar(80) NOT NULL,
	`events` json NOT NULL,
	`status` enum('active','paused') NOT NULL DEFAULT 'active',
	`createdByUserId` int NOT NULL,
	`lastStatus` varchar(40),
	`lastAt` timestamp,
	`failCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `org_webhooks_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `oak_org` ON `org_api_keys` (`orgId`);--> statement-breakpoint
CREATE INDEX `owh_org` ON `org_webhooks` (`orgId`);