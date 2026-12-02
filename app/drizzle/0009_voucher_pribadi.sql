CREATE TABLE `voucher_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`threshold_items` integer,
	`repeat` integer DEFAULT false NOT NULL,
	`type` text NOT NULL,
	`value` integer NOT NULL,
	`min_subtotal` integer DEFAULT 0 NOT NULL,
	`max_discount` integer,
	`valid_days` integer DEFAULT 30 NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_voucher_rules_kind` ON `voucher_rules` (`kind`,`is_active`);--> statement-breakpoint
ALTER TABLE `vouchers` ADD `owner_user_id` integer REFERENCES users(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `vouchers` ADD `rule_id` integer REFERENCES voucher_rules(id) ON DELETE restrict;--> statement-breakpoint
ALTER TABLE `vouchers` ADD `milestone` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_voucher_grant` ON `vouchers` (`rule_id`,`owner_user_id`,`milestone`);--> statement-breakpoint
CREATE INDEX `idx_vouchers_owner` ON `vouchers` (`owner_user_id`);