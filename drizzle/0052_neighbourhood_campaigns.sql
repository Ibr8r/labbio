CREATE TABLE `neighbourhood_campaigns` (
	`id` varchar(26) NOT NULL,
	`titleAr` varchar(160) NOT NULL,
	`titleEn` varchar(160) NOT NULL,
	`bodyAr` text,
	`bodyEn` text,
	`categoryId` varchar(26),
	`emirates` json,
	`startsAt` timestamp NOT NULL,
	`endsAt` timestamp NOT NULL,
	`active` boolean NOT NULL DEFAULT true,
	`createdBy` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `neighbourhood_campaigns_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `nc_live` ON `neighbourhood_campaigns` (`active`,`endsAt`);