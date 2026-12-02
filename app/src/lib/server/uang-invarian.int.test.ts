/**
 * Invarian uang, stok, dan kuota voucher dengan skenario acak berbenih tetap (hasil selalu sama antar-eksekusi):
 * total = subtotal − diskon + ongkir − diskon ongkir, tidak pernah < Rp 1, diskon ≤ subtotal, stok & kuota
 * kembali penuh setelah pesanan dibatalkan.
 */
import { describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { copyFileSync, rmSync } = await import('node:fs');
	const template = process.env.TEST_DB_TEMPLATE;
	if (!template) throw new Error('TEST_DB_TEMPLATE tidak ada (tests/global-setup.ts belum jalan)');
	const rand = Math.random().toString(36).slice(2);
	const file = template.replace('.tmp-template-', `.tmp-orders-${rand}-`);
	for (const ext of ['', '-wal', '-shm']) rmSync(file + ext, { force: true });
	copyFileSync(template, file);
	return { file, uploads: `./tests/.tmp-uploads-orders-${rand}` };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.file,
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
import { db } from './db';
import { orders, vouchers } from './db/schema';
import { cancelOrder, createOrderFromCart } from './orders';
import {
	SHIP,
	buyerId,
	cartAdd,
	kaosId,
	stockOf,
	topiId,
	useOrdersFixture
} from './orders.fixture';

useOrdersFixture();

/** PRNG deterministik (mulberry32) */
function rng(seed: number) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe('invarian pesanan + voucher (acak berbenih)', () => {
	it('total, diskon, stok, dan kuota konsisten di 80 skenario', async () => {
		const rand = rng(20261201);
		const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

		for (let i = 0; i < 80; i++) {
			const items = int(0, 1) ? 'event' : 'none';
			const kaosQty = int(1, 3);
			const topiQty = int(0, 2);
			const stockBefore = { kaos: stockOf(kaosId), topi: stockOf(topiId) };
			await cartAdd(buyerId, 'product', kaosId, kaosQty);
			if (topiQty) await cartAdd(buyerId, 'product', topiId, topiQty);

			const codes: string[] = [];
			const created: number[] = [];
			if (items === 'event') {
				const type = int(0, 1) ? 'percent' : 'fixed';
				const v = db
					.insert(vouchers)
					.values({
						code: `RND${i}D`,
						type,
						value: type === 'percent' ? [10, 50, 100][int(0, 2)] : int(1, 60) * 10_000,
						maxDiscount: type === 'percent' && int(0, 3) === 0 ? int(1, 20) * 10_000 : null,
						kind: 'discount',
						usageLimit: 3,
						autoApply: true
					})
					.returning()
					.get();
				codes.push(v.code);
				created.push(v.id);
			}
			if (int(0, 1)) {
				const v = db
					.insert(vouchers)
					.values({
						code: `RND${i}S`,
						type: 'percent',
						value: [50, 100][int(0, 1)],
						kind: 'shipping',
						usageLimit: 3,
						autoApply: true
					})
					.returning()
					.get();
				codes.push(v.code);
				created.push(v.id);
			}

			const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: codes });
			const row = db.select().from(orders).where(eq(orders.id, o.orderId)).get()!;

			expect(row.total, `skenario ${i}`).toBe(
				row.subtotal - row.discount + row.shippingCost - row.shippingDiscount
			);
			expect(row.total, `skenario ${i}`).toBeGreaterThanOrEqual(1);
			expect(row.discount).toBeGreaterThanOrEqual(0);
			expect(row.discount).toBeLessThanOrEqual(row.subtotal);
			expect(row.shippingDiscount).toBeGreaterThanOrEqual(0);
			expect(row.shippingDiscount).toBeLessThanOrEqual(row.shippingCost);
			expect(stockOf(kaosId)).toBe(stockBefore.kaos - kaosQty);
			expect(stockOf(topiId)).toBe(stockBefore.topi - topiQty);
			for (const id of created) {
				expect(db.select().from(vouchers).where(eq(vouchers.id, id)).get()!.usedCount).toBe(1);
			}

			await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
			expect(stockOf(kaosId)).toBe(stockBefore.kaos);
			expect(stockOf(topiId)).toBe(stockBefore.topi);
			for (const id of created) {
				expect(db.select().from(vouchers).where(eq(vouchers.id, id)).get()!.usedCount).toBe(0);
			}
		}
	});
});
