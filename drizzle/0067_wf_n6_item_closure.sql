ALTER TABLE `request_items` ADD `closedWithoutAwardAt` timestamp;--> statement-breakpoint
ALTER TABLE `request_items` ADD `closedWithoutAwardByUserId` int;--> statement-breakpoint
ALTER TABLE `request_items` ADD `closedWithoutAwardReason` varchar(500);