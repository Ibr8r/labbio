CREATE TABLE `favorite_providers` (
	`id` varchar(26) NOT NULL,
	`userId` int NOT NULL,
	`providerUserId` int NOT NULL,
	`note` varchar(300),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `favorite_providers_id` PRIMARY KEY(`id`),
	CONSTRAINT `fav_user_provider` UNIQUE(`userId`,`providerUserId`)
);
