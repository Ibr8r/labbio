CREATE TABLE `ai_conversations` (
	`id` varchar(26) NOT NULL,
	`ownerUserId` int NOT NULL,
	`orgId` varchar(26),
	`mode` enum('buyer','provider','company','admin') NOT NULL DEFAULT 'buyer',
	`title` varchar(200),
	`status` enum('active','archived') NOT NULL DEFAULT 'active',
	`lastMessageAt` timestamp NOT NULL DEFAULT (now()),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `ai_conversations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `ai_messages` (
	`id` varchar(26) NOT NULL,
	`conversationId` varchar(26) NOT NULL,
	`role` enum('user','assistant') NOT NULL,
	`content` text NOT NULL,
	`provider` varchar(40),
	`model` varchar(120),
	`promptVersion` varchar(40) NOT NULL,
	`promptTokens` int,
	`completionTokens` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `ai_messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `aic_owner_status` ON `ai_conversations` (`ownerUserId`,`status`,`lastMessageAt`);--> statement-breakpoint
CREATE INDEX `aic_org_status` ON `ai_conversations` (`orgId`,`status`,`lastMessageAt`);--> statement-breakpoint
CREATE INDEX `aim_conversation_created` ON `ai_messages` (`conversationId`,`createdAt`);