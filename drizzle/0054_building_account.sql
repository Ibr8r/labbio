CREATE TABLE `building_members` (
	`id` varchar(26) NOT NULL,
	`buildingId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`role` enum('manager','resident') NOT NULL DEFAULT 'resident',
	`unitLabel` varchar(60),
	`status` enum('active','left','removed') NOT NULL DEFAULT 'active',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `building_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `bm_one` UNIQUE(`buildingId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `building_request_notes` (
	`id` varchar(26) NOT NULL,
	`buildingId` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`body` varchar(1000) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `building_request_notes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `buildings` (
	`id` varchar(26) NOT NULL,
	`code` varchar(16) NOT NULL,
	`name` varchar(160) NOT NULL,
	`emirateCode` varchar(8) NOT NULL,
	`area` varchar(200),
	`communityName` varchar(120),
	`managerUserId` int NOT NULL,
	`status` enum('active','closed') NOT NULL DEFAULT 'active',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `buildings_id` PRIMARY KEY(`id`),
	CONSTRAINT `buildings_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
ALTER TABLE `service_requests` ADD `buildingId` varchar(26);--> statement-breakpoint
CREATE INDEX `bm_user` ON `building_members` (`userId`,`status`);--> statement-breakpoint
CREATE INDEX `brn_request` ON `building_request_notes` (`buildingId`,`requestId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `bld_manager` ON `buildings` (`managerUserId`);--> statement-breakpoint
CREATE INDEX `sr_building` ON `service_requests` (`buildingId`);