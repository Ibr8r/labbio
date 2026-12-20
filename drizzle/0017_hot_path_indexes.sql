CREATE INDEX `att_request` ON `attachments` (`requestId`);--> statement-breakpoint
CREATE INDEX `att_quotation` ON `attachments` (`quotationId`);--> statement-breakpoint
CREATE INDEX `att_message` ON `attachments` (`messageId`);--> statement-breakpoint
CREATE INDEX `qi_quotation` ON `quotation_items` (`quotationId`,`sortOrder`);