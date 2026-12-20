CREATE TABLE `supplier_price_tiers` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`productId` varchar(26) NOT NULL,
	`minQty` decimal(18,4) NOT NULL,
	`unitPrice` decimal(18,4) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `supplier_price_tiers_id` PRIMARY KEY(`id`),
	CONSTRAINT `spt_product_qty` UNIQUE(`productId`,`minQty`)
);
--> statement-breakpoint
CREATE TABLE `supplier_returns` (
	`id` varchar(26) NOT NULL,
	`returnNo` varchar(32) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`projectId` varchar(26) NOT NULL,
	`buyerUserId` int NOT NULL,
	`buyerOrgId` varchar(26),
	`items` json NOT NULL,
	`reason` varchar(500) NOT NULL,
	`status` enum('requested','approved','rejected','received','closed') NOT NULL DEFAULT 'requested',
	`amount` decimal(18,4) NOT NULL DEFAULT '0',
	`currency` varchar(3) NOT NULL DEFAULT 'AED',
	`restockWarehouseId` varchar(26),
	`decisionNote` varchar(500),
	`requestedByUserId` int NOT NULL,
	`decidedByUserId` int,
	`decidedAt` timestamp,
	`receivedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `supplier_returns_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_returns_returnNo_unique` UNIQUE(`returnNo`)
);
--> statement-breakpoint
CREATE TABLE `supplier_stock_movements` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`productId` varchar(26) NOT NULL,
	`inventoryId` varchar(26) NOT NULL,
	`warehouseId` varchar(26),
	`type` enum('receipt','adjustment','transfer_in','transfer_out','reservation','release','shipment','return') NOT NULL,
	`quantityDelta` decimal(18,4) NOT NULL DEFAULT '0',
	`reservedDelta` decimal(18,4) NOT NULL DEFAULT '0',
	`balanceAfter` decimal(18,4) NOT NULL,
	`reason` varchar(300),
	`refType` varchar(40),
	`refId` varchar(26),
	`userId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `supplier_stock_movements_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `supplier_warehouses` (
	`id` varchar(26) NOT NULL,
	`orgId` varchar(26) NOT NULL,
	`branchId` varchar(26),
	`code` varchar(40) NOT NULL,
	`name` varchar(160) NOT NULL,
	`emirateCode` varchar(8),
	`city` varchar(100),
	`address` varchar(500),
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `supplier_warehouses_id` PRIMARY KEY(`id`),
	CONSTRAINT `sw_org_code` UNIQUE(`orgId`,`code`)
);
--> statement-breakpoint
ALTER TABLE `quotation_items` ADD `supplierProductId` varchar(26);--> statement-breakpoint
ALTER TABLE `supplier_inventory` ADD `warehouseId` varchar(26);--> statement-breakpoint
ALTER TABLE `supplier_products` ADD `price` decimal(18,4);--> statement-breakpoint
ALTER TABLE `supplier_products` ADD `taxRatePct` decimal(6,4);--> statement-breakpoint
ALTER TABLE `supplier_products` ADD `brand` varchar(120);--> statement-breakpoint
ALTER TABLE `supplier_products` ADD `barcode` varchar(64);--> statement-breakpoint
CREATE INDEX `spt_product` ON `supplier_price_tiers` (`productId`);--> statement-breakpoint
CREATE INDEX `sr_org_status` ON `supplier_returns` (`orgId`,`status`);--> statement-breakpoint
CREATE INDEX `sr_project` ON `supplier_returns` (`projectId`);--> statement-breakpoint
CREATE INDEX `ssm_org_created` ON `supplier_stock_movements` (`orgId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `ssm_product` ON `supplier_stock_movements` (`productId`);--> statement-breakpoint
CREATE INDEX `ssm_ref` ON `supplier_stock_movements` (`refType`,`refId`);--> statement-breakpoint
CREATE INDEX `sw_org` ON `supplier_warehouses` (`orgId`);--> statement-breakpoint
INSERT IGNORE INTO `supplier_warehouses` (`id`, `orgId`, `code`, `name`, `isActive`) SELECT UPPER(CONCAT('01WH', LEFT(SHA2(CONCAT(x.`orgId`, '|', x.`warehouseLabel`), 256), 22))), x.`orgId`, LEFT(x.`warehouseLabel`, 40), LEFT(x.`warehouseLabel`, 160), true FROM (SELECT DISTINCT `orgId`, `warehouseLabel` FROM `supplier_inventory`) x;
--> statement-breakpoint
UPDATE `supplier_inventory` i JOIN `supplier_warehouses` w ON w.`orgId` = i.`orgId` AND w.`code` = LEFT(i.`warehouseLabel`, 40) SET i.`warehouseId` = w.`id`, i.`updatedAt` = i.`updatedAt` WHERE i.`warehouseId` IS NULL;
