CREATE TABLE `supplier_inventory` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`productId` varchar(26) NOT NULL,
	`warehouseLabel` varchar(120) NOT NULL DEFAULT 'Default',
	`quantity` decimal(18,4) NOT NULL DEFAULT '0',
	`reservedQuantity` decimal(18,4) NOT NULL DEFAULT '0',
	`reorderPoint` decimal(18,4) NOT NULL DEFAULT '0',
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `supplier_inventory_id` PRIMARY KEY(`id`),
	CONSTRAINT `si_product_warehouse` UNIQUE(`productId`,`warehouseLabel`)
);
--> statement-breakpoint
CREATE TABLE `supplier_products` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`createdByUserId` int NOT NULL,
	`sku` varchar(80),
	`name` varchar(240) NOT NULL,
	`description` text,
	`categoryId` varchar(26),
	`kind` enum('product','service') NOT NULL DEFAULT 'product',
	`status` enum('draft','active','archived') NOT NULL DEFAULT 'draft',
	`unit` varchar(32) NOT NULL DEFAULT 'unit',
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`minOrderQty` decimal(18,4) NOT NULL DEFAULT '1',
	`leadTimeDays` int,
	`warrantyMonths` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `supplier_products_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `si_org` ON `supplier_inventory` (`orgId`);--> statement-breakpoint
CREATE INDEX `si_product` ON `supplier_inventory` (`productId`);--> statement-breakpoint
CREATE INDEX `sp_org` ON `supplier_products` (`orgId`);--> statement-breakpoint
CREATE INDEX `sp_org_status` ON `supplier_products` (`orgId`,`status`);--> statement-breakpoint
CREATE INDEX `sp_org_sku` ON `supplier_products` (`orgId`,`sku`);