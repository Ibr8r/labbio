CREATE TABLE `platform_feedback` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`score` int,
	`comment` varchar(1000),
	`accountKind` varchar(20) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `platform_feedback_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `pf_user` ON `platform_feedback` (`userId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `pf_time` ON `platform_feedback` (`createdAt`);