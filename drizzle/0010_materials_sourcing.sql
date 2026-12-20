ALTER TABLE `service_requests` ADD `sourcingProjectId` varchar(26);--> statement-breakpoint
CREATE INDEX `sr_sourcing` ON `service_requests` (`sourcingProjectId`);