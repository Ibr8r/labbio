CREATE TABLE `phone_otp_challenges` (
	`id` varchar(26) NOT NULL,
	`phone` varchar(20) NOT NULL,
	`purpose` enum('login','link') NOT NULL,
	`userId` int,
	`codeHash` varchar(64) NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`ipHash` varchar(64),
	`sendStatus` enum('pending','sent','failed') NOT NULL DEFAULT 'pending',
	`expiresAt` timestamp NOT NULL,
	`consumedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `phone_otp_challenges_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `users` ADD `phone` varchar(20);--> statement-breakpoint
ALTER TABLE `users` ADD `phoneVerifiedAt` timestamp;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_phone_unique` UNIQUE(`phone`);--> statement-breakpoint
CREATE INDEX `poc_phone_created` ON `phone_otp_challenges` (`phone`,`createdAt`);--> statement-breakpoint
CREATE INDEX `poc_ip_created` ON `phone_otp_challenges` (`ipHash`,`createdAt`);--> statement-breakpoint
CREATE INDEX `poc_created` ON `phone_otp_challenges` (`createdAt`);--> statement-breakpoint
INSERT IGNORE INTO `feature_flags` (`key`, `enabled`, `descriptionAr`, `descriptionEn`) VALUES ('auth.phone_otp', false, 'يتطلب مزود SMS (مثل Twilio) واسم مرسل مسجل لدى هيئة تنظيم الاتصالات في الإمارات', 'Requires an SMS provider (e.g. Twilio) and a sender ID registered with the UAE TDRA');
