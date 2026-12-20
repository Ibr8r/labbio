CREATE TABLE `maintenance_plans` (
	`id` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`contractId` varchar(26) NOT NULL,
	`startDate` timestamp NOT NULL,
	`endDate` timestamp NOT NULL,
	`termMonths` int NOT NULL,
	`visitFrequency` enum('monthly','quarterly','semiannual','annual') NOT NULL,
	`billingCycle` enum('monthly','quarterly','semiannual','annual','upfront') NOT NULL,
	`responseHours` int NOT NULL,
	`includedCallouts` int NOT NULL DEFAULT 0,
	`scopeNote` varchar(2000),
	`status` enum('proposed','active','declined','ended','cancelled') NOT NULL DEFAULT 'proposed',
	`decisionNote` varchar(500),
	`proposedByUserId` int NOT NULL,
	`decidedByUserId` int,
	`activatedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `maintenance_plans_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `maintenance_visits` (
	`id` varchar(26) NOT NULL,
	`planId` varchar(26) NOT NULL,
	`seq` int NOT NULL,
	`kind` enum('planned','callout') NOT NULL DEFAULT 'planned',
	`dueDate` timestamp NOT NULL,
	`status` enum('scheduled','done','confirmed','missed','cancelled') NOT NULL DEFAULT 'scheduled',
	`request` varchar(1000),
	`report` text,
	`doneAt` timestamp,
	`confirmedAt` timestamp,
	`buyerNote` varchar(1000),
	`extraCharge` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `maintenance_visits_id` PRIMARY KEY(`id`),
	CONSTRAINT `mv_plan_seq` UNIQUE(`planId`,`seq`)
);
--> statement-breakpoint
ALTER TABLE `invoices` ADD `maintenancePeriod` int;--> statement-breakpoint
CREATE INDEX `mp_project` ON `maintenance_plans` (`projectId`,`status`);--> statement-breakpoint
CREATE INDEX `mp_status_end` ON `maintenance_plans` (`status`,`endDate`);--> statement-breakpoint
CREATE INDEX `mv_status_due` ON `maintenance_visits` (`status`,`dueDate`);