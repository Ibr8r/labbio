ALTER TABLE `buyer_profiles` ADD `status` enum('active','suspended') DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE `organizations` ADD `pausedAt` timestamp;--> statement-breakpoint
ALTER TABLE `organizations` ADD `pausedByUserId` int;