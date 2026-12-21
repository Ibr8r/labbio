CREATE TABLE `request_questions` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`askedByUserId` int NOT NULL,
	`question` varchar(1000) NOT NULL,
	`answer` text,
	`answeredByUserId` int,
	`answeredAt` timestamp,
	`status` enum('open','answered','hidden') NOT NULL DEFAULT 'open',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `request_questions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `request_views` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`providerUserId` int NOT NULL,
	`firstViewedAt` timestamp NOT NULL DEFAULT (now()),
	`lastViewedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `request_views_id` PRIMARY KEY(`id`),
	CONSTRAINT `rv_req_provider` UNIQUE(`requestId`,`providerUserId`)
);
--> statement-breakpoint
CREATE INDEX `rq_req_status` ON `request_questions` (`requestId`,`status`);--> statement-breakpoint
CREATE INDEX `rq_asker` ON `request_questions` (`askedByUserId`);