CREATE TABLE `market_index_builds` (
	`id` varchar(26) NOT NULL,
	`lockSlot` varchar(8),
	`status` enum('running','ok','failed') NOT NULL,
	`trigger` enum('schedule','manual') NOT NULL,
	`triggeredByUserId` int,
	`startedAt` timestamp NOT NULL,
	`finishedAt` timestamp,
	`durationMs` int,
	`linesRead` int NOT NULL DEFAULT 0,
	`linesEligible` int NOT NULL DEFAULT 0,
	`cellsBuilt` int NOT NULL DEFAULT 0,
	`cellsPublished` int NOT NULL DEFAULT 0,
	`detail` json,
	`error` varchar(500),
	CONSTRAINT `market_index_builds_id` PRIMARY KEY(`id`),
	CONSTRAINT `mib_lock` UNIQUE(`lockSlot`)
);
--> statement-breakpoint
CREATE TABLE `market_index_cells` (
	`id` varchar(26) NOT NULL,
	`buildId` varchar(26) NOT NULL,
	`dataset` enum('live','demo') NOT NULL,
	`cellKey` varchar(191) NOT NULL,
	`series` enum('offer','award') NOT NULL,
	`categoryId` varchar(26) NOT NULL,
	`kind` enum('service','supply','rental','maintenance') NOT NULL,
	`basis` enum('unit','lump','rental_period') NOT NULL,
	`unit` varchar(24),
	`emirateCode` varchar(8),
	`buyerType` enum('all','individual','business') NOT NULL,
	`periodKind` enum('month','quarter','year') NOT NULL,
	`period` varchar(8) NOT NULL,
	`n` int NOT NULL,
	`providers` int NOT NULL,
	`buyers` int NOT NULL,
	`topShare` decimal(5,4) NOT NULL,
	`p05` decimal(14,2),
	`p25` decimal(14,2),
	`p50` decimal(14,2),
	`p75` decimal(14,2),
	`p95` decimal(14,2),
	`trimmedMean` decimal(14,2),
	`cv` decimal(8,3),
	`confidence` enum('high','medium','hidden') NOT NULL,
	`suppressedReason` varchar(40),
	`builtAt` timestamp NOT NULL,
	CONSTRAINT `market_index_cells_id` PRIMARY KEY(`id`),
	CONSTRAINT `mic_cell` UNIQUE(`dataset`,`cellKey`,`periodKind`,`period`)
);
--> statement-breakpoint
CREATE INDEX `mib_started` ON `market_index_builds` (`startedAt`);--> statement-breakpoint
CREATE INDEX `mic_cat` ON `market_index_cells` (`dataset`,`categoryId`,`series`,`periodKind`,`period`);--> statement-breakpoint
CREATE INDEX `mic_conf` ON `market_index_cells` (`dataset`,`confidence`);