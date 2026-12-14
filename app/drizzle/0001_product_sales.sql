CREATE TABLE `product_sales` (
	`product_id` int NOT NULL,
	`sold` int NOT NULL DEFAULT 0,
	CONSTRAINT `product_sales_product_id` PRIMARY KEY(`product_id`)
);
--> statement-breakpoint
ALTER TABLE `product_sales` ADD CONSTRAINT `product_sales_product_id_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE cascade ON UPDATE no action;