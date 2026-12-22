ALTER TABLE `organizations` ADD `sourceOrgId` varchar(26);--> statement-breakpoint
CREATE INDEX `org_source` ON `organizations` (`sourceOrgId`);