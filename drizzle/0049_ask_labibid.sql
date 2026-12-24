ALTER TABLE `ai_conversations` ADD `account` varchar(40);--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `intent` varchar(40);--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `answered` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `feedback` enum('up','down');--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `resolvedAt` timestamp;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `resolvedByUserId` int;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `faqEntryId` varchar(26);--> statement-breakpoint
CREATE INDEX `aim_review` ON `ai_messages` (`answered`,`resolvedAt`,`createdAt`);--> statement-breakpoint
UPDATE `ai_conversations` SET `status` = 'archived' WHERE `account` IS NULL;--> statement-breakpoint
INSERT IGNORE INTO `feature_flags` (`key`, `enabled`, `descriptionAr`, `descriptionEn`) VALUES ('assistant.ask', true, '«اسأل لبيبد»: المساعد في لوحات التحكم (يعمل دون مفتاح ذكاء اصطناعي)', '«Ask LabiBid»: the dashboard assistant (works without an AI key)');