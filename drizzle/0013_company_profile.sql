ALTER TABLE `organizations` ADD `nameAr` varchar(200);--> statement-breakpoint
ALTER TABLE `organizations` ADD `nameEn` varchar(200);--> statement-breakpoint
ALTER TABLE `organizations` ADD `aboutAr` text;--> statement-breakpoint
ALTER TABLE `organizations` ADD `aboutEn` text;--> statement-breakpoint
ALTER TABLE `organizations` ADD `licenseNo` varchar(60);--> statement-breakpoint
ALTER TABLE `organizations` ADD `licenseAuthority` varchar(120);--> statement-breakpoint
ALTER TABLE `organizations` ADD `licenseExpiresAt` timestamp;--> statement-breakpoint
ALTER TABLE `organizations` ADD `contactPersonName` varchar(200);--> statement-breakpoint
ALTER TABLE `organizations` ADD `contactPersonTitle` varchar(120);--> statement-breakpoint
ALTER TABLE `organizations` ADD `city` varchar(120);--> statement-breakpoint
ALTER TABLE `organizations` ADD `addressLine` varchar(400);--> statement-breakpoint
ALTER TABLE `organizations` ADD `verificationNote` text;--> statement-breakpoint
CREATE INDEX `org_license` ON `organizations` (`licenseNo`);--> statement-breakpoint
CREATE INDEX `org_trn` ON `organizations` (`taxRegNo`);--> statement-breakpoint
CREATE INDEX `org_type` ON `organizations` (`type`,`verificationStatus`);