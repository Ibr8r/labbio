CREATE TABLE `category_groups` (
	`id` varchar(26) NOT NULL,
	`key` varchar(40) NOT NULL,
	`nameAr` varchar(200) NOT NULL,
	`nameEn` varchar(200) NOT NULL,
	`icon` varchar(60),
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `category_groups_id` PRIMARY KEY(`id`),
	CONSTRAINT `cg_key` UNIQUE(`key`)
);
--> statement-breakpoint
CREATE TABLE `category_migration_map` (
	`id` varchar(26) NOT NULL,
	`oldCategoryId` varchar(26) NOT NULL,
	`oldPath` varchar(40) NOT NULL,
	`oldSlug` varchar(160) NOT NULL,
	`oldLevel` int NOT NULL,
	`oldNameAr` varchar(200) NOT NULL,
	`oldNameEn` varchar(200) NOT NULL,
	`newCategoryId` varchar(26),
	`method` enum('reused','merged','archived') NOT NULL,
	`moved` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `category_migration_map_id` PRIMARY KEY(`id`),
	CONSTRAINT `cmm_old` UNIQUE(`oldCategoryId`)
);
--> statement-breakpoint
CREATE TABLE `category_suggestions` (
	`id` varchar(26) NOT NULL,
	`userId` int,
	`text` varchar(1000) NOT NULL,
	`suggestedCategoryId` varchar(26),
	`proposedNameAr` varchar(200),
	`proposedNameEn` varchar(200),
	`proposedParentId` varchar(26),
	`source` enum('ai','rules') NOT NULL DEFAULT 'rules',
	`status` enum('pending','accepted','added','rejected') NOT NULL DEFAULT 'pending',
	`resolvedCategoryId` varchar(26),
	`reviewedBy` int,
	`reviewedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `category_suggestions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `categories` ADD `groupId` varchar(26);--> statement-breakpoint
ALTER TABLE `categories` ADD `licenceAr` varchar(400);--> statement-breakpoint
ALTER TABLE `categories` ADD `licenceEn` varchar(400);--> statement-breakpoint
ALTER TABLE `categories` ADD `archivedAt` timestamp;--> statement-breakpoint
ALTER TABLE `categories` ADD `archivedReason` varchar(300);--> statement-breakpoint
ALTER TABLE `categories` ADD `taxonomyVersion` int DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `requestKind` varchar(32);--> statement-breakpoint
CREATE INDEX `cmm_old_slug` ON `category_migration_map` (`oldSlug`);--> statement-breakpoint
CREATE INDEX `cmm_new` ON `category_migration_map` (`newCategoryId`);--> statement-breakpoint
CREATE INDEX `cs_status` ON `category_suggestions` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `cat_group` ON `categories` (`groupId`);--> statement-breakpoint
CREATE INDEX `cat_live` ON `categories` (`archivedAt`,`isActive`,`level`);