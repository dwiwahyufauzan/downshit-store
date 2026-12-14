CREATE TABLE `activity_logs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int,
	`action` varchar(100) NOT NULL,
	`entity` text,
	`entity_id` int,
	`description` text NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `activity_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `bundle_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bundle_id` int NOT NULL,
	`product_id` int NOT NULL,
	`quantity` int NOT NULL DEFAULT 1,
	CONSTRAINT `bundle_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_bundle_product` UNIQUE(`bundle_id`,`product_id`)
);
--> statement-breakpoint
CREATE TABLE `bundles` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`description` text,
	`price` int NOT NULL,
	`stock` int NOT NULL DEFAULT 0,
	`image_url` text,
	`is_active` boolean NOT NULL DEFAULT true,
	`deleted_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `bundles_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_bundles_slug` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `cart_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`cart_id` int NOT NULL,
	`product_id` int,
	`bundle_id` int,
	`quantity` int NOT NULL DEFAULT 1,
	`size` varchar(100) NOT NULL DEFAULT '',
	`is_selected` boolean NOT NULL DEFAULT true,
	CONSTRAINT `cart_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_ci_product` UNIQUE(`cart_id`,`product_id`,`size`),
	CONSTRAINT `uq_ci_bundle` UNIQUE(`cart_id`,`bundle_id`,`size`)
);
--> statement-breakpoint
CREATE TABLE `carts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `carts_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_carts_user` UNIQUE(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`description` text,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_categories_slug` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`identifier` varchar(255) NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `login_attempts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `order_item_components` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_item_id` int NOT NULL,
	`product_id` int NOT NULL,
	`quantity` int NOT NULL,
	`size` varchar(100) NOT NULL DEFAULT '',
	CONSTRAINT `order_item_components_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `order_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`item_type` varchar(30) NOT NULL,
	`product_id` int,
	`bundle_id` int,
	`item_name` text NOT NULL,
	`unit_price` int NOT NULL,
	`quantity` int NOT NULL,
	`subtotal` int NOT NULL,
	`size` varchar(100) NOT NULL DEFAULT '',
	CONSTRAINT `order_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `orders` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(64) NOT NULL,
	`user_id` int NOT NULL,
	`status` varchar(30) NOT NULL DEFAULT 'menunggu_pembayaran',
	`subtotal` int NOT NULL,
	`shipping_cost` int NOT NULL DEFAULT 0,
	`discount` int NOT NULL DEFAULT 0,
	`voucher_code` text,
	`shipping_discount` int NOT NULL DEFAULT 0,
	`shipping_voucher_code` text,
	`total` int NOT NULL,
	`recipient_name` text NOT NULL,
	`recipient_phone` text NOT NULL,
	`shipping_address` text NOT NULL,
	`shipping_postal_code` text,
	`shipping_village_code` text,
	`shipping_service` text,
	`shipping_etd` text,
	`notes` text,
	`expires_at` varchar(24),
	`cancel_reason` text,
	`cancelled_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_orders_code` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `password_resets` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`token_hash` varchar(64) NOT NULL,
	`expires_at` varchar(24) NOT NULL,
	`used_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `password_resets_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_pwreset_token` UNIQUE(`token_hash`)
);
--> statement-breakpoint
CREATE TABLE `payment_simulations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`gateway_order_id` varchar(100) NOT NULL,
	`token` varchar(100) NOT NULL,
	`amount` int NOT NULL,
	`method` varchar(30) NOT NULL,
	`channel` text,
	`payment_code` text,
	`status` varchar(30) NOT NULL DEFAULT 'pending',
	`expires_at` varchar(24) NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `payment_simulations_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_sim_gateway_order` UNIQUE(`gateway_order_id`),
	CONSTRAINT `uq_sim_token` UNIQUE(`token`)
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`method` varchar(30) NOT NULL DEFAULT 'transfer_bank',
	`amount` int NOT NULL,
	`proof_url` text,
	`gateway_order_id` varchar(100),
	`gateway_type` text,
	`gateway_tx_id` text,
	`payment_code` text,
	`redirect_url` text,
	`expires_at` varchar(24),
	`status` varchar(30) NOT NULL DEFAULT 'menunggu',
	`note` text,
	`confirmed_by` int,
	`confirmed_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_pay_gateway_order` UNIQUE(`gateway_order_id`)
);
--> statement-breakpoint
CREATE TABLE `product_images` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int NOT NULL,
	`image_url` text NOT NULL,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `product_images_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `product_promos` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int NOT NULL,
	`type` varchar(30) NOT NULL,
	`value` int NOT NULL,
	`starts_at` varchar(24),
	`ends_at` varchar(24),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `product_promos_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_product_promo_product` UNIQUE(`product_id`)
);
--> statement-breakpoint
CREATE TABLE `product_sizes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int NOT NULL,
	`label` varchar(100) NOT NULL,
	`stock` int NOT NULL DEFAULT 0,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `product_sizes_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_product_size` UNIQUE(`product_id`,`label`)
);
--> statement-breakpoint
CREATE TABLE `products` (
	`id` int AUTO_INCREMENT NOT NULL,
	`category_id` int,
	`name` text NOT NULL,
	`slug` varchar(255) NOT NULL,
	`description` text,
	`price` int NOT NULL,
	`stock` int NOT NULL DEFAULT 0,
	`weight_grams` int NOT NULL DEFAULT 300,
	`image_url` text,
	`is_bundleable` boolean NOT NULL DEFAULT true,
	`voucher_eligible` boolean NOT NULL DEFAULT true,
	`is_active` boolean NOT NULL DEFAULT true,
	`deleted_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `products_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_products_slug` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `purchase_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`purchase_id` int NOT NULL,
	`product_id` int NOT NULL,
	`quantity` int NOT NULL,
	`unit_cost` int NOT NULL DEFAULT 0,
	`size` varchar(100) NOT NULL DEFAULT '',
	CONSTRAINT `purchase_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `purchases` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(64) NOT NULL,
	`supplier_name` text,
	`purchase_date` varchar(24) NOT NULL,
	`total_cost` int NOT NULL DEFAULT 0,
	`note` text,
	`status` varchar(30) NOT NULL DEFAULT 'diterima',
	`received_at` varchar(24),
	`cancelled_at` varchar(24),
	`cancel_note` text,
	`created_by` int,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `purchases_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_purchases_code` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `rate_hits` (
	`id` int AUTO_INCREMENT NOT NULL,
	`key` varchar(150) NOT NULL,
	`at` bigint NOT NULL,
	CONSTRAINT `rate_hits_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `review_images` (
	`id` int AUTO_INCREMENT NOT NULL,
	`review_id` int NOT NULL,
	`image_url` text NOT NULL,
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `review_images_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int NOT NULL,
	`user_id` int NOT NULL,
	`order_id` int NOT NULL,
	`rating` int NOT NULL,
	`comment` text,
	`is_visible` boolean NOT NULL DEFAULT true,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `reviews_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_review_order_product` UNIQUE(`order_id`,`product_id`)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` varchar(64) NOT NULL,
	`user_id` int NOT NULL,
	`expires_at` varchar(24) NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` varchar(150) NOT NULL,
	`value` text NOT NULL,
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `settings_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `shipments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`order_id` int NOT NULL,
	`courier` text,
	`tracking_number` text,
	`status` varchar(30) NOT NULL DEFAULT 'belum_dikirim',
	`note` text,
	`shipped_at` varchar(24),
	`delivered_at` varchar(24),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `shipments_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_ship_order` UNIQUE(`order_id`)
);
--> statement-breakpoint
CREATE TABLE `stock_movements` (
	`id` int AUTO_INCREMENT NOT NULL,
	`product_id` int,
	`bundle_id` int,
	`type` varchar(30) NOT NULL,
	`size` varchar(100),
	`quantity_change` int NOT NULL,
	`stock_after` int,
	`reference_type` text,
	`reference_id` int,
	`note` text,
	`created_by` int,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `stock_movements_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `stock_subscriptions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`product_id` int NOT NULL,
	`size` varchar(100) NOT NULL DEFAULT '',
	`notified_at` varchar(24),
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `stock_subscriptions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_stock_sub` UNIQUE(`user_id`,`product_id`,`size`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` text NOT NULL,
	`email` varchar(255) NOT NULL,
	`phone` text,
	`address` text,
	`address_province` text,
	`address_city` text,
	`address_district` text,
	`address_village` text,
	`address_detail` text,
	`address_postal_code` text,
	`address_village_code` text,
	`password_hash` text NOT NULL,
	`role` varchar(30) NOT NULL DEFAULT 'konsumen',
	`is_active` boolean NOT NULL DEFAULT true,
	`must_change_password` boolean NOT NULL DEFAULT false,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_users_email` UNIQUE(`email`)
);
--> statement-breakpoint
CREATE TABLE `voucher_redemptions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`voucher_id` int NOT NULL,
	`user_id` int NOT NULL,
	`order_id` int NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `voucher_redemptions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_redemption_order_voucher` UNIQUE(`order_id`,`voucher_id`)
);
--> statement-breakpoint
CREATE TABLE `voucher_rules` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` varchar(30) NOT NULL,
	`threshold_amount` int,
	`repeat` boolean NOT NULL DEFAULT false,
	`type` varchar(30) NOT NULL,
	`value` int NOT NULL,
	`min_subtotal` int NOT NULL DEFAULT 0,
	`max_discount` int,
	`valid_days` int NOT NULL DEFAULT 30,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `voucher_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `vouchers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(64) NOT NULL,
	`description` text,
	`type` varchar(30) NOT NULL,
	`value` int NOT NULL,
	`min_subtotal` int NOT NULL DEFAULT 0,
	`max_discount` int,
	`starts_at` varchar(24),
	`ends_at` varchar(24),
	`usage_limit` int,
	`used_count` int NOT NULL DEFAULT 0,
	`per_user_limit` int NOT NULL DEFAULT 1,
	`is_active` boolean NOT NULL DEFAULT true,
	`show_on_home` boolean NOT NULL DEFAULT false,
	`kind` varchar(30) NOT NULL DEFAULT 'discount',
	`auto_apply` boolean NOT NULL DEFAULT false,
	`owner_user_id` int,
	`rule_id` int,
	`milestone` int,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	`updated_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `vouchers_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_vouchers_code` UNIQUE(`code`),
	CONSTRAINT `uq_voucher_grant` UNIQUE(`rule_id`,`owner_user_id`,`milestone`)
);
--> statement-breakpoint
CREATE TABLE `wishlists` (
	`id` int AUTO_INCREMENT NOT NULL,
	`user_id` int NOT NULL,
	`product_id` int NOT NULL,
	`created_at` varchar(24) NOT NULL DEFAULT (concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z')),
	CONSTRAINT `wishlists_id` PRIMARY KEY(`id`),
	CONSTRAINT `uq_wishlist_user_product` UNIQUE(`user_id`,`product_id`)
);
--> statement-breakpoint
ALTER TABLE `activity_logs` ADD CONSTRAINT `activity_logs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bundle_items` ADD CONSTRAINT `bundle_items_bundle_id_bundles_id_fk` FOREIGN KEY (`bundle_id`) REFERENCES `bundles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bundle_items` ADD CONSTRAINT `bundle_items_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cart_items` ADD CONSTRAINT `cart_items_cart_id_carts_id_fk` FOREIGN KEY (`cart_id`) REFERENCES `carts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cart_items` ADD CONSTRAINT `cart_items_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `cart_items` ADD CONSTRAINT `cart_items_bundle_id_bundles_id_fk` FOREIGN KEY (`bundle_id`) REFERENCES `bundles`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `carts` ADD CONSTRAINT `carts_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_item_components` ADD CONSTRAINT `order_item_components_order_item_id_order_items_id_fk` FOREIGN KEY (`order_item_id`) REFERENCES `order_items`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_item_components` ADD CONSTRAINT `order_item_components_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_bundle_id_bundles_id_fk` FOREIGN KEY (`bundle_id`) REFERENCES `bundles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `orders` ADD CONSTRAINT `orders_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `password_resets` ADD CONSTRAINT `password_resets_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_confirmed_by_users_id_fk` FOREIGN KEY (`confirmed_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `product_images` ADD CONSTRAINT `product_images_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `product_promos` ADD CONSTRAINT `product_promos_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `product_sizes` ADD CONSTRAINT `product_sizes_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `products` ADD CONSTRAINT `products_category_id_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchase_items` ADD CONSTRAINT `purchase_items_purchase_id_purchases_id_fk` FOREIGN KEY (`purchase_id`) REFERENCES `purchases`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchase_items` ADD CONSTRAINT `purchase_items_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `purchases` ADD CONSTRAINT `purchases_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `review_images` ADD CONSTRAINT `review_images_review_id_reviews_id_fk` FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `shipments` ADD CONSTRAINT `shipments_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_movements` ADD CONSTRAINT `stock_movements_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_movements` ADD CONSTRAINT `stock_movements_bundle_id_bundles_id_fk` FOREIGN KEY (`bundle_id`) REFERENCES `bundles`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_movements` ADD CONSTRAINT `stock_movements_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_subscriptions` ADD CONSTRAINT `stock_subscriptions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_subscriptions` ADD CONSTRAINT `stock_subscriptions_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `voucher_redemptions` ADD CONSTRAINT `voucher_redemptions_voucher_id_vouchers_id_fk` FOREIGN KEY (`voucher_id`) REFERENCES `vouchers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `voucher_redemptions` ADD CONSTRAINT `voucher_redemptions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `voucher_redemptions` ADD CONSTRAINT `voucher_redemptions_order_id_orders_id_fk` FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vouchers` ADD CONSTRAINT `vouchers_owner_user_id_users_id_fk` FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vouchers` ADD CONSTRAINT `vouchers_rule_id_voucher_rules_id_fk` FOREIGN KEY (`rule_id`) REFERENCES `voucher_rules`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wishlists` ADD CONSTRAINT `wishlists_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wishlists` ADD CONSTRAINT `wishlists_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `idx_al_created` ON `activity_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_al_action` ON `activity_logs` (`action`);--> statement-breakpoint
CREATE INDEX `idx_ci_cart` ON `cart_items` (`cart_id`);--> statement-breakpoint
CREATE INDEX `idx_la_ident` ON `login_attempts` (`identifier`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_oic_item` ON `order_item_components` (`order_item_id`);--> statement-breakpoint
CREATE INDEX `idx_oi_order` ON `order_items` (`order_id`);--> statement-breakpoint
CREATE INDEX `idx_orders_user` ON `orders` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_orders_status` ON `orders` (`status`);--> statement-breakpoint
CREATE INDEX `idx_orders_created` ON `orders` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_pwreset_user` ON `password_resets` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_pay_order` ON `payments` (`order_id`);--> statement-breakpoint
CREATE INDEX `idx_pay_status` ON `payments` (`status`);--> statement-breakpoint
CREATE INDEX `idx_product_images_product` ON `product_images` (`product_id`);--> statement-breakpoint
CREATE INDEX `idx_products_category` ON `products` (`category_id`);--> statement-breakpoint
CREATE INDEX `idx_pi_purchase` ON `purchase_items` (`purchase_id`);--> statement-breakpoint
CREATE INDEX `idx_rate_key_at` ON `rate_hits` (`key`,`at`);--> statement-breakpoint
CREATE INDEX `idx_review_images_review` ON `review_images` (`review_id`);--> statement-breakpoint
CREATE INDEX `idx_reviews_product` ON `reviews` (`product_id`,`is_visible`);--> statement-breakpoint
CREATE INDEX `idx_reviews_user` ON `reviews` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_user` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_sm_product` ON `stock_movements` (`product_id`);--> statement-breakpoint
CREATE INDEX `idx_sm_created` ON `stock_movements` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_stock_sub_pending` ON `stock_subscriptions` (`notified_at`,`product_id`);--> statement-breakpoint
CREATE INDEX `idx_users_role` ON `users` (`role`);--> statement-breakpoint
CREATE INDEX `idx_redemption_order` ON `voucher_redemptions` (`order_id`);--> statement-breakpoint
CREATE INDEX `idx_redemption_voucher_user` ON `voucher_redemptions` (`voucher_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `idx_voucher_rules_kind` ON `voucher_rules` (`kind`,`is_active`);--> statement-breakpoint
CREATE INDEX `idx_vouchers_owner` ON `vouchers` (`owner_user_id`);--> statement-breakpoint
CREATE INDEX `idx_wishlist_user` ON `wishlists` (`user_id`,`created_at`);