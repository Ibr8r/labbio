ALTER TABLE `service_requests` ADD `clientRef` varchar(64);--> statement-breakpoint
ALTER TABLE `service_requests` ADD CONSTRAINT `sr_buyer_client_ref` UNIQUE(`buyerUserId`,`clientRef`);