CREATE TABLE `canned_replies` (
	`id` varchar(26) NOT NULL,
	`titleAr` varchar(120) NOT NULL,
	`titleEn` varchar(120) NOT NULL,
	`bodyAr` text NOT NULL,
	`bodyEn` text NOT NULL,
	`category` varchar(40),
	`isActive` boolean NOT NULL DEFAULT true,
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `canned_replies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `email_templates` (
	`id` varchar(26) NOT NULL,
	`type` varchar(60) NOT NULL,
	`subjectAr` varchar(200),
	`subjectEn` varchar(200),
	`introAr` text,
	`introEn` text,
	`buttonAr` varchar(60),
	`buttonEn` varchar(60),
	`footerAr` varchar(400),
	`footerEn` varchar(400),
	`isActive` boolean NOT NULL DEFAULT true,
	`updatedByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `email_templates_id` PRIMARY KEY(`id`),
	CONSTRAINT `email_templates_type` UNIQUE(`type`)
);
--> statement-breakpoint
CREATE TABLE `scheduled_broadcasts` (
	`id` varchar(26) NOT NULL,
	`payload` json NOT NULL,
	`sendAt` timestamp NOT NULL,
	`status` varchar(12) NOT NULL DEFAULT 'scheduled',
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`sentAt` timestamp,
	`recipientCount` int,
	`note` varchar(300),
	CONSTRAINT `scheduled_broadcasts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `staff_notes` (
	`id` varchar(26) NOT NULL,
	`entityType` varchar(20) NOT NULL,
	`entityId` varchar(40) NOT NULL,
	`body` text NOT NULL,
	`authorUserId` int NOT NULL,
	`pinned` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`removedAt` timestamp,
	`removedByUserId` int,
	CONSTRAINT `staff_notes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `scheduled_broadcasts_due` ON `scheduled_broadcasts` (`status`,`sendAt`);--> statement-breakpoint
CREATE INDEX `staff_notes_entity` ON `staff_notes` (`entityType`,`entityId`);