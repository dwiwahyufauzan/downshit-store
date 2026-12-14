import { and, eq, gte, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { NOW_ISO, bundles, productSizes, products, stockMovements } from './db/schema';
import { getSizes, hasSizes, sizeStock } from './sizes';

/**
 * Semua fungsi di sini ASINKRON (mysql2) dan dimaksudkan dipanggil di dalam
 * `transact()` supaya perubahan stok + mutasi tercatat atomik.
 *
 * Stok per ukuran: produk yang punya baris di `product_sizes` WAJIB diubah per ukuran (parameter `size`),
 * dan `products.stock` selalu = jumlah stok semua ukurannya. Produk tanpa ukuran memakai `size = ''`.
 *
 * Penguncian: baris `products` adalah mutex untuk stok produk itu BESERTA seluruh ukurannya. Setiap fungsi
 * yang membaca-lalu-menulis stok (atau daftar ukuran) mengunci baris produk dulu (`lockProduct`, selalu
 * sebelum menyentuh baris `product_sizes`), sehingga invarian products.stock = SUM(product_sizes.stock)
 * terjaga di bawah transaksi serentak dan urutan kunci seragam (produk → ukuran) tidak membuat deadlock.
 * Pemanggil yang mengunci beberapa produk sebaiknya melakukannya menurut id menaik.
 */
type Exec = typeof db | Tx;
type Meta = {
	type: 'pembelian' | 'penjualan' | 'pembatalan' | 'penyesuaian';
	refType?: string;
	refId?: number;
	note?: string;
	by?: number | null;
};

type Target = { productId: number } | { bundleId: number };

/** Kunci baris produk sampai commit (mutex stok produk + ukurannya); null bila produk tidak ada. */
async function lockProduct(tx: Exec, productId: number) {
	const [row] = await tx
		.select({ stock: products.stock, active: products.isActive })
		.from(products)
		.where(eq(products.id, productId))
		.limit(1)
		.for('update');
	return row ?? null;
}

async function record(
	tx: Exec,
	target: Target,
	change: number,
	stockAfter: number,
	m: Meta,
	size = ''
) {
	await tx.insert(stockMovements).values({
		...target,
		size: size || null,
		type: m.type,
		quantityChange: change,
		stockAfter,
		referenceType: m.refType,
		referenceId: m.refId,
		note: m.note,
		createdBy: m.by ?? null
	});
}

/** Ukuran pertama produk (urutan tampil) — tujuan cadangan untuk stok yang kembali tanpa ukuran tercatat. */
const firstSize = async (tx: Exec, productId: number): Promise<string | undefined> =>
	(await getSizes(tx, productId))[0]?.label;

/**
 * Tambah stok. `size` kosong pada produk yang kini ber-ukuran (mis. pesanan lama dibatalkan setelah produk
 * diberi ukuran) → masuk ke ukuran pertama + dicatat; ukuran yang sudah dihapus dibuat kembali.
 */
export async function increaseProductStock(
	tx: Exec,
	productId: number,
	qty: number,
	m: Meta,
	size = ''
): Promise<void> {
	// Kunci produk dulu: daftar ukuran (ukuran pertama / ukuran baru) tidak boleh berubah di tengah jalan
	await lockProduct(tx, productId);
	let target = size;
	let note = m.note;
	if (!target) {
		const first = await firstSize(tx, productId);
		if (first) {
			target = first;
			note = [m.note, `Ukuran tidak tercatat → ${first}`].filter(Boolean).join(' · ');
		}
	}

	await tx
		.update(products)
		.set({ stock: sql`${products.stock} + ${qty}`, updatedAt: NOW_ISO })
		.where(eq(products.id, productId));

	let after: number;
	if (target) {
		const [r] = await tx
			.update(productSizes)
			.set({ stock: sql`${productSizes.stock} + ${qty}`, updatedAt: NOW_ISO })
			.where(and(eq(productSizes.productId, productId), eq(productSizes.label, target)));
		if (r.affectedRows === 0) {
			const [last] = await tx
				.select({ n: sql<number>`COALESCE(MAX(${productSizes.sortOrder}), 0)` })
				.from(productSizes)
				.where(eq(productSizes.productId, productId));
			await tx
				.insert(productSizes)
				.values({ productId, label: target, stock: qty, sortOrder: Number(last?.n ?? 0) + 1 });
		}
		after = (await sizeStock(tx, productId, target)) ?? qty;
	} else {
		const [row] = await tx
			.select({ stock: products.stock })
			.from(products)
			.where(eq(products.id, productId))
			.limit(1);
		after = row?.stock ?? 0;
	}
	await record(tx, { productId }, qty, after, { ...m, note }, target);
}

/**
 * Kurangi stok hanya bila cukup. false = stok kurang / produk tak aktif / ukuran tidak ada /
 * produk ber-ukuran tetapi ukuran tidak diberikan. Tidak mengubah apa pun bila false.
 */
export async function decreaseProductStock(
	tx: Exec,
	productId: number,
	qty: number,
	m: Meta,
	size = ''
): Promise<boolean> {
	// Kunci produk: cek stok lalu kurangi harus atomik (anti-oversell) dan total = jumlah ukuran tetap terjaga
	const prod = await lockProduct(tx, productId);
	if (!prod || !prod.active || prod.stock < qty) return false;

	if (!size) {
		if (await hasSizes(tx, productId)) return false; // wajib memilih ukuran
		const [r] = await tx
			.update(products)
			.set({ stock: sql`${products.stock} - ${qty}`, updatedAt: NOW_ISO })
			.where(and(eq(products.id, productId), gte(products.stock, qty)));
		if (r.affectedRows === 0) return false;
		await record(tx, { productId }, -qty, prod.stock - qty, m);
		return true;
	}

	const [r] = await tx
		.update(productSizes)
		.set({ stock: sql`${productSizes.stock} - ${qty}`, updatedAt: NOW_ISO })
		.where(
			and(
				eq(productSizes.productId, productId),
				eq(productSizes.label, size),
				gte(productSizes.stock, qty)
			)
		);
	if (r.affectedRows === 0) return false;

	await tx
		.update(products)
		.set({ stock: sql`${products.stock} - ${qty}`, updatedAt: NOW_ISO })
		.where(eq(products.id, productId));
	await record(tx, { productId }, -qty, (await sizeStock(tx, productId, size)) ?? 0, m, size);
	return true;
}

/**
 * Tarik kembali stok yang pernah masuk (pembatalan pembelian). Berbeda dari `decreaseProductStock`:
 * tidak mensyaratkan produk aktif. false = stok sekarang kurang (sebagian sudah terjual) → tidak mengubah apa pun.
 */
export async function removeProductStock(
	tx: Exec,
	productId: number,
	qty: number,
	m: Meta,
	size = ''
): Promise<boolean> {
	// Kunci produk sebelum membaca stok/ukuran pertama: cek cukup-tidaknya stok lalu tarik harus atomik
	const prod = await lockProduct(tx, productId);
	const target = size || (await firstSize(tx, productId)) || '';
	if (!prod || prod.stock < qty) return false;

	if (target) {
		const [r] = await tx
			.update(productSizes)
			.set({ stock: sql`${productSizes.stock} - ${qty}`, updatedAt: NOW_ISO })
			.where(
				and(
					eq(productSizes.productId, productId),
					eq(productSizes.label, target),
					gte(productSizes.stock, qty)
				)
			);
		if (r.affectedRows === 0) return false;
		await tx
			.update(products)
			.set({ stock: sql`${products.stock} - ${qty}`, updatedAt: NOW_ISO })
			.where(eq(products.id, productId));
		await record(tx, { productId }, -qty, (await sizeStock(tx, productId, target)) ?? 0, m, target);
		return true;
	}

	await tx
		.update(products)
		.set({ stock: sql`${products.stock} - ${qty}`, updatedAt: NOW_ISO })
		.where(eq(products.id, productId));
	await record(tx, { productId }, -qty, prod.stock - qty, m);
	return true;
}

export async function increaseBundleStock(
	tx: Exec,
	bundleId: number,
	qty: number,
	m: Meta
): Promise<void> {
	// UPDATE menahan kunci baris sampai commit, jadi stok yang dibaca setelahnya = stok akhir transaksi ini
	await tx
		.update(bundles)
		.set({ stock: sql`${bundles.stock} + ${qty}`, updatedAt: NOW_ISO })
		.where(eq(bundles.id, bundleId));
	const [b] = await tx
		.select({ stock: bundles.stock })
		.from(bundles)
		.where(eq(bundles.id, bundleId))
		.limit(1);
	await record(tx, { bundleId }, qty, b?.stock ?? 0, m);
}

export async function decreaseBundleStock(
	tx: Exec,
	bundleId: number,
	qty: number,
	m: Meta
): Promise<boolean> {
	// UPDATE kondisional atomik (stok >= qty): tidak butuh baca-dulu, dan kunci baris ditahan sampai commit
	const [r] = await tx
		.update(bundles)
		.set({ stock: sql`${bundles.stock} - ${qty}`, updatedAt: NOW_ISO })
		.where(and(eq(bundles.id, bundleId), eq(bundles.isActive, true), gte(bundles.stock, qty)));
	if (r.affectedRows === 0) return false;

	const [b] = await tx
		.select({ stock: bundles.stock })
		.from(bundles)
		.where(eq(bundles.id, bundleId))
		.limit(1);
	await record(tx, { bundleId }, -qty, b?.stock ?? 0, m);
	return true;
}

/** Atur stok produk (penyesuaian manual). Produk ber-ukuran: `size` wajib (stok ukuran itu yang diatur). */
export async function setProductStock(
	tx: Exec,
	productId: number,
	newStock: number,
	by: number,
	note: string,
	size = ''
): Promise<number> {
	// Kunci produk: selisih dihitung dari stok yang dibaca, jadi tidak boleh berubah sebelum ditulis
	const cur = await lockProduct(tx, productId);
	if (!cur) throw new Error('Produk tidak ditemukan');

	if (!size) {
		if (await hasSizes(tx, productId)) throw new Error('Pilih ukuran yang stoknya disesuaikan');
		const diff = newStock - cur.stock;
		if (diff === 0) return 0;
		await tx
			.update(products)
			.set({ stock: newStock, updatedAt: NOW_ISO })
			.where(eq(products.id, productId));
		await record(tx, { productId }, diff, newStock, {
			type: 'penyesuaian',
			refType: 'manual',
			note,
			by
		});
		return diff;
	}

	const before = await sizeStock(tx, productId, size);
	if (before === undefined) throw new Error(`Ukuran ${size} tidak ditemukan`);
	const diff = newStock - before;
	if (diff === 0) return 0;

	await tx
		.update(productSizes)
		.set({ stock: newStock, updatedAt: NOW_ISO })
		.where(and(eq(productSizes.productId, productId), eq(productSizes.label, size)));
	await tx
		.update(products)
		.set({ stock: sql`${products.stock} + ${diff}`, updatedAt: NOW_ISO })
		.where(eq(products.id, productId));
	await record(
		tx,
		{ productId },
		diff,
		newStock,
		{ type: 'penyesuaian', refType: 'manual', note, by },
		size
	);
	return diff;
}

export async function setBundleStock(
	tx: Exec,
	bundleId: number,
	newStock: number,
	by: number,
	note: string
): Promise<number> {
	// Kunci bundling: selisih dihitung dari stok yang dibaca, jadi tidak boleh berubah sebelum ditulis
	const [cur] = await tx
		.select({ stock: bundles.stock })
		.from(bundles)
		.where(eq(bundles.id, bundleId))
		.limit(1)
		.for('update');
	if (!cur) throw new Error('Bundling tidak ditemukan');
	const diff = newStock - cur.stock;
	if (diff === 0) return 0;

	await tx
		.update(bundles)
		.set({ stock: newStock, updatedAt: NOW_ISO })
		.where(eq(bundles.id, bundleId));
	await record(tx, { bundleId }, diff, newStock, {
		type: 'penyesuaian',
		refType: 'manual',
		note,
		by
	});
	return diff;
}
