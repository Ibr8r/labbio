CREATE TABLE `account_number_aliases` (
	`oldNo` varchar(32) NOT NULL,
	`entity` varchar(32) NOT NULL,
	`entityId` varchar(26) NOT NULL,
	`newNo` varchar(16) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `account_number_aliases_oldNo` PRIMARY KEY(`oldNo`)
);
