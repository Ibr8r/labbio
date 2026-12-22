CREATE TABLE `account_numbers` (
	`no` varchar(16) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `account_numbers_no` PRIMARY KEY(`no`)
);
