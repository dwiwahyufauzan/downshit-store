/**
 * Uji integrasi cache "terjual" (`product_sales`): penyegaran dari pesanan terbayar, pola stale-while-revalidate,
 * penyegaran serentak yang aman, dan urutan katalog "terlaris". DB terisolasi (salinan skema kosong).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.url,
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: './tests/.tmp-uploads-sales',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq } from 'drizzle-orm';
import { closeDb, db } from '#lib/server/db';
import {
	categories,
	orderItemComponents,
	orderItems,
	orders,
	productSales,
	products,
	users
} from '#lib/server/db/schema';
import { listCatalog } from '#lib/server/catalog';
import {
	ensureProductSales,
	getBestSellers,
	getProductStats,
	refreshProductSales,
	resetProductSalesCache
} from '#lib/server/recommendations';

afterAll(async () => {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK: bukan DB tes sementara');
	await closeDb();
});

let userId: number;
let catId: number;
let seq = 0;

async function product(name: string) {
	const [r] = await db.insert(products).values({
		name,
		slug: `${name.toLowerCase().replace(/\s+/g, '-')}-${seq++}`,
		categoryId: catId,
		price: 100_000,
		stock: 10
	});
	return r.insertId;
}

async function order(
	status: 'diproses' | 'selesai' | 'dibatalkan',
	productId: number,
	qty: number
) {
	const [o] = await db.insert(orders).values({
		code: `DWN-S-${seq++}`,
		userId,
		status,
		subtotal: 1000,
		total: 1000,
		recipientName: 'x',
		recipientPhone: '0812',
		shippingAddress: 'alamat'
	});
	await db.insert(orderItems).values({
		orderId: o.insertId,
		itemType: 'product',
		productId,
		itemName: 'x',
		unitPrice: 1000,
		quantity: qty,
		subtotal: 1000 * qty
	});
	return o.insertId;
}

const soldRows = async () =>
	Object.fromEntries((await db.select().from(productSales)).map((r) => [r.productId, r.sold]));

beforeEach(async () => {
	for (const t of [
		productSales,
		orderItemComponents,
		orderItems,
		orders,
		products,
		categories,
		users
	])
		await db.delete(t);
	[userId] = [
		(
			await db
				.insert(users)
				.values({ name: 'Budi', email: 'b@x.id', passwordHash: 'x', role: 'konsumen' })
		)[0].insertId
	];
	catId = (await db.insert(categories).values({ name: 'Kaos', slug: 'kaos' }))[0].insertId;
	resetProductSalesCache();
});

afterEach(() => {
	process.env.SALES_CACHE_SECONDS = '0';
	vi.useRealTimers();
});

describe('refreshProductSales', () => {
	it('mengisi product_sales dari pesanan terbayar saja dan menghapus produk yang tak lagi terjual', async () => {
		const a = await product('Tee A');
		const b = await product('Tee B');
		await order('selesai', a, 3);
		await order('diproses', a, 2);
		const batal = await order('selesai', b, 9);
		expect(await refreshProductSales()).toBe(true);
		expect(await soldRows()).toEqual({ [a]: 5, [b]: 9 });

		await db.update(orders).set({ status: 'dibatalkan' }).where(eq(orders.id, batal));
		expect(await refreshProductSales()).toBe(true);
		expect(await soldRows()).toEqual({ [a]: 5 }); // b tidak punya penjualan lagi → barisnya hilang
	});

	it('penyegaran serentak aman: hasil akhir tetap benar dan tidak ada galat', async () => {
		const a = await product('Tee A');
		await order('selesai', a, 4);
		const results = await Promise.all(Array.from({ length: 6 }, () => refreshProductSales()));
		expect(results.some(Boolean)).toBe(true); // minimal satu berhasil; lainnya boleh dilewati (kunci dipegang)
		expect(await soldRows()).toEqual({ [a]: 4 });
	});
});

describe('ensureProductSales (cache)', () => {
	it('TTL 0: setiap pembacaan melihat data terbaru', async () => {
		const a = await product('Tee A');
		await order('selesai', a, 1);
		expect((await getProductStats([a])).get(a)?.sold).toBe(1);
		await order('selesai', a, 2);
		expect((await getProductStats([a])).get(a)?.sold).toBe(3);
	});

	it('TTL > 0: pembacaan pertama ditunggu, berikutnya melayani data lama lalu menyegarkan di latar belakang', async () => {
		process.env.SALES_CACHE_SECONDS = '30';
		vi.useFakeTimers({ toFake: ['Date'] });
		const a = await product('Tee A');
		await order('selesai', a, 1);
		expect((await getProductStats([a])).get(a)?.sold).toBe(1); // pertama: ditunggu, tabel terisi

		await order('selesai', a, 2); // pesanan baru, tetapi masih dalam TTL
		expect((await getProductStats([a])).get(a)?.sold).toBe(1); // data lama (cache segar)

		vi.setSystemTime(Date.now() + 31_000); // TTL lewat
		expect((await getProductStats([a])).get(a)?.sold).toBe(1); // masih dilayani data lama...
		await ensureProductSales(); // ...sementara penyegaran latar belakang dikerjakan
		await vi.waitFor(async () => expect((await soldRows())[a]).toBe(3));
		expect((await getProductStats([a])).get(a)?.sold).toBe(3);
	});
});

describe('pemakai angka terjual', () => {
	it('getBestSellers dan katalog urut "terlaris" memakai product_sales', async () => {
		const a = await product('Tee A');
		const b = await product('Tee B');
		const c = await product('Tee C');
		await order('selesai', a, 2);
		await order('selesai', b, 7);
		expect((await getBestSellers({ limit: 5 })).map((p) => [p.id, p.sold])).toEqual([
			[b, 7],
			[a, 2]
		]);
		const page = await listCatalog({
			page: 1,
			perPage: 12,
			q: '',
			cat: '',
			sort: 'terlaris',
			min: null,
			max: null,
			ukuran: ''
		});
		expect(page.items.map((p) => p.id).slice(0, 2)).toEqual([b, a]);
		expect(page.items.map((p) => p.id)).toContain(c);
	});
});
