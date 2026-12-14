import {
	mysqlTable,
	int,
	bigint,
	boolean,
	varchar,
	text,
	index,
	uniqueIndex
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

const id = () => int('id').primaryKey().autoincrement();
/** Semua timestamp disimpan ISO-8601 UTC ('2026-11-14T04:16:11.123Z') agar urutan string = urutan waktu. */
export const NOW_ISO = sql`(concat(left(date_format(utc_timestamp(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z'))`;
const nowIso = () => new Date().toISOString();
// $defaultFn/$onUpdateFn dijalankan aplikasi; DEFAULT di DDL hanya cadangan untuk SQL manual
const isoAt = (name: string) => varchar(name, { length: 24 });
const createdAt = () => isoAt('created_at').notNull().default(NOW_ISO).$defaultFn(nowIso);
const updatedAt = () =>
	isoAt('updated_at').notNull().default(NOW_ISO).$defaultFn(nowIso).$onUpdateFn(nowIso);

export const ORDER_STATUS = [
	'menunggu_pembayaran',
	'menunggu_konfirmasi',
	'diproses',
	'dikirim',
	'selesai',
	'dibatalkan'
] as const;

/* ---------- 1. Pengguna (users & sessions) ---------- */
export const users = mysqlTable(
	'users',
	{
		id: id(),
		name: text('name').notNull(),
		email: varchar('email', { length: 255 }).notNull(),
		phone: text('phone'),
		// Teks alamat lengkap gabungan (tampilan admin / data lama); sumber utamanya kolom address_* di bawah
		address: text('address'),
		addressProvince: text('address_province'),
		addressCity: text('address_city'),
		addressDistrict: text('address_district'),
		addressVillage: text('address_village'),
		addressDetail: text('address_detail'),
		addressPostalCode: text('address_postal_code'),
		// Kode desa/kelurahan (Kemendagri, mis. 32.13.01.2001): memuat kode kecamatan, kota, dan provinsinya
		addressVillageCode: text('address_village_code'),
		passwordHash: text('password_hash').notNull(),
		role: varchar('role', { length: 30, enum: ['owner', 'admin', 'konsumen'] })
			.notNull()
			.default('konsumen'),
		isActive: boolean('is_active').notNull().default(true),
		mustChangePassword: boolean('must_change_password').notNull().default(false),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_users_email').on(t.email), index('idx_users_role').on(t.role)]
);

export const sessions = mysqlTable(
	'sessions',
	{
		id: varchar('id', { length: 64 }).primaryKey(), // sha256(token)
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: varchar('expires_at', { length: 24 }).notNull(),
		createdAt: createdAt()
	},
	(t) => [index('idx_sessions_user').on(t.userId)]
);

/** Token lupa password (hanya hash-nya yang disimpan); sekali pakai dan kedaluwarsa. */
export const passwordResets = mysqlTable(
	'password_resets',
	{
		id: id(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: varchar('token_hash', { length: 64 }).notNull(), // sha256(token)
		expiresAt: varchar('expires_at', { length: 24 }).notNull(),
		usedAt: varchar('used_at', { length: 24 }),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('uq_pwreset_token').on(t.tokenHash), index('idx_pwreset_user').on(t.userId)]
);

/* ---------- 2. Katalog (kategori, produk, bundling) ---------- */
export const categories = mysqlTable(
	'categories',
	{
		id: id(),
		name: text('name').notNull(),
		slug: varchar('slug', { length: 255 }).notNull(),
		description: text('description'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('uq_categories_slug').on(t.slug)]
);

export const products = mysqlTable(
	'products',
	{
		id: id(),
		categoryId: int('category_id').references(() => categories.id, { onDelete: 'set null' }),
		name: text('name').notNull(),
		slug: varchar('slug', { length: 255 }).notNull(),
		description: text('description'),
		price: int('price').notNull(),
		stock: int('stock').notNull().default(0),
		// Berat satuan (gram) untuk hitung ongkir; paket bundling = jumlah berat komponennya
		weightGrams: int('weight_grams').notNull().default(300),
		imageUrl: text('image_url'),
		isBundleable: boolean('is_bundleable').notNull().default(true),
		// false = produk eksklusif: tidak ikut dihitung untuk potongan voucher (paket bundling selalu tak berlaku voucher)
		voucherEligible: boolean('voucher_eligible').notNull().default(true),
		isActive: boolean('is_active').notNull().default(true),
		deletedAt: varchar('deleted_at', { length: 24 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_products_slug').on(t.slug),
		index('idx_products_category').on(t.categoryId)
	]
);

/**
 * Promo produk (harga coret): satu promo per produk, berlaku selama aktif dan dalam periode. Produk isi paket bundling
 * dan paket bundling sendiri tidak boleh dipromo (dijaga aplikasi di `promos.ts` dan validasi bundling).
 */
export const productPromos = mysqlTable(
	'product_promos',
	{
		id: id(),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		type: varchar('type', { length: 30, enum: ['percent', 'fixed'] }).notNull(), // percent: 1–90 · fixed: potongan Rp
		value: int('value').notNull(),
		startsAt: varchar('starts_at', { length: 24 }),
		endsAt: varchar('ends_at', { length: 24 }),
		isActive: boolean('is_active').notNull().default(true),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_product_promo_product').on(t.productId)]
);

/**
 * Jumlah terjual per produk (agregat pesanan terbayar), disegarkan berkala oleh `refreshProductSales`
 * (recommendations.ts). Halaman publik membaca tabel kecil ini, bukan menghitung ulang seluruh `order_items`
 * di setiap permintaan (biayanya tumbuh sebanding jumlah pesanan). Produk tanpa penjualan tidak punya baris.
 */
export const productSales = mysqlTable('product_sales', {
	productId: int('product_id')
		.primaryKey()
		.references(() => products.id, { onDelete: 'cascade' }),
	sold: int('sold').notNull().default(0)
});

/**
 * Galeri foto produk (satu produk bisa memiliki banyak foto).
 * `products.imageUrl` tetap disimpan sebagai foto utama (thumbnail katalog & kompatibilitas).
 */
export const productImages = mysqlTable(
	'product_images',
	{
		id: id(),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		imageUrl: text('image_url').notNull(),
		sortOrder: int('sort_order').notNull().default(0),
		createdAt: createdAt()
	},
	(t) => [index('idx_product_images_product').on(t.productId)]
);

/**
 * Ukuran produk (S/M/L/XL, 30/32, dst.) dengan stok masing-masing. Produk tanpa baris di sini = tanpa ukuran.
 * Invarian: untuk produk ber-ukuran, `products.stock` = SUM(product_sizes.stock) (dijaga di lib/server/stock.ts).
 */
export const productSizes = mysqlTable(
	'product_sizes',
	{
		id: id(),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		label: varchar('label', { length: 100 }).notNull(),
		stock: int('stock').notNull().default(0),
		sortOrder: int('sort_order').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_product_size').on(t.productId, t.label)]
);

export const bundles = mysqlTable(
	'bundles',
	{
		id: id(),
		name: text('name').notNull(),
		slug: varchar('slug', { length: 255 }).notNull(),
		description: text('description'),
		price: int('price').notNull(),
		stock: int('stock').notNull().default(0),
		imageUrl: text('image_url'),
		isActive: boolean('is_active').notNull().default(true),
		deletedAt: varchar('deleted_at', { length: 24 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_bundles_slug').on(t.slug)]
);

export const bundleItems = mysqlTable(
	'bundle_items',
	{
		id: id(),
		bundleId: int('bundle_id')
			.notNull()
			.references(() => bundles.id, { onDelete: 'cascade' }),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'restrict' }),
		quantity: int('quantity').notNull().default(1)
	},
	(t) => [uniqueIndex('uq_bundle_product').on(t.bundleId, t.productId)]
);

/* ---------- 3. Keranjang (carts & cart_items) ---------- */
export const carts = mysqlTable(
	'carts',
	{
		id: id(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_carts_user').on(t.userId)]
);

export const cartItems = mysqlTable(
	'cart_items',
	{
		id: id(),
		cartId: int('cart_id')
			.notNull()
			.references(() => carts.id, { onDelete: 'cascade' }),
		productId: int('product_id').references(() => products.id, { onDelete: 'cascade' }),
		bundleId: int('bundle_id').references(() => bundles.id, { onDelete: 'cascade' }),
		quantity: int('quantity').notNull().default(1),
		// Produk: label ukuran ('' = tanpa ukuran). Bundling: pilihan ukuran komponen, mis. "12:L|15:M".
		size: varchar('size', { length: 100 }).notNull().default(''),
		// Dicentang di halaman keranjang = ikut checkout. Yang tidak dicentang tetap tersimpan di keranjang.
		isSelected: boolean('is_selected').notNull().default(true)
	},
	(t) => [
		index('idx_ci_cart').on(t.cartId),
		// cegah baris ganda per produk+ukuran / bundling+pilihan (NULL boleh berulang di SQLite)
		uniqueIndex('uq_ci_product').on(t.cartId, t.productId, t.size),
		uniqueIndex('uq_ci_bundle').on(t.cartId, t.bundleId, t.size)
	]
);

/* ---------- 3b. Favorit (wishlist) ---------- */
/** Produk yang disimpan konsumen; satu baris per (pengguna, produk). Ikut terhapus bersama pengguna/produk. */
export const wishlists = mysqlTable(
	'wishlists',
	{
		id: id(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('uq_wishlist_user_product').on(t.userId, t.productId),
		index('idx_wishlist_user').on(t.userId, t.createdAt)
	]
);

/* ---------- 4. Pesanan, Item & Snapshot Komponen ---------- */
export const orders = mysqlTable(
	'orders',
	{
		id: id(),
		code: varchar('code', { length: 64 }).notNull(), // DWN-261114-XXXX
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'restrict' }),
		status: varchar('status', { length: 30, enum: ORDER_STATUS })
			.notNull()
			.default('menunggu_pembayaran'),
		subtotal: int('subtotal').notNull(),
		shippingCost: int('shipping_cost').notNull().default(0),
		// Potongan voucher (Rp). `subtotal` tetap harga kotor barang; total = subtotal - discount + shippingCost
		discount: int('discount').notNull().default(0),
		voucherCode: text('voucher_code'),
		// Voucher gratis ongkir / potongan ongkir (terpisah dari diskon barang). total = subtotal − discount + shippingCost − shippingDiscount
		shippingDiscount: int('shipping_discount').notNull().default(0),
		shippingVoucherCode: text('shipping_voucher_code'),
		total: int('total').notNull(),
		recipientName: text('recipient_name').notNull(),
		recipientPhone: text('recipient_phone').notNull(),
		shippingAddress: text('shipping_address').notNull(),
		// Jejak tujuan & layanan kirim yang dipilih (null pada pesanan lama / ongkir flat)
		shippingPostalCode: text('shipping_postal_code'),
		shippingVillageCode: text('shipping_village_code'),
		shippingService: text('shipping_service'), // mis. "JNE Reguler"
		shippingEtd: text('shipping_etd'), // mis. "2-3 hari"
		notes: text('notes'),
		expiresAt: varchar('expires_at', { length: 24 }),
		cancelReason: text('cancel_reason'),
		cancelledAt: varchar('cancelled_at', { length: 24 }),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_orders_code').on(t.code),
		index('idx_orders_user').on(t.userId),
		index('idx_orders_status').on(t.status),
		index('idx_orders_created').on(t.createdAt)
	]
);

export const orderItems = mysqlTable(
	'order_items',
	{
		id: id(),
		orderId: int('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		itemType: varchar('item_type', { length: 30, enum: ['product', 'bundle'] }).notNull(),
		productId: int('product_id').references(() => products.id, { onDelete: 'set null' }),
		bundleId: int('bundle_id').references(() => bundles.id, { onDelete: 'set null' }),
		itemName: text('item_name').notNull(), // snapshot nama
		unitPrice: int('unit_price').notNull(), // snapshot harga
		quantity: int('quantity').notNull(),
		subtotal: int('subtotal').notNull(),
		size: varchar('size', { length: 100 }).notNull().default('') // snapshot ukuran (bundling: pilihan komponen)
	},
	(t) => [index('idx_oi_order').on(t.orderId)]
);

export const orderItemComponents = mysqlTable(
	'order_item_components',
	{
		id: id(),
		orderItemId: int('order_item_id')
			.notNull()
			.references(() => orderItems.id, { onDelete: 'cascade' }),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'restrict' }),
		quantity: int('quantity').notNull(), // total unit fisik produk
		size: varchar('size', { length: 100 }).notNull().default('') // ukuran komponen yang dipotong stoknya
	},
	(t) => [index('idx_oic_item').on(t.orderItemId)]
);

/* ---------- 4b. Ulasan produk ---------- */
/** Satu ulasan per (pesanan, produk); hanya pembeli dari pesanan berstatus `selesai` yang boleh menulis. */
export const reviews = mysqlTable(
	'reviews',
	{
		id: id(),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		orderId: int('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		rating: int('rating').notNull(), // 1–5 (divalidasi di aplikasi)
		comment: text('comment'),
		isVisible: boolean('is_visible').notNull().default(true), // moderasi admin
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_review_order_product').on(t.orderId, t.productId),
		index('idx_reviews_product').on(t.productId, t.isVisible),
		index('idx_reviews_user').on(t.userId)
	]
);

/* ---------- 5. Pembayaran & Pengiriman ---------- */
export const payments = mysqlTable(
	'payments',
	{
		id: id(),
		orderId: int('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		// 'transfer_bank' (bukti diunggah, diverifikasi admin) atau grup gateway: 'ewallet' | 'qris' | 'va' | 'minimarket'
		method: varchar('method', { length: 30 }).notNull().default('transfer_bank'),
		amount: int('amount').notNull(),
		proofUrl: text('proof_url'),
		// ---- khusus pembayaran online (Midtrans); NULL untuk transfer manual ----
		gatewayOrderId: varchar('gateway_order_id', { length: 100 }), // order_id unik per percobaan: "<kode>-<n>"
		gatewayType: text('gateway_type'), // payment_type dari Midtrans: gopay, qris, bank_transfer, cstore, …
		gatewayTxId: text('gateway_tx_id'), // transaction_id dari Midtrans
		paymentCode: text('payment_code'), // nomor VA / kode bayar minimarket / bill key
		redirectUrl: text('redirect_url'), // halaman bayar Midtrans (Snap)
		expiresAt: varchar('expires_at', { length: 24 }), // batas bayar transaksi di gateway
		status: varchar('status', {
			length: 30,
			enum: ['menunggu', 'dikonfirmasi', 'ditolak', 'dikembalikan']
		})
			.notNull()
			.default('menunggu'),
		note: text('note'),
		confirmedBy: int('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
		confirmedAt: varchar('confirmed_at', { length: 24 }),
		createdAt: createdAt()
	},
	(t) => [
		index('idx_pay_order').on(t.orderId),
		index('idx_pay_status').on(t.status),
		uniqueIndex('uq_pay_gateway_order').on(t.gatewayOrderId)
	]
);

/**
 * Transaksi payment gateway SIMULASI (mode PAYMENT_SIMULATOR, pengganti Midtrans untuk demo).
 * Satu baris per percobaan bayar online; tidak dipakai bila Midtrans asli terkonfigurasi.
 */
export const paymentSimulations = mysqlTable(
	'payment_simulations',
	{
		id: id(),
		gatewayOrderId: varchar('gateway_order_id', { length: 100 }).notNull(), // = payments.gateway_order_id
		token: varchar('token', { length: 100 }).notNull(), // rahasia di URL halaman bayar simulasi
		amount: int('amount').notNull(),
		method: varchar('method', { length: 30 }).notNull(), // grup: ewallet | qris | va | minimarket
		channel: text('channel'), // saluran yang dipilih pelanggan (gopay, bca_va, indomaret, …); NULL = belum memilih
		paymentCode: text('payment_code'), // nomor VA / kode bayar yang dibangkitkan simulator
		status: varchar('status', {
			length: 30,
			enum: ['pending', 'settlement', 'deny', 'expire', 'cancel']
		})
			.notNull()
			.default('pending'),
		expiresAt: varchar('expires_at', { length: 24 }).notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_sim_gateway_order').on(t.gatewayOrderId),
		uniqueIndex('uq_sim_token').on(t.token)
	]
);

export const shipments = mysqlTable(
	'shipments',
	{
		id: id(),
		orderId: int('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		courier: text('courier'),
		trackingNumber: text('tracking_number'),
		status: varchar('status', { length: 30, enum: ['belum_dikirim', 'dikirim', 'diterima'] })
			.notNull()
			.default('belum_dikirim'),
		note: text('note'),
		shippedAt: varchar('shipped_at', { length: 24 }),
		deliveredAt: varchar('delivered_at', { length: 24 }),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('uq_ship_order').on(t.orderId)]
);

/* ---------- 6. Pembelian (Restock) & Mutasi Stok ---------- */
export const purchases = mysqlTable(
	'purchases',
	{
		id: id(),
		code: varchar('code', { length: 64 }).notNull(), // PBL-261114-001
		supplierName: text('supplier_name'),
		purchaseDate: varchar('purchase_date', { length: 24 }).notNull(),
		totalCost: int('total_cost').notNull().default(0),
		note: text('note'),
		// dipesan = barang belum tiba (stok BELUM naik); diterima = stok sudah naik; dibatalkan = selesai/dibatalkan
		status: varchar('status', { length: 30, enum: ['dipesan', 'diterima', 'dibatalkan'] })
			.notNull()
			.default('diterima'),
		receivedAt: varchar('received_at', { length: 24 }),
		cancelledAt: varchar('cancelled_at', { length: 24 }),
		cancelNote: text('cancel_note'),
		createdBy: int('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('uq_purchases_code').on(t.code)]
);

export const purchaseItems = mysqlTable(
	'purchase_items',
	{
		id: id(),
		purchaseId: int('purchase_id')
			.notNull()
			.references(() => purchases.id, { onDelete: 'cascade' }),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'restrict' }),
		quantity: int('quantity').notNull(),
		unitCost: int('unit_cost').notNull().default(0),
		size: varchar('size', { length: 100 }).notNull().default('')
	},
	(t) => [index('idx_pi_purchase').on(t.purchaseId)]
);

export const stockMovements = mysqlTable(
	'stock_movements',
	{
		id: id(),
		productId: int('product_id').references(() => products.id, { onDelete: 'set null' }),
		bundleId: int('bundle_id').references(() => bundles.id, { onDelete: 'set null' }),
		type: varchar('type', {
			length: 30,
			enum: ['pembelian', 'penjualan', 'pembatalan', 'penyesuaian']
		}).notNull(),
		size: varchar('size', { length: 100 }), // ukuran yang bergerak (null = produk tanpa ukuran / bundling)
		quantityChange: int('quantity_change').notNull(),
		stockAfter: int('stock_after'), // stok setelah gerakan: per ukuran bila `size` terisi
		referenceType: text('reference_type'),
		referenceId: int('reference_id'),
		note: text('note'),
		createdBy: int('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: createdAt()
	},
	(t) => [index('idx_sm_product').on(t.productId), index('idx_sm_created').on(t.createdAt)]
);

/* ---------- 7. Aktivitas, Pengaturan & Keamanan ---------- */
export const activityLogs = mysqlTable(
	'activity_logs',
	{
		id: id(),
		userId: int('user_id').references(() => users.id, { onDelete: 'set null' }),
		action: varchar('action', { length: 100 }).notNull(),
		entity: text('entity'),
		entityId: int('entity_id'),
		description: text('description').notNull(),
		createdAt: createdAt()
	},
	(t) => [index('idx_al_created').on(t.createdAt), index('idx_al_action').on(t.action)]
);

export const settings = mysqlTable('settings', {
	key: varchar('key', { length: 150 }).primaryKey(),
	value: text('value').notNull(),
	updatedAt: updatedAt()
});

export const loginAttempts = mysqlTable(
	'login_attempts',
	{
		id: id(),
		identifier: varchar('identifier', { length: 255 }).notNull(),
		createdAt: createdAt()
	},
	(t) => [index('idx_la_ident').on(t.identifier, t.createdAt)]
);

/** Hitungan rate limit (jendela geser) yang dibagi antar-proses/instance yang memakai database yang sama. */
export const rateHits = mysqlTable(
	'rate_hits',
	{
		id: id(),
		key: varchar('key', { length: 150 }).notNull(),
		at: bigint('at', { mode: 'number' }).notNull() // epoch ms (melebihi int 32-bit)
	},
	(t) => [index('idx_rate_key_at').on(t.key, t.at)]
);

/** Foto yang dilampirkan pembeli pada ulasan (maks. 3 per ulasan; dicek di aplikasi). */
export const reviewImages = mysqlTable(
	'review_images',
	{
		id: id(),
		reviewId: int('review_id')
			.notNull()
			.references(() => reviews.id, { onDelete: 'cascade' }),
		imageUrl: text('image_url').notNull(),
		sortOrder: int('sort_order').notNull().default(0),
		createdAt: createdAt()
	},
	(t) => [index('idx_review_images_review').on(t.reviewId)]
);

/** Permintaan "kabari saya saat stok tersedia lagi" (size '' = produk tanpa ukuran / seluruh produk). */
export const stockSubscriptions = mysqlTable(
	'stock_subscriptions',
	{
		id: id(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		productId: int('product_id')
			.notNull()
			.references(() => products.id, { onDelete: 'cascade' }),
		size: varchar('size', { length: 100 }).notNull().default(''),
		notifiedAt: varchar('notified_at', { length: 24 }), // null = masih menunggu
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('uq_stock_sub').on(t.userId, t.productId, t.size),
		index('idx_stock_sub_pending').on(t.notifiedAt, t.productId)
	]
);

/**
 * Aturan penerbitan voucher PRIBADI (diatur admin): `welcome` = diberikan sekali saat pengguna baru mendaftar;
 * `milestone` = diberikan saat TOTAL BELANJA (Rp, nilai produk setelah diskon, tanpa ongkir) pada pesanan SELESAI
 * milik pengguna melewati `thresholdAmount` (sekali saja, atau berulang dengan target makin tinggi bila `repeat`, lihat `milestoneTarget`). Nilai hadiah disalin ke voucher saat diterbitkan,
 * jadi mengubah aturan tidak mengubah voucher yang sudah dimiliki pelanggan.
 */
export const voucherRules = mysqlTable(
	'voucher_rules',
	{
		id: id(),
		name: text('name').notNull(),
		kind: varchar('kind', { length: 30, enum: ['welcome', 'milestone'] }).notNull(),
		thresholdAmount: int('threshold_amount'), // hanya milestone: total belanja (Rp) yang harus tercapai
		repeat: boolean('repeat').notNull().default(false),
		type: varchar('type', { length: 30, enum: ['percent', 'fixed'] }).notNull(),
		value: int('value').notNull(),
		minSubtotal: int('min_subtotal').notNull().default(0),
		maxDiscount: int('max_discount'),
		validDays: int('valid_days').notNull().default(30), // masa berlaku voucher sejak diterbitkan
		isActive: boolean('is_active').notNull().default(true),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [index('idx_voucher_rules_kind').on(t.kind, t.isActive)]
);

/** Voucher/promo diskon. `usedCount` naik saat pesanan dibuat dan turun lagi bila pesanan dibatalkan. */
export const vouchers = mysqlTable(
	'vouchers',
	{
		id: id(),
		code: varchar('code', { length: 64 }).notNull(), // huruf besar, mis. HEMAT10
		description: text('description'),
		type: varchar('type', { length: 30, enum: ['percent', 'fixed'] }).notNull(),
		value: int('value').notNull(), // percent: 1–100 · fixed: Rp
		minSubtotal: int('min_subtotal').notNull().default(0),
		maxDiscount: int('max_discount'), // batas potongan untuk percent (null = tanpa batas)
		startsAt: varchar('starts_at', { length: 24 }),
		endsAt: varchar('ends_at', { length: 24 }),
		usageLimit: int('usage_limit'), // total pemakaian (null = tanpa batas)
		usedCount: int('used_count').notNull().default(0),
		perUserLimit: int('per_user_limit').notNull().default(1),
		isActive: boolean('is_active').notNull().default(true),
		// Tampil sebagai banner promo di beranda pelanggan (voucher privat/tertarget: biarkan mati)
		showOnHome: boolean('show_on_home').notNull().default(false),
		// kind: 'discount' = potongan harga barang · 'shipping' = potongan ongkos kirim (gratis ongkir bila 100%)
		kind: varchar('kind', { length: 30, enum: ['discount', 'shipping'] })
			.notNull()
			.default('discount'),
		// true = tersedia & dipilihkan otomatis di checkout tanpa mengetik kode; false = hanya lewat kode
		autoApply: boolean('auto_apply').notNull().default(false),
		// Voucher pribadi: hanya `ownerUserId` yang boleh memakainya. Diterbitkan otomatis oleh `voucher_rules`;
		// (rule, pemilik, tahap) unik sehingga satu pencapaian tidak pernah menerbitkan voucher dua kali.
		ownerUserId: int('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
		ruleId: int('rule_id').references(() => voucherRules.id, { onDelete: 'restrict' }),
		milestone: int('milestone'), // welcome = 0; milestone sekali = 1; berulang = hadiah ke-k (target ke-k = t·k(k+1)/2)
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('uq_vouchers_code').on(t.code),
		uniqueIndex('uq_voucher_grant').on(t.ruleId, t.ownerUserId, t.milestone),
		index('idx_vouchers_owner').on(t.ownerUserId)
	]
);

/** Satu baris per pesanan yang memakai voucher (dihapus bila pesanan dibatalkan agar kuota kembali). */
export const voucherRedemptions = mysqlTable(
	'voucher_redemptions',
	{
		id: id(),
		voucherId: int('voucher_id')
			.notNull()
			.references(() => vouchers.id, { onDelete: 'restrict' }),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		orderId: int('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		createdAt: createdAt()
	},
	(t) => [
		// satu pesanan boleh memakai dua voucher (diskon barang + gratis ongkir), tetapi tidak voucher yang sama dua kali
		uniqueIndex('uq_redemption_order_voucher').on(t.orderId, t.voucherId),
		index('idx_redemption_order').on(t.orderId),
		index('idx_redemption_voucher_user').on(t.voucherId, t.userId)
	]
);
