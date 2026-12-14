import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { db, transact } from './db';
import { products, users, wishlists } from './db/schema';
import { attachPromos } from './promos';

/** Batas favorit per pengguna: mencegah tabel membengkak oleh skrip/klik berulang. */
export const MAX_WISHLIST = 200;

export type ToggleResult =
	{ ok: true; saved: boolean } | { ok: false; reason: 'not_found' | 'limit'; message: string };

/**
 * Simpan produk ke favorit bila belum ada, hapus bila sudah. Hanya produk aktif yang bisa DITAMBAHKAN;
 * produk yang sudah tidak tersedia tetap bisa dihapus dari daftar.
 */
export async function toggleWishlist(userId: number, productId: number): Promise<ToggleResult> {
	return transact(async (tx) => {
		// Kunci baris pengguna: toggle serentak milik pengguna yang sama berjalan satu per satu, jadi cek batas
		// MAX_WISHLIST dan cek "sudah ada" tidak bisa disalip (indeks unik user+produk tetap jadi pengaman akhir)
		await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

		const [existing] = await tx
			.select({ id: wishlists.id })
			.from(wishlists)
			.where(and(eq(wishlists.userId, userId), eq(wishlists.productId, productId)))
			.limit(1);
		if (existing) {
			await tx.delete(wishlists).where(eq(wishlists.id, existing.id));
			return { ok: true, saved: false } as const;
		}

		const [prod] = await tx
			.select({ id: products.id })
			.from(products)
			.where(
				and(eq(products.id, productId), eq(products.isActive, true), isNull(products.deletedAt))
			)
			.limit(1);
		if (!prod) {
			return { ok: false, reason: 'not_found', message: 'Produk tidak tersedia.' } as const;
		}

		const [row] = await tx
			.select({ n: count() })
			.from(wishlists)
			.where(eq(wishlists.userId, userId));
		if ((row?.n ?? 0) >= MAX_WISHLIST) {
			return {
				ok: false,
				reason: 'limit',
				message: `Favorit penuh (maksimal ${MAX_WISHLIST} produk). Hapus beberapa dulu.`
			} as const;
		}

		await tx.insert(wishlists).values({ userId, productId });
		return { ok: true, saved: true } as const;
	});
}

export async function removeFromWishlist(userId: number, productId: number): Promise<boolean> {
	const [res] = await db
		.delete(wishlists)
		.where(and(eq(wishlists.userId, userId), eq(wishlists.productId, productId)));
	return res.affectedRows > 0;
}

export async function isWishlisted(userId: number, productId: number): Promise<boolean> {
	const [row] = await db
		.select({ id: wishlists.id })
		.from(wishlists)
		.where(and(eq(wishlists.userId, userId), eq(wishlists.productId, productId)))
		.limit(1);
	return !!row;
}

/** Produk favorit (terbaru disimpan dulu); produk nonaktif/terhapus tidak ditampilkan. */
export async function listWishlist(userId: number) {
	return attachPromos(
		db,
		await db
			.select({
				id: products.id,
				name: products.name,
				slug: products.slug,
				price: products.price,
				stock: products.stock,
				imageUrl: products.imageUrl,
				savedAt: wishlists.createdAt
			})
			.from(wishlists)
			.innerJoin(products, eq(products.id, wishlists.productId))
			.where(
				and(eq(wishlists.userId, userId), eq(products.isActive, true), isNull(products.deletedAt))
			)
			.orderBy(desc(wishlists.createdAt), desc(wishlists.id))
	);
}
