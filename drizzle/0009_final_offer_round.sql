CREATE TABLE `final_offer_responses` (
	`id` varchar(26) NOT NULL,
	`roundId` varchar(26) NOT NULL,
	`quotationId` varchar(26) NOT NULL,
	`previousTotal` decimal(18,4) NOT NULL,
	`finalTotal` decimal(18,4) NOT NULL,
	`version` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `final_offer_responses_id` PRIMARY KEY(`id`),
	CONSTRAINT `forr_round_quote` UNIQUE(`roundId`,`quotationId`)
);
--> statement-breakpoint
CREATE TABLE `final_offer_rounds` (
	`id` varchar(26) NOT NULL,
	`requestId` varchar(26) NOT NULL,
	`roundNo` int NOT NULL,
	`quotationIds` json NOT NULL,
	`deadline` timestamp NOT NULL,
	`message` varchar(1000),
	`status` enum('open','closed','cancelled') NOT NULL DEFAULT 'open',
	`createdByUserId` int NOT NULL,
	`closedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `final_offer_rounds_id` PRIMARY KEY(`id`),
	CONSTRAINT `for_req_round` UNIQUE(`requestId`,`roundNo`)
);
--> statement-breakpoint
CREATE INDEX `for_status_deadline` ON `final_offer_rounds` (`status`,`deadline`);