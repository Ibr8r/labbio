CREATE TABLE `request_templates` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`name` varchar(120) NOT NULL,
	`sourceRequestId` varchar(26),
	`payload` json NOT NULL,
	`createdByUserId` int NOT NULL,
	`useCount` int NOT NULL DEFAULT 0,
	`lastUsedAt` timestamp,
	`archivedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `request_templates_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `quotations` ADD `extensionRequestedAt` timestamp;--> statement-breakpoint
ALTER TABLE `quotations` ADD `extensionRequestedBy` int;--> statement-breakpoint
CREATE INDEX `rt_org` ON `request_templates` (`orgId`,`archivedAt`);