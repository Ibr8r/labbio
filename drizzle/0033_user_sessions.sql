CREATE TABLE `user_sessions` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`method` varchar(20) NOT NULL,
	`userAgent` varchar(300),
	`ipMasked` varchar(64),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`lastSeenAt` timestamp NOT NULL DEFAULT (now()),
	`expiresAt` timestamp NOT NULL,
	`revokedAt` timestamp,
	`revokedReason` varchar(30),
	CONSTRAINT `user_sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `users` ADD `sessionsValidFrom` timestamp;--> statement-breakpoint
CREATE INDEX `us_user` ON `user_sessions` (`userId`,`revokedAt`);