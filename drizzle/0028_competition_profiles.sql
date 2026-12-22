ALTER TABLE `provider_profiles` ADD `slot` varchar(40) DEFAULT 'service' NOT NULL;--> statement-breakpoint
UPDATE `provider_profiles` SET `slot` = CONCAT('merchant:', `orgId`) WHERE `businessType` = 'supplier' AND `orgId` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD CONSTRAINT `pp_user_slot` UNIQUE(`userId`,`slot`);--> statement-breakpoint
ALTER TABLE `provider_profiles` DROP INDEX `provider_profiles_userId_unique`;
