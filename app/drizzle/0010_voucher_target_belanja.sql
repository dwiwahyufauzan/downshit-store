ALTER TABLE `voucher_rules` RENAME COLUMN `threshold_items` TO `threshold_amount`;--> statement-breakpoint
UPDATE `voucher_rules` SET `threshold_amount` = `threshold_amount` * 100000 WHERE `kind` = 'milestone' AND `threshold_amount` IS NOT NULL;--> statement-breakpoint
UPDATE `voucher_rules` SET `name` = 'Pelanggan setia: belanja Rp 500.000' WHERE `name` = 'Pelanggan setia: 5 produk' AND `threshold_amount` = 500000;--> statement-breakpoint
UPDATE `voucher_rules` SET `name` = 'Pelanggan setia: belanja Rp 1.500.000' WHERE `name` = 'Pelanggan setia: 15 produk' AND `threshold_amount` = 1500000;
