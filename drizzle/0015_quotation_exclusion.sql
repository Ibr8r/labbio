ALTER TABLE `quotations` ADD `excludedAt` timestamp;--> statement-breakpoint
ALTER TABLE `quotations` ADD `excludedReason` varchar(300);--> statement-breakpoint
ALTER TABLE `quotations` ADD `excludedBy` int;