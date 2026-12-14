/**
 * Notifikasi "stok kembali tersedia": pendaftaran (hanya varian yang habis), pengiriman email saat stok
 * kembali (sekali per permintaan), dan batas-batasnya.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	const rand = Math.random().toString(36).slice(2);
	return { url: await cloneTestDb(), uploads: `./tests/.tmp-uploads-alerts-${rand}` };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.url,
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: env.uploads,
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { productSizes, products, stockSubscriptions } from '#lib/server/db/schema';
import { setMailTransport, type Mail } from '#lib/server/mail';
import {
	MAX_PENDING_ALERTS,
	notifyRestocked,
	pendingAlertSizes,
	subscribeStockAlert,
	unsubscribeStockAlert
} from '#lib/server/stock-alerts';
import { buyerId, buyer2Id, kaosId, topiId, useOrdersFixture } from '../../helpers/orders.fixture';

useOrdersFixture();

let outbox: Mail[] = [];
beforeEach(() => {
	outbox = [];
	setMailTransport(async (m) => {
		outbox.push(m);
	});
});
afterEach(() => setMailTransport(null));

const setStock = async (id: number, stock: number) => {
	await db.update(products).set({ stock }).where(eq(products.id, id));
};
const addSizes = async (productId: number, sizes: Record<string, number>) => {
	for (const [label, stock] of Object.entries(sizes)) {
		await db.insert(productSizes).values({ productId, label, stock });
	}
	await db
		.update(products)
		.set({ stock: Object.values(sizes).reduce((a, b) => a + b, 0) })
		.where(eq(products.id, productId));
};

describe('mendaftar pengingat stok', () => {
	it('hanya varian yang sedang habis; produk tersedia ditolak', async () => {
		expect(await subscribeStockAlert(buyerId, kaosId, '')).toMatchObject({
			ok: false,
			message: expect.stringMatching(/masih tersedia/)
		});
		await setStock(kaosId, 0);
		expect(await subscribeStockAlert(buyerId, kaosId, '')).toEqual({ ok: true });
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual(['']);
	});

	it('produk ber-ukuran: harus memilih ukuran yang habis; ukuran tak dikenal / masih ada stok ditolak', async () => {
		await addSizes(kaosId, { S: 0, M: 3 });
		expect((await subscribeStockAlert(buyerId, kaosId, '')).ok).toBe(false);
		expect((await subscribeStockAlert(buyerId, kaosId, 'XXL')).ok).toBe(false);
		expect((await subscribeStockAlert(buyerId, kaosId, 'M')).ok).toBe(false); // masih ada
		expect(await subscribeStockAlert(buyerId, kaosId, ' s ')).toEqual({ ok: true }); // dinormalkan
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual(['S']);
	});

	it('produk nonaktif / tak ada ditolak; ganda tidak membuat baris baru; batal menghapus', async () => {
		await setStock(kaosId, 0);
		await subscribeStockAlert(buyerId, kaosId, '');
		await subscribeStockAlert(buyerId, kaosId, '');
		expect(await db.select().from(stockSubscriptions)).toHaveLength(1);
		await unsubscribeStockAlert(buyerId, kaosId, '');
		expect(await db.select().from(stockSubscriptions)).toHaveLength(0);

		await db.update(products).set({ isActive: false }).where(eq(products.id, kaosId));
		expect((await subscribeStockAlert(buyerId, kaosId, '')).ok).toBe(false);
		expect((await subscribeStockAlert(buyerId, 99999, '')).ok).toBe(false);
	});

	it(`maksimal ${MAX_PENDING_ALERTS} pengingat menunggu per pengguna`, async () => {
		await setStock(kaosId, 0);
		const sizes = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`S${i}`, 0]));
		await addSizes(kaosId, sizes);
		await db.insert(stockSubscriptions).values(
			Array.from({ length: MAX_PENDING_ALERTS }, (_, i) => ({
				userId: buyerId,
				productId: topiId,
				size: `X${i}`
			}))
		);
		const r = await subscribeStockAlert(buyerId, kaosId, 'S0');
		expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Maksimal/) });
		expect((await subscribeStockAlert(buyer2Id, kaosId, 'S0')).ok).toBe(true); // pengguna lain tidak terpengaruh
	});
});

describe('mengirim kabar saat stok kembali', () => {
	it('email terkirim sekali saat stok tersedia, lalu tidak diulang', async () => {
		await setStock(kaosId, 0);
		await subscribeStockAlert(buyerId, kaosId, '');
		expect(await notifyRestocked()).toBe(0); // masih habis
		expect(outbox).toHaveLength(0);

		await setStock(kaosId, 4);
		expect(await notifyRestocked()).toBe(1);
		expect(outbox).toHaveLength(1);
		expect(outbox[0].to).toBe('b@x.id');
		expect(outbox[0].text).toContain('Kaos Classic - L');
		expect(outbox[0].text).toContain('/produk/kaos-classic-l');
		expect((await db.select().from(stockSubscriptions))[0].notifiedAt).not.toBeNull();

		expect(await notifyRestocked()).toBe(0);
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual([]);
	});

	it('beberapa ukuran satu produk digabung jadi satu email; ukuran yang masih habis menunggu', async () => {
		await addSizes(kaosId, { S: 0, M: 0, L: 0 });
		for (const s of ['S', 'M', 'L']) await subscribeStockAlert(buyerId, kaosId, s);
		await db.update(productSizes).set({ stock: 5 }).where(eq(productSizes.label, 'S'));
		await db.update(productSizes).set({ stock: 2 }).where(eq(productSizes.label, 'M'));
		await db.update(products).set({ stock: 7 }).where(eq(products.id, kaosId));

		expect(await notifyRestocked()).toBe(1);
		expect(outbox[0].text).toMatch(/ukuran S, M/);
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual(['L']);
	});

	it('kirim gagal → tetap menunggu dan dicoba lagi; tanpa email terkonfigurasi → tidak berbuat apa-apa', async () => {
		await setStock(kaosId, 0);
		await subscribeStockAlert(buyerId, kaosId, '');
		await setStock(kaosId, 3);

		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		setMailTransport(async () => {
			throw new Error('mati');
		});
		expect(await notifyRestocked()).toBe(0);
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual(['']);
		err.mockRestore();

		setMailTransport(null);
		expect(await notifyRestocked()).toBe(0);
		expect(await pendingAlertSizes(buyerId, kaosId)).toEqual(['']);

		setMailTransport(async (m) => {
			outbox.push(m);
		});
		expect(await notifyRestocked()).toBe(1);
	});

	it('produk dinonaktifkan sebelum stok kembali → tidak ada email', async () => {
		await setStock(kaosId, 0);
		await subscribeStockAlert(buyerId, kaosId, '');
		await setStock(kaosId, 5);
		await db.update(products).set({ isActive: false }).where(eq(products.id, kaosId));
		expect(await notifyRestocked()).toBe(0);
	});
});
