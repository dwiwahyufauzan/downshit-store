import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { NOW_ISO, productSizes, products } from './db/schema';
import { compareSizes } from '#lib/utils/sizes';

type Exec = typeof db | Tx;

export type SizeRow = { id: number; label: string; stock: number };

/** Ukuran satu produk, urut menurut urutan lazim (S, M, L… / angka). Kosong = produk tanpa ukuran. */
export async function getSizes(ex: Exec, productId: number): Promise<SizeRow[]> {
	const rows = await ex
		.select({ id: productSizes.id, label: productSizes.label, stock: productSizes.stock })
		.from(productSizes)
		.where(eq(productSizes.productId, productId))
		.orderBy(asc(productSizes.id));
	return rows.sort((a, b) => compareSizes(a.label, b.label));
}

/** Ukuran banyak produk sekaligus (productId → daftar ukuran). Produk tanpa ukuran tidak punya entri. */
export async function getSizesFor(ex: Exec, productIds: number[]): Promise<Map<number, SizeRow[]>> {
	const map = new Map<number, SizeRow[]>();
	if (productIds.length === 0) return map;
	const rows = await ex
		.select({
			productId: productSizes.productId,
			id: productSizes.id,
			label: productSizes.label,
			stock: productSizes.stock
		})
		.from(productSizes)
		.where(inArray(productSizes.productId, productIds))
		.orderBy(asc(productSizes.id));
	for (const r of rows) {
		const list = map.get(r.productId) ?? [];
		list.push({ id: r.id, label: r.label, stock: r.stock });
		map.set(r.productId, list);
	}
	for (const list of map.values()) list.sort((a, b) => compareSizes(a.label, b.label));
	return map;
}

export async function hasSizes(ex: Exec, productId: number): Promise<boolean> {
	const [row] = await ex
		.select({ id: productSizes.id })
		.from(productSizes)
		.where(eq(productSizes.productId, productId))
		.limit(1);
	return row !== undefined;
}

/**
 * Pulihkan invarian products.stock = SUM(product_sizes.stock) (dipanggil setelah mengubah daftar ukuran).
 * Pemanggil di dalam `transact` WAJIB sudah mengunci baris produk (`.for('update')`) supaya jumlah yang dibaca
 * tidak berubah oleh transaksi lain sebelum ditulis kembali.
 */
export async function syncProductTotal(ex: Exec, productId: number): Promise<number> {
	const [row] = await ex
		.select({ n: sql<number>`COALESCE(SUM(${productSizes.stock}), 0)` })
		.from(productSizes)
		.where(eq(productSizes.productId, productId));
	const total = Number(row?.n ?? 0);
	await ex
		.update(products)
		.set({ stock: total, updatedAt: NOW_ISO })
		.where(eq(products.id, productId));
	return total;
}

/** Stok satu ukuran (undefined bila produk tidak punya ukuran itu). */
export async function sizeStock(
	ex: Exec,
	productId: number,
	label: string
): Promise<number | undefined> {
	const [row] = await ex
		.select({ stock: productSizes.stock })
		.from(productSizes)
		.where(and(eq(productSizes.productId, productId), eq(productSizes.label, label)))
		.limit(1);
	return row?.stock;
}
