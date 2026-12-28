ALTER TABLE `users` ADD `inviteCode` varchar(12);--> statement-breakpoint
ALTER TABLE `users` ADD `invitedByUserId` int;--> statement-breakpoint
ALTER TABLE `users` ADD `invitedAt` timestamp;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_inviteCode_unique` UNIQUE(`inviteCode`);