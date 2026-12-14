import { and, eq } from 'drizzle-orm';
import type { Tx } from './db';
import { NOW_ISO, productSizes, products, stockMovements } from './db/schema';
import { getSizes, syncProductTotal } from './sizes';
import { INITIAL_STOCK_NOTE } from './product-usage';
import type { SizeInput } from '#lib/schemas/product';

/** Pelanggaran aturan ukuran produk: pesan aman ditampilkan ke admin. */
export class SizeRuleError extends Error {}

/**
 * Produk baru dengan ukuran: tiap ukuran dibuat dengan stok awalnya (mutasi "stok awal" per ukuran),
 * lalu `products.stock` = jumlah semua ukuran. Dipanggil di dalam transaksi pembuatan produk.
 */
export async function createInitialSizes(tx: Tx, productId: number, rows: SizeInput[], by: number) {
	for (const r of rows) {
		await tx.insert(productSizes).values({ productId, label: r.label, stock: r.stock });
		if (r.stock > 0) {
			await tx.insert(stockMovements).values({
				productId,
				size: r.label,
				type: 'penyesuaian',
				quantityChange: r.stock,
				stockAfter: r.stock,
				referenceType: 'manual',
				note: INITIAL_STOCK_NOTE,
				createdBy: by
			});
		}
	}
	await syncProductTotal(tx, productId);
}

/**
 * Ubah daftar ukuran produk yang sudah ada (dipanggil di dalam transaksi).
 * - Hapus: hanya ukuran yang stoknya 0 (stok tidak boleh hilang diam-diam).
 * - Tambah: ukuran baru dengan stok awal; bila produk sebelumnya TANPA ukuran dan punya stok, stok lama
 *   dipindahkan ke ukuran (dicatat sebagai penyesuaian) sehingga total tetap = jumlah semua ukuran.
 */
export async function applySizeEdit(
	tx: Tx,
	productId: number,
	by: number,
	add: SizeInput[],
	remove: string[]
): Promise<{ added: number; removed: number }> {
	if (add.length === 0 && remove.length === 0) return { added: 0, removed: 0 };

	// Kunci produk dulu (mutex stok produk + ukuran, sama seperti stock.ts): ukuran & stok yang divalidasi di
	// bawah ini tidak boleh berubah oleh pesanan/penyesuaian serentak sebelum perubahan ditulis
	const [prod] = await tx
		.select({ stock: products.stock })
		.from(products)
		.where(eq(products.id, productId))
		.limit(1)
		.for('update');
	if (!prod) throw new SizeRuleError('Produk tidak ditemukan.');

	const before = await getSizes(tx, productId);
	const byLabel = new Map(before.map((s) => [s.label, s]));

	for (const label of remove) {
		const row = byLabel.get(label);
		if (!row) throw new SizeRuleError(`Ukuran ${label} tidak ditemukan.`);
		if (row.stock > 0) {
			throw new SizeRuleError(
				`Ukuran ${label} masih punya stok ${row.stock}. Sesuaikan stoknya menjadi 0 di halaman Stok dulu.`
			);
		}
	}
	for (const r of add) {
		if (byLabel.has(r.label) && !remove.includes(r.label)) {
			throw new SizeRuleError(`Ukuran ${r.label} sudah ada.`);
		}
	}

	for (const label of remove) {
		await tx
			.delete(productSizes)
			.where(and(eq(productSizes.productId, productId), eq(productSizes.label, label)));
	}

	// Konversi dari produk tanpa ukuran: stok lama pindah ke ukuran-ukuran baru
	const converting = before.length === 0 && add.length > 0;
	if (converting && prod.stock > 0) {
		await tx.insert(stockMovements).values({
			productId,
			type: 'penyesuaian',
			quantityChange: -prod.stock,
			stockAfter: 0,
			referenceType: 'manual',
			note: 'Dipindahkan ke stok per ukuran',
			createdBy: by
		});
	}

	for (const r of add) {
		await tx.insert(productSizes).values({ productId, label: r.label, stock: r.stock });
		if (r.stock > 0) {
			await tx.insert(stockMovements).values({
				productId,
				size: r.label,
				type: 'penyesuaian',
				quantityChange: r.stock,
				stockAfter: r.stock,
				referenceType: 'manual',
				note: converting ? 'Stok awal ukuran (konversi)' : 'Stok awal ukuran baru',
				createdBy: by
			});
		}
	}

	// Total produk dihitung ulang; tanpa ukuran tersisa → stok 0 (semua ukuran yang dihapus bersaldo 0)
	const remaining = await getSizes(tx, productId);
	if (remaining.length === 0) {
		await tx
			.update(products)
			.set({ stock: 0, updatedAt: NOW_ISO })
			.where(eq(products.id, productId));
	} else {
		await syncProductTotal(tx, productId);
	}
	return { added: add.length, removed: remove.length };
}
