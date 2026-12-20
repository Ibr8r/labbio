ALTER TABLE `provider_categories` ADD `isPrimary` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `offerTypes` json;--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `saleMode` enum('retail','wholesale','both');--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `minOrderValue` decimal(18,4);--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `capacityQty` decimal(18,4);--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `capacityUnit` varchar(40);--> statement-breakpoint
ALTER TABLE `provider_categories` ADD `keywords` json;--> statement-breakpoint
CREATE INDEX `pc_category` ON `provider_categories` (`categoryId`);--> statement-breakpoint
CREATE INDEX `ri_request` ON `request_items` (`requestId`,`itemNo`);--> statement-breakpoint
CREATE INDEX `sa_profile` ON `service_areas` (`providerProfileId`);--> statement-breakpoint
CREATE INDEX `sa_emirate` ON `service_areas` (`emirateCode`);