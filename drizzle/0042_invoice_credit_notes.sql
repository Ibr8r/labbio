ALTER TABLE `invoices` ADD `creditForInvoiceId` varchar(26);--> statement-breakpoint
ALTER TABLE `invoices` ADD `sourceReturnId` varchar(26);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `inv_source_return` UNIQUE(`sourceReturnId`);--> statement-breakpoint
CREATE INDEX `inv_credit_for` ON `invoices` (`creditForInvoiceId`);