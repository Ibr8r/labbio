ALTER TABLE `service_requests` ADD `groupListed` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `nearLat` decimal(7,3);--> statement-breakpoint
ALTER TABLE `service_requests` ADD `nearLng` decimal(7,3);--> statement-breakpoint
ALTER TABLE `service_requests` ADD `communityName` varchar(120);--> statement-breakpoint
CREATE INDEX `sr_group_nearby` ON `service_requests` (`groupListed`,`nearLat`,`nearLng`);