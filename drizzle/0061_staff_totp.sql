CREATE TABLE `staff_totp` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`secretEnc` varchar(200) NOT NULL,
	`enabledAt` timestamp,
	`lastStep` bigint,
	`recoveryHashes` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `staff_totp_id` PRIMARY KEY(`id`),
	CONSTRAINT `staff_totp_user` UNIQUE(`userId`)
);
--> statement-breakpoint
ALTER TABLE `user_sessions` ADD `totpAt` timestamp;