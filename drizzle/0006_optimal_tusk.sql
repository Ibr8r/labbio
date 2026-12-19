CREATE TABLE `contract_signatures` (
	`id` varchar(26) NOT NULL,
	`contractId` varchar(26) NOT NULL,
	`side` enum('buyer','provider') NOT NULL,
	`signerUserId` int NOT NULL,
	`typedName` varchar(200) NOT NULL,
	`method` enum('typed_electronic_acceptance') NOT NULL DEFAULT 'typed_electronic_acceptance',
	`documentHash` varchar(64) NOT NULL,
	`signedAt` timestamp NOT NULL DEFAULT (now()),
	`ipAddress` varchar(64),
	`userAgent` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `contract_signatures_id` PRIMARY KEY(`id`),
	CONSTRAINT `cs_contract_side` UNIQUE(`contractId`,`side`)
);
--> statement-breakpoint
CREATE INDEX `cs_contract` ON `contract_signatures` (`contractId`);