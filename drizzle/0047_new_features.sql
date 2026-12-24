CREATE TABLE `buyer_sites` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`name` varchar(120) NOT NULL,
	`kind` varchar(30) NOT NULL,
	`emirateCode` varchar(8),
	`city` varchar(120),
	`area` varchar(200),
	`addressLine` varchar(300),
	`details` json,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `buyer_sites_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_group_members` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`units` int NOT NULL,
	`privateAddress` json,
	`note` varchar(300),
	`status` enum('joined','left') NOT NULL DEFAULT 'joined',
	`projectId` varchar(26),
	`joinedAt` timestamp NOT NULL DEFAULT (now()),
	`leftAt` timestamp,
	CONSTRAINT `request_group_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `rgm_request_user` UNIQUE(`requestId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `service_packages` (
	`id` varchar(26) NOT NULL,
	`packageNo` varchar(32) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`categoryId` varchar(26) NOT NULL,
	`title` varchar(200) NOT NULL,
	`description` text NOT NULL,
	`includes` text,
	`price` decimal(18,4) NOT NULL,
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`unitLabel` varchar(60),
	`maxUnits` int NOT NULL DEFAULT 1,
	`durationDays` int,
	`warrantyMonths` int,
	`emirates` json,
	`status` enum('active','paused','archived') NOT NULL DEFAULT 'active',
	`ordersCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `service_packages_id` PRIMARY KEY(`id`),
	CONSTRAINT `service_packages_packageNo_unique` UNIQUE(`packageNo`)
);
--> statement-breakpoint
CREATE TABLE `site_visit_slots` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`startsAt` timestamp NOT NULL,
	`endsAt` timestamp NOT NULL,
	`status` enum('open','booked','visited','missed','cancelled') NOT NULL DEFAULT 'open',
	`providerUserId` int,
	`providerProfileId` varchar(26),
	`bookedAt` timestamp,
	`reminderSentAt` timestamp,
	`outcomeAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `site_visit_slots_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `branches` ADD `kind` varchar(30);--> statement-breakpoint
ALTER TABLE `branches` ADD `area` varchar(200);--> statement-breakpoint
ALTER TABLE `branches` ADD `details` json;--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD `emergencyAlerts` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `siteId` varchar(26);--> statement-breakpoint
ALTER TABLE `service_requests` ADD `emergency` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `groupCode` varchar(16);--> statement-breakpoint
ALTER TABLE `service_requests` ADD `packageId` varchar(26);--> statement-breakpoint
ALTER TABLE `service_requests` ADD CONSTRAINT `sr_group_code` UNIQUE(`groupCode`);--> statement-breakpoint
CREATE INDEX `bs_user` ON `buyer_sites` (`userId`,`isActive`);--> statement-breakpoint
CREATE INDEX `rgm_user` ON `request_group_members` (`userId`);--> statement-breakpoint
CREATE INDEX `sp_provider` ON `service_packages` (`providerProfileId`,`status`);--> statement-breakpoint
CREATE INDEX `sp_category` ON `service_packages` (`categoryId`,`status`);--> statement-breakpoint
CREATE INDEX `svs_request` ON `site_visit_slots` (`requestId`,`startsAt`);--> statement-breakpoint
CREATE INDEX `svs_provider` ON `site_visit_slots` (`providerUserId`,`status`);--> statement-breakpoint
CREATE INDEX `sr_site` ON `service_requests` (`siteId`);