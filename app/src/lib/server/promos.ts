/**
 * Promo produk (harga coret). Satu promo per produk (`product_promos`), berlaku selama aktif dan di dalam periode.
 *
 * Aturan:
 *  - Paket bundling TIDAK bisa dipromo, dan produk yang menjadi isi paket bundling (belum dihapus) juga tidak
 *    boleh masuk daftar promo; sebaliknya produk yang masih di daftar promo tidak boleh dimasukkan ke bundling
 *    (lihat `bundle-validate.ts`). Dengan begitu harga paket tetap konsisten dengan harga normal isinya.
 *  - Harga promo selalu < harga normal dan minimal Rp 1.000.
 *  - Produk yang sedang promo tidak ikut dipotong voucher diskon (voucher gratis ongkir tetap berlaku).
 *
 * Rumus harga ada di SATU tempat: `promoPriceOf` (JS) dan `effectivePriceSql` (SQL, untuk urut & filter harga di
 * katalog) dibuat sama persis dan dijaga tes.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { bundleItems, bundles, productPromos, products } from './db/schema';

type Exec = typeof db | Tx;
export type PromoRow = typeof productPromos.$inferSelect;

import { MAX_PROMO_PERCENT, MIN_PROMO_PRICE, promoPriceOf } from '#lib/utils/promo-price';
export { MAX_PROMO_PERCENT, MIN_PROMO_PRICE, promoPriceOf };

/** Promo sedang berlaku pada `now`: aktif dan di dalam periode (batas akhir eksklusif). */
export function promoIsLive(
	p: Pick<PromoRow, 'isActive' | 'startsAt' | 'endsAt'>,
	now = new Date()
): boolean {
	const t = now.toISOString();
	return p.isActive && (!p.startsAt || p.startsAt <= t) && (!p.endsAt || p.endsAt > t);
}

/** Promo masih relevan (sedang berlaku ATAU belum mulai): tidak boleh dicampur dengan bundling. */
export function promoIsCurrentOrUpcoming(
	p: Pick<PromoRow, 'isActive' | 'endsAt'>,
	now = new Date()
): boolean {
	return p.isActive && (!p.endsAt || p.endsAt > now.toISOString());
}

export type LivePromo = {
	promoId: number;
	productId: number;
	/** harga normal */
	price: number;
	/** harga promo */
	promoPrice: number;
	/** persen hemat (dibulatkan) untuk label */
	percent: number;
	endsAt: string | null;
};

/** Promo yang sedang berlaku untuk kumpulan produk (kunci = id produk). */
export async function getLivePromos(
	ex: Exec,
	productIds: number[],
	now = new Date()
): Promise<Map<number, LivePromo>> {
	const out = new Map<number, LivePromo>();
	if (productIds.length === 0) return out;
	const rows = await ex
		.select({ promo: productPromos, price: products.price })
		.from(productPromos)
		.innerJoin(products, eq(products.id, productPromos.productId))
		.where(inArray(productPromos.productId, productIds));
	for (const { promo, price } of rows) {
		if (!promoIsLive(promo, now)) continue;
		const promoPrice = promoPriceOf(price, promo);
		if (promoPrice === null) continue;
		out.set(promo.productId, {
			promoId: promo.id,
			productId: promo.productId,
			price,
			promoPrice,
			percent: Math.round(((price - promoPrice) / price) * 100),
			endsAt: promo.endsAt
		});
	}
	return out;
}

export type WithPromo<T> = T & {
	/** harga promo bila sedang promo, selain itu null */
	promoPrice: number | null;
	promoPercent: number | null;
	promoEndsAt: string | null;
};

/** Menambahkan info promo ke baris produk mana pun yang punya `id` dan `price` (satu query untuk seluruh daftar). */
export async function attachPromos<T extends { id: number; price: number }>(
	ex: Exec,
	rows: T[],
	now = new Date()
): Promise<WithPromo<T>[]> {
	const live = await getLivePromos(
		ex,
		rows.map((r) => r.id),
		now
	);
	return rows.map((r) => {
		const p = live.get(r.id);
		return {
			...r,
			promoPrice: p?.promoPrice ?? null,
			promoPercent: p?.percent ?? null,
			promoEndsAt: p?.endsAt ?? null
		};
	});
}

/**
 * Harga yang berlaku (SQL) untuk kolom `products` pada kueri dengan tabel `products`: harga normal dikurangi promo
 * yang sedang berlaku. Dipakai untuk urut & filter harga di katalog. Identik dengan `promoPriceOf`.
 */
export function effectivePriceSql(now = new Date()) {
	const t = now.toISOString();
	// Kolom ditulis LENGKAP dengan nama tabel: di dalam subquery `product_promos` yang juga punya kolom `id`,
	// referensi polos "id" akan menunjuk ke tabel promo (bukan produk) dan menghasilkan harga yang salah.
	const price = sql.raw('`products`.`price`');
	const id = sql.raw('`products`.`id`');
	// `div` (bukan `/`): pembagian bulat ke bawah seperti Math.floor di promoPriceOf (MySQL `/` menghasilkan desimal)
	return sql<number>`(${price} - COALESCE((
		SELECT GREATEST(0, LEAST(
			CASE WHEN pp.type = 'percent' THEN (${price} * pp.value DIV 100) ELSE pp.value END,
			${price} - ${MIN_PROMO_PRICE}
		))
		FROM product_promos pp
		WHERE pp.product_id = ${id} AND pp.is_active = 1
			AND (pp.starts_at IS NULL OR pp.starts_at <= ${t})
			AND (pp.ends_at IS NULL OR pp.ends_at > ${t})
	), 0))`;
}

/** Nama paket bundling (belum dihapus) yang memuat produk ini; kosong = bebas dari bundling. */
export async function bundlesContaining(ex: Exec, productId: number): Promise<string[]> {
	const rows = await ex
		.select({ name: bundles.name })
		.from(bundleItems)
		.innerJoin(bundles, eq(bundles.id, bundleItems.bundleId))
		.where(and(eq(bundleItems.productId, productId), isNull(bundles.deletedAt)));
	return rows.map((r) => r.name);
}

/** Produk (dari daftar) yang masih punya promo aktif/terjadwal, dengan nama untuk pesan galat. */
export async function productsWithCurrentPromo(
	ex: Exec,
	productIds: number[],
	now = new Date()
): Promise<{ id: number; name: string }[]> {
	if (productIds.length === 0) return [];
	const rows = await ex
		.select({ id: products.id, name: products.name, promo: productPromos })
		.from(productPromos)
		.innerJoin(products, eq(products.id, productPromos.productId))
		.where(inArray(productPromos.productId, productIds));
	return rows
		.filter((r) => promoIsCurrentOrUpcoming(r.promo, now))
		.map((r) => ({ id: r.id, name: r.name }));
}
