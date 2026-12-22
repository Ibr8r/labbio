ALTER TABLE `cost_centers` ADD `isActive` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `internalRef` varchar(80);