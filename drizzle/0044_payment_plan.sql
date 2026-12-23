CREATE TABLE `payment_stages` (
	`id` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`contractId` varchar(26) NOT NULL,
	`seq` int NOT NULL,
	`label` varchar(120) NOT NULL,
	`pct` decimal(5,2) NOT NULL,
	`amount` decimal(18,4) NOT NULL,
	`trigger` enum('signing','milestone','delivery','acceptance','date') NOT NULL,
	`milestoneId` varchar(26),
	`dueDate` timestamp,
	`dueAt` timestamp,
	`status` enum('active','cancelled') NOT NULL DEFAULT 'active',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `payment_stages_id` PRIMARY KEY(`id`),
	CONSTRAINT `pay_stage_seq` UNIQUE(`projectId`,`seq`)
);
--> statement-breakpoint
ALTER TABLE `invoices` ADD `paymentStageId` varchar(26);--> statement-breakpoint
ALTER TABLE `quotations` ADD `paymentPlan` json;--> statement-breakpoint
ALTER TABLE `service_requests` ADD `paymentPlan` json;--> statement-breakpoint
CREATE INDEX `pay_stage_project` ON `payment_stages` (`projectId`);--> statement-breakpoint
CREATE INDEX `inv_payment_stage` ON `invoices` (`paymentStageId`);