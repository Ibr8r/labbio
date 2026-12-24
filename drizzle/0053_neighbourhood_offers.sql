CREATE TABLE `neighbourhood_offer_bookings` (
	`id` varchar(26) NOT NULL,
	`offerId` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`units` int NOT NULL,
	`status` enum('booked','cancelled','ordered') NOT NULL DEFAULT 'booked',
	`requestId` varchar(26),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `neighbourhood_offer_bookings_id` PRIMARY KEY(`id`),
	CONSTRAINT `nob_one` UNIQUE(`offerId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `neighbourhood_offers` (
	`id` varchar(26) NOT NULL,
	`providerProfileId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`packageId` varchar(26) NOT NULL,
	`emirateCode` varchar(8) NOT NULL,
	`area` varchar(200),
	`communityName` varchar(120),
	`nearLat` decimal(7,3),
	`nearLng` decimal(7,3),
	`visitDate` timestamp NOT NULL,
	`bookBy` timestamp NOT NULL,
	`minHomes` int NOT NULL,
	`maxHomes` int NOT NULL,
	`discountPct` decimal(5,2) NOT NULL,
	`notes` text,
	`status` enum('open','cancelled') NOT NULL DEFAULT 'open',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `neighbourhood_offers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `nob_user` ON `neighbourhood_offer_bookings` (`userId`,`status`);--> statement-breakpoint
CREATE INDEX `no_live` ON `neighbourhood_offers` (`status`,`emirateCode`,`bookBy`);--> statement-breakpoint
CREATE INDEX `no_provider` ON `neighbourhood_offers` (`providerProfileId`,`status`);