CREATE TABLE `product_promos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`product_id` integer NOT NULL,
	`type` text NOT NULL,
	`value` integer NOT NULL,
	`starts_at` text,
	`ends_at` text,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_product_promo_product` ON `product_promos` (`product_id`);--> statement-breakpoint
DROP INDEX `uq_redemption_order`;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_redemption_order_voucher` ON `voucher_redemptions` (`order_id`,`voucher_id`);--> statement-breakpoint
CREATE INDEX `idx_redemption_order` ON `voucher_redemptions` (`order_id`);--> statement-breakpoint
ALTER TABLE `orders` ADD `shipping_discount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `shipping_voucher_code` text;--> statement-breakpoint
ALTER TABLE `vouchers` ADD `kind` text DEFAULT 'discount' NOT NULL;--> statement-breakpoint
ALTER TABLE `vouchers` ADD `auto_apply` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `vouchers` SET `auto_apply` = 1 WHERE `show_on_home` = 1 OR `owner_user_id` IS NOT NULL;
