/**
 * Uji integrasi ulasan produk & rekomendasi (terlaris, rating tertinggi, serupa, untuk pengguna).
 * DB terisolasi (salinan skema kosong).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.url,
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: './tests/.tmp-uploads-reviews',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq } from 'drizzle-orm';
import { closeDb, db } from '#lib/server/db';
import {
	activityLogs,
	bundleItems,
	bundles,
	categories,
	orderItemComponents,
	orderItems,
	orders,
	products,
	reviewImages,
	reviews,
	users
} from '#lib/server/db/schema';
import {
	ReviewError,
	createReview,
	getOrderReviewables,
	getReviewSummary,
	listReviews,
	maskName
} from '#lib/server/reviews';
import {
	getBestSellers,
	getForUser,
	getProductStats,
	getSimilar,
	getTopRated
} from '#lib/server/recommendations';

afterAll(async () => {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK: bukan DB tes sementara');
	await closeDb();
});

let u1: number;
let u2: number;
let kaos: number;
let hoodie: number;
let seq = 0;

async function product(name: string, catId: number, price: number, stock = 10) {
	const [r] = await db.insert(products).values({
		name,
		slug: `${name.toLowerCase().replace(/\s+/g, '-')}-${seq++}`,
		categoryId: catId,
		price,
		stock
	});
	return r.insertId;
}

type Status = 'menunggu_pembayaran' | 'diproses' | 'dikirim' | 'selesai' | 'dibatalkan';
async function order(userId: number, status: Status, lines: { productId: number; qty: number }[]) {
	const code = `DWN-T-${seq++}`;
	const [o] = await db.insert(orders).values({
		code,
		userId,
		status,
		subtotal: 1000,
		total: 1000,
		recipientName: 'x',
		recipientPhone: '0812',
		shippingAddress: 'alamat'
	});
	for (const l of lines) {
		await db.insert(orderItems).values({
			orderId: o.insertId,
			itemType: 'product',
			productId: l.productId,
			itemName: 'x',
			unitPrice: 1000,
			quantity: l.qty,
			subtotal: 1000 * l.qty
		});
	}
	return { id: o.insertId, code };
}

async function addReviews(productId: number, userId: number, orderId: number, ratings: number[]) {
	// uq_review_order_product: satu ulasan per (pesanan, produk) → tiap ulasan butuh pesanan sendiri
	for (const rating of ratings) {
		const o = await order(userId, 'selesai', [{ productId, qty: 1 }]);
		await db.insert(reviews).values({ productId, userId, orderId: o.id, rating });
	}
	return orderId;
}

beforeEach(async () => {
	for (const t of [
		reviews,
		orderItemComponents,
		orderItems,
		orders,
		bundleItems,
		bundles,
		activityLogs,
		products,
		categories,
		users
	]) {
		await db.delete(t);
	}
	[u1, u2] = [
		(
			await db
				.insert(users)
				.values({ name: 'Budi Santoso', email: 'b@x.id', passwordHash: 'x', role: 'konsumen' })
		)[0].insertId,
		(
			await db
				.insert(users)
				.values({ name: 'Sari', email: 's@x.id', passwordHash: 'x', role: 'konsumen' })
		)[0].insertId
	];
	kaos = (await db.insert(categories).values({ name: 'Kaos', slug: 'kaos' }))[0].insertId;
	hoodie = (await db.insert(categories).values({ name: 'Hoodie', slug: 'hoodie' }))[0].insertId;
});

describe('menulis ulasan', () => {
	it('hanya pemilik pesanan berstatus selesai, untuk produk di pesanan itu, sekali per pesanan+produk', async () => {
		const p = await product('Tee A', kaos, 100_000);
		const other = await product('Tee B', kaos, 100_000);
		const done = await order(u1, 'selesai', [{ productId: p, qty: 1 }]);
		const sent = await order(u1, 'dikirim', [{ productId: p, qty: 1 }]);

		await expect(
			createReview({ userId: u1, orderCode: sent.code, productId: p, rating: 5 })
		).rejects.toThrow(/selesai/);
		await expect(
			createReview({ userId: u2, orderCode: done.code, productId: p, rating: 5 })
		).rejects.toThrow(ReviewError); // pesanan orang lain = tidak ditemukan
		await expect(
			createReview({ userId: u1, orderCode: done.code, productId: other, rating: 5 })
		).rejects.toThrow(/tidak ada di pesanan/);
		await expect(
			createReview({ userId: u1, orderCode: done.code, productId: p, rating: 6 })
		).rejects.toThrow(/1 sampai 5/);

		await createReview({
			userId: u1,
			orderCode: done.code,
			productId: p,
			rating: 4,
			comment: ' bagus '
		});
		expect((await db.select().from(reviews))[0]).toMatchObject({ rating: 4, comment: 'bagus' });
		await expect(
			createReview({ userId: u1, orderCode: done.code, productId: p, rating: 5 })
		).rejects.toThrow(/sudah mengulas/);
		expect((await db.select().from(activityLogs)).map((a) => a.action)).toContain('review.create');
	});

	it('dua ulasan serentak untuk pesanan+produk yang sama: hanya satu yang tersimpan (beserta fotonya)', async () => {
		const p = await product('Tee Serentak', kaos, 100_000);
		const done = await order(u1, 'selesai', [{ productId: p, qty: 1 }]);
		const input = {
			userId: u1,
			orderCode: done.code,
			productId: p,
			rating: 5,
			images: ['/uploads/reviews/a.webp', '/uploads/reviews/b.webp']
		};
		const res = await Promise.allSettled(Array.from({ length: 4 }, () => createReview(input)));
		expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		for (const r of res) {
			if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ReviewError);
		}
		expect(await db.select().from(reviews)).toHaveLength(1);
		expect(await db.select().from(reviewImages)).toHaveLength(2);
	});

	it('komponen paket bundling juga bisa diulas', async () => {
		const p = await product('Tee C', kaos, 100_000);
		const o = await order(u1, 'selesai', []);
		const [oi] = await db.insert(orderItems).values({
			orderId: o.id,
			itemType: 'bundle',
			itemName: 'Paket',
			unitPrice: 1,
			quantity: 1,
			subtotal: 1
		});
		await db
			.insert(orderItemComponents)
			.values({ orderItemId: oi.insertId, productId: p, quantity: 1 });

		const list = await getOrderReviewables(db, o.id);
		expect(list.map((x) => [x.productId, x.review])).toEqual([[p, null]]);
		await createReview({ userId: u1, orderCode: o.code, productId: p, rating: 5 });
		expect((await getOrderReviewables(db, o.id))[0].review?.rating).toBe(5);
	});
});

describe('ringkasan & daftar ulasan', () => {
	it('rata-rata, sebaran bintang, ulasan tersembunyi tidak dihitung, nama disamarkan', async () => {
		const p = await product('Tee D', kaos, 100_000);
		await addReviews(p, u1, 0, [5, 5, 4, 3]);
		await addReviews(p, u2, 0, [1]);
		const s = await getReviewSummary(db, p);
		expect(s).toMatchObject({ count: 5, avg: 3.6, dist: [1, 0, 1, 1, 2] });

		const hiddenId = (await db.select().from(reviews).where(eq(reviews.rating, 1)))[0].id;
		await db.update(reviews).set({ isVisible: false }).where(eq(reviews.id, hiddenId));
		expect(await getReviewSummary(db, p)).toMatchObject({ count: 4, avg: 4.3 });
		expect(await listReviews(db, p, 10)).toHaveLength(4);
		expect((await listReviews(db, p, 10))[0].name).toBe('Budi S.');
		expect(maskName('Sari')).toBe('Sari');
		expect(maskName('  ')).toBe('Pembeli');
	});
});

describe('rekomendasi', async () => {
	it('terlaris: hanya pesanan terbayar, termasuk komponen bundling; habis/nonaktif tidak muncul', async () => {
		const a = await product('Tee A', kaos, 100_000);
		const b = await product('Tee B', kaos, 100_000);
		const c = await product('Tee C', kaos, 100_000);
		const soldOut = await product('Tee Habis', kaos, 100_000, 0);
		await order(u1, 'selesai', [
			{ productId: a, qty: 5 },
			{ productId: soldOut, qty: 50 }
		]);
		await order(u1, 'dikirim', [{ productId: b, qty: 3 }]);
		await order(u1, 'menunggu_pembayaran', [{ productId: c, qty: 99 }]); // belum dibayar: tidak dihitung
		await order(u2, 'dibatalkan', [{ productId: c, qty: 99 }]); // dibatalkan: tidak dihitung
		const o = await order(u2, 'selesai', []);
		const [oi] = await db.insert(orderItems).values({
			orderId: o.id,
			itemType: 'bundle',
			itemName: 'P',
			unitPrice: 1,
			quantity: 1,
			subtotal: 1
		});
		await db
			.insert(orderItemComponents)
			.values({ orderItemId: oi.insertId, productId: b, quantity: 4 });

		expect((await getBestSellers({ limit: 5 })).map((p) => [p.id, p.sold])).toEqual([
			[b, 7], // 3 langsung + 4 komponen paket
			[a, 5]
		]);
		expect((await getBestSellers({ excludeIds: [b] })).map((p) => p.id)).toEqual([a]);
		expect((await getProductStats([a, c])).get(c)).toEqual({
			rating: null,
			reviewCount: 0,
			sold: 0
		});
	});

	it('rating tertinggi: minimal 3 ulasan dan rata-rata berbobot (jumlah ulasan ikut menentukan)', async () => {
		const few = await product('Tee Sedikit', kaos, 100_000); // 3 × 5★
		const many = await product('Tee Banyak', kaos, 100_000); // 30 × 4,9★
		const low = await product('Tee Biasa', kaos, 100_000); // 10 × 3★
		const none = await product('Tee Dua', kaos, 100_000); // 2 ulasan: belum cukup
		await addReviews(few, u1, 0, [5, 5, 5]);
		await addReviews(many, u1, 0, [...Array(27).fill(5), ...Array(3).fill(4)]);
		await addReviews(low, u2, 0, Array(10).fill(3));
		await addReviews(none, u2, 0, [5, 5]);

		const top = await getTopRated({ limit: 5 });
		expect(top.map((p) => p.id)).toEqual([many, few, low]);
		expect(top[0]).toMatchObject({ rating: 4.9, reviewCount: 30 });
		expect((await getTopRated({ minReviews: 10 })).map((p) => p.id)).toEqual([many, low]);
	});

	it('serupa: satu kategori dengan harga terdekat; kurang dilengkapi terlaris', async () => {
		const me = await product('Tee Utama', kaos, 100_000);
		const near = await product('Tee Dekat', kaos, 105_000);
		const far = await product('Tee Jauh', kaos, 300_000);
		const hood = await product('Hoodie X', hoodie, 250_000);
		await order(u1, 'selesai', [{ productId: hood, qty: 9 }]);

		expect((await getSimilar(me, 2)).map((p) => p.id)).toEqual([near, far]);
		// limit 3: dua kaos + 1 pelengkap dari kategori lain (terlaris)
		expect((await getSimilar(me, 3)).map((p) => p.id)).toEqual([near, far, hood]);
		expect((await getSimilar(me, 3)).every((p) => p.id !== me)).toBe(true);
	});

	it('untuk pengguna: kategori yang sering dibeli, tidak mengulang yang sudah dibeli; tanpa riwayat → terlaris', async () => {
		const k1 = await product('Kaos 1', kaos, 100_000);
		const k2 = await product('Kaos 2', kaos, 100_000);
		const k3 = await product('Kaos 3', kaos, 100_000);
		const h1 = await product('Hoodie 1', hoodie, 250_000);
		await order(u1, 'selesai', [{ productId: k1, qty: 1 }]);
		await order(u2, 'selesai', [
			{ productId: h1, qty: 7 },
			{ productId: k3, qty: 3 }
		]);

		const forU1 = (await getForUser(u1, 3)).map((p) => p.id);
		expect(forU1).not.toContain(k1); // sudah dibeli
		expect(forU1.slice(0, 2)).toEqual([k3, k2]); // satu kategori (kaos), terlaris dulu
		expect(forU1).toContain(h1); // dilengkapi terlaris
		const fresh = (
			await db
				.insert(users)
				.values({ name: 'Baru', email: 'n@x.id', passwordHash: 'x', role: 'konsumen' })
		)[0].insertId;
		expect((await getForUser(fresh, 2)).map((p) => p.id)).toEqual([h1, k3]);
	});
});
