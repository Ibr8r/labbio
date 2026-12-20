ALTER TABLE `phone_otp_challenges` ADD `channel` enum('sms','email') DEFAULT 'sms' NOT NULL;--> statement-breakpoint
ALTER TABLE `phone_otp_challenges` ADD `email` varchar(320);--> statement-breakpoint
CREATE INDEX `poc_email_created` ON `phone_otp_challenges` (`email`,`createdAt`);