ALTER TABLE `auctions` ADD `auctionNo` varchar(32);--> statement-breakpoint
ALTER TABLE `organizations` ADD `orgNo` varchar(32);--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD `providerNo` varchar(32);--> statement-breakpoint
ALTER TABLE `tenders` ADD `tenderNo` varchar(32);--> statement-breakpoint
ALTER TABLE `users` ADD `accountNo` varchar(32);--> statement-breakpoint
ALTER TABLE `auctions` ADD CONSTRAINT `auctions_auctionNo_unique` UNIQUE(`auctionNo`);--> statement-breakpoint
ALTER TABLE `organizations` ADD CONSTRAINT `organizations_orgNo_unique` UNIQUE(`orgNo`);--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD CONSTRAINT `provider_profiles_providerNo_unique` UNIQUE(`providerNo`);--> statement-breakpoint
ALTER TABLE `tenders` ADD CONSTRAINT `tenders_tenderNo_unique` UNIQUE(`tenderNo`);--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_accountNo_unique` UNIQUE(`accountNo`);