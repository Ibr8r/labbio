CREATE TABLE `error_events` (
	`id` varchar(26) NOT NULL,
	`fingerprint` varchar(64) NOT NULL,
	`source` enum('server','client') NOT NULL,
	`kind` varchar(30) NOT NULL,
	`message` varchar(1000) NOT NULL,
	`stack` text,
	`path` varchar(300),
	`procedure` varchar(120),
	`code` varchar(60),
	`userAgent` varchar(300),
	`release` varchar(60),
	`lastUserId` int,
	`count` int NOT NULL DEFAULT 1,
	`status` enum('open','resolved','ignored') NOT NULL DEFAULT 'open',
	`resolvedBy` int,
	`resolvedAt` timestamp,
	`firstSeenAt` timestamp NOT NULL DEFAULT (now()),
	`lastSeenAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `error_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `ee_fingerprint` UNIQUE(`fingerprint`)
);
--> statement-breakpoint
CREATE INDEX `ee_status` ON `error_events` (`status`,`lastSeenAt`);