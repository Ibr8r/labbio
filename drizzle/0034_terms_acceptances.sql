CREATE TABLE `terms_acceptances` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`slug` varchar(120) NOT NULL,
	`version` int NOT NULL,
	`ipMasked` varchar(64),
	`acceptedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `terms_acceptances_id` PRIMARY KEY(`id`),
	CONSTRAINT `ta_user_slug_version` UNIQUE(`userId`,`slug`,`version`)
);
--> statement-breakpoint
ALTER TABLE `cms_pages` ADD `acceptVersion` int DEFAULT 1 NOT NULL;