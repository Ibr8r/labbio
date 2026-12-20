ALTER TABLE `notifications` ADD `scope` varchar(40);--> statement-breakpoint
CREATE INDEX `nt_scope` ON `notifications` (`userId`,`scope`,`readAt`);