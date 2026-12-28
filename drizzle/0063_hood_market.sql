CREATE TABLE `hood_answers` (
	`id` varchar(26) NOT NULL,
	`questionId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`body` varchar(1000) NOT NULL,
	`status` enum('shown','removed') NOT NULL DEFAULT 'shown',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `hood_answers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `hood_listings` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`kind` enum('sell','gift') NOT NULL,
	`section` enum('furniture','appliances','ac','electronics','leftovers','kids','other') NOT NULL,
	`title` varchar(120) NOT NULL,
	`description` text,
	`priceAed` decimal(10,2),
	`itemCondition` enum('new','good','used','needs_repair') NOT NULL DEFAULT 'used',
	`photoKeys` json,
	`emirateCode` varchar(8),
	`area` varchar(200),
	`communityName` varchar(120),
	`nearLat` decimal(7,3),
	`nearLng` decimal(7,3),
	`status` enum('active','reserved','done','removed') NOT NULL DEFAULT 'active',
	`removedReason` varchar(200),
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `hood_listings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `hood_questions` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`body` varchar(500) NOT NULL,
	`categoryId` varchar(26),
	`emirateCode` varchar(8),
	`area` varchar(200),
	`communityName` varchar(120),
	`nearLat` decimal(7,3),
	`nearLng` decimal(7,3),
	`status` enum('open','closed','removed') NOT NULL DEFAULT 'open',
	`removedReason` varchar(200),
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `hood_questions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `conversations` ADD `hoodListingId` varchar(26);--> statement-breakpoint
ALTER TABLE `moderation_reports` ADD `subjectType` varchar(30);--> statement-breakpoint
ALTER TABLE `moderation_reports` ADD `subjectId` varchar(26);--> statement-breakpoint
CREATE INDEX `ha_question` ON `hood_answers` (`questionId`,`status`);--> statement-breakpoint
CREATE INDEX `hl_live` ON `hood_listings` (`status`,`emirateCode`,`expiresAt`);--> statement-breakpoint
CREATE INDEX `hl_user` ON `hood_listings` (`userId`,`status`);--> statement-breakpoint
CREATE INDEX `hq_live` ON `hood_questions` (`status`,`emirateCode`,`expiresAt`);--> statement-breakpoint
CREATE INDEX `hq_user` ON `hood_questions` (`userId`,`status`);