ALTER TABLE `provider_profiles` ADD `publicProfile` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `provider_profiles` ADD `publicProfileAt` timestamp;