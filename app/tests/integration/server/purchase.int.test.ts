/**
 * Uji integrasi status pembelian: dipesan → diterima (stok naik), pembatalan (stok ditarik kembali / ditolak
 * bila sebagian terjual). DB MySQL sementara terisolasi milik berkas ini (tests/setup/mysql.ts).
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
	UPLOAD_DIR: './tests/.tmp-uploads-purchase',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq } from 'drizzle-orm';
import { closeDb, db, transact } from '#lib/server/db';
import {
	activityLogs,
	bundleItems,
	bundles,
	cartItems,
	carts,
	categories,
	orderItemComponents,
	orderItems,
	orders,
	payments,
	productSizes,
	products,
	purchaseItems,
	purchases,
	shipments,
	stockMovements,
	users
} from '#lib/server/db/schema';
import {
	cancelPurchase,
	createPurchase,
	PurchaseRuleError,
	receivePurchase
} from '#lib/server/purchase';
import { decreaseProductStock } from '#lib/server/stock';
import { createInitialSizes } from '#lib/server/product-sizes';
import { getSizes } from '#lib/server/sizes';

afterAll(async () => {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK: bukan DB tes sementara');
	await closeDb(); // database sementara dihapus oleh tests/setup/global-setup.ts
});

const meta = { type: 'penjualan', refType: 'order', refId: 1 } as const;

let adminId: number;
let catId: number;

const stockOf = async (id: number) =>
	(await db.select().from(products).where(eq(products.id, id)))[0]!.stock;
const sizeOf = async (id: number, label: string) =>
	(await getSizes(db, id)).find((s) => s.label === label)?.stock;
/** Invarian: total produk = jumlah semua ukuran */
const expectInvariant = async (id: number) => {
	const sizes = await getSizes(db, id);
	if (sizes.length > 0) {
		expect(await stockOf(id)).toBe(sizes.reduce((s, r) => s + r.stock, 0));
	}
};

async function newProduct(name: string, sizes: { label: string; stock: number }[] = [], stock = 0) {
	const [r] = await db.insert(products).values({
		name,
		slug: name.toLowerCase().replace(/\s+/g, '-') + '-' + Math.random().toString(36).slice(2, 6),
		categoryId: catId,
		price: 100_000,
		stock
	});
	const pid = r.insertId;
	if (sizes.length > 0) {
		await transact((tx) => createInitialSizes(tx, pid, sizes, adminId));
	}
	return pid;
}

beforeEach(async () => {
	for (const t of [
		payments,
		shipments,
		orderItemComponents,
		orderItems,
		orders,
		activityLogs,
		cartItems,
		carts,
		bundleItems,
		bundles,
		purchaseItems,
		purchases,
		stockMovements,
		productSizes,
		products
	]) {
		await db.delete(t);
	}
	await db.delete(categories);
	await db.delete(users);
	adminId = (
		await db
			.insert(users)
			.values({ name: 'Admin', email: 'a@x.id', passwordHash: 'x', role: 'admin' })
	)[0].insertId;
	catId = (await db.insert(categories).values({ name: 'Kaos', slug: 'kaos' }))[0].insertId;
});

const BASE = { purchaseDate: '2026-11-01', supplierName: 'CV Tekstil' };

describe('status pembelian', () => {
	it('bawaan: diterima → stok langsung naik + mutasi pembelian', async () => {
		const id = await newProduct('Kaos A', [], 5);
		const r = await createPurchase(adminId, {
			...BASE,
			items: [{ productId: id, quantity: 10, unitCost: 40_000 }]
		});
		const p = (await db.select().from(purchases).where(eq(purchases.id, r.id)))[0]!;
		expect(p.status).toBe('diterima');
		expect(p.receivedAt).not.toBeNull();
		expect(await stockOf(id)).toBe(15);
	});

	it('dipesan: stok TIDAK naik, tidak ada mutasi; diterima → stok naik per ukuran', async () => {
		const id = await newProduct('Kaos B', [
			{ label: 'M', stock: 2 },
			{ label: 'L', stock: 3 }
		]);
		const r = await createPurchase(adminId, {
			...BASE,
			status: 'dipesan',
			items: [
				{ productId: id, size: 'M', quantity: 4, unitCost: 40_000 },
				{ productId: id, size: 'L', quantity: 6, unitCost: 40_000 }
			]
		});
		expect((await db.select().from(purchases).where(eq(purchases.id, r.id)))[0]!.status).toBe(
			'dipesan'
		);
		expect(await stockOf(id)).toBe(5);
		expect(
			await db.select().from(stockMovements).where(eq(stockMovements.type, 'pembelian'))
		).toHaveLength(0);

		await receivePurchase(adminId, r.id);
		expect(await sizeOf(id, 'M')).toBe(6);
		expect(await sizeOf(id, 'L')).toBe(9);
		await expectInvariant(id);
		const p = (await db.select().from(purchases).where(eq(purchases.id, r.id)))[0]!;
		expect(p.status).toBe('diterima');
		expect(p.receivedAt).not.toBeNull();
		expect(
			await db.select().from(stockMovements).where(eq(stockMovements.type, 'pembelian'))
		).toHaveLength(2);
	});

	it('tidak bisa diterima dua kali (stok tidak dobel) dan tidak bisa diterima setelah batal', async () => {
		const id = await newProduct('Kaos C', [], 0);
		const r = await createPurchase(adminId, {
			...BASE,
			status: 'dipesan',
			items: [{ productId: id, quantity: 5, unitCost: 1 }]
		});
		await receivePurchase(adminId, r.id);
		await expect(receivePurchase(adminId, r.id)).rejects.toThrow(PurchaseRuleError);
		expect(await stockOf(id)).toBe(5);

		const r2 = await createPurchase(adminId, {
			...BASE,
			status: 'dipesan',
			items: [{ productId: id, quantity: 5, unitCost: 1 }]
		});
		await cancelPurchase(adminId, r2.id, 'supplier batal');
		await expect(receivePurchase(adminId, r2.id)).rejects.toThrow(PurchaseRuleError);
		expect(await stockOf(id)).toBe(5);
	});
});

describe('pembatalan pembelian', () => {
	it('berstatus dipesan: hanya status berubah, stok tidak disentuh', async () => {
		const id = await newProduct('Kaos D', [], 7);
		const r = await createPurchase(adminId, {
			...BASE,
			status: 'dipesan',
			items: [{ productId: id, quantity: 5, unitCost: 1 }]
		});
		const res = await cancelPurchase(adminId, r.id, '  salah input ');
		expect(res.reversed).toBe(false);
		expect(await stockOf(id)).toBe(7);
		const p = (await db.select().from(purchases).where(eq(purchases.id, r.id)))[0]!;
		expect(p.status).toBe('dibatalkan');
		expect(p.cancelNote).toBe('salah input');
	});

	it('berstatus diterima: stok per ukuran ditarik kembali + mutasi tercatat', async () => {
		const id = await newProduct('Kaos E', [
			{ label: 'M', stock: 1 },
			{ label: 'L', stock: 1 }
		]);
		const r = await createPurchase(adminId, {
			...BASE,
			items: [
				{ productId: id, size: 'M', quantity: 4, unitCost: 1 },
				{ productId: id, size: 'L', quantity: 6, unitCost: 1 }
			]
		});
		expect(await stockOf(id)).toBe(12);
		const res = await cancelPurchase(adminId, r.id);
		expect(res.reversed).toBe(true);
		expect(await sizeOf(id, 'M')).toBe(1);
		expect(await sizeOf(id, 'L')).toBe(1);
		expect(await stockOf(id)).toBe(2);
		await expectInvariant(id);
		const mv = await db
			.select()
			.from(stockMovements)
			.where(eq(stockMovements.referenceType, 'purchase'));
		expect(mv.filter((m) => m.quantityChange < 0)).toHaveLength(2);
		await expect(cancelPurchase(adminId, r.id)).rejects.toThrow(PurchaseRuleError);
	});

	it('sebagian sudah terjual → ditolak total, tidak ada yang berubah (rollback)', async () => {
		const id = await newProduct('Kaos F', [
			{ label: 'M', stock: 0 },
			{ label: 'L', stock: 0 }
		]);
		const r = await createPurchase(adminId, {
			...BASE,
			items: [
				{ productId: id, size: 'L', quantity: 5, unitCost: 1 },
				{ productId: id, size: 'M', quantity: 5, unitCost: 1 }
			]
		});
		// 3 pcs ukuran M terjual
		await transact(async (tx) => {
			expect(await decreaseProductStock(tx, id, 3, meta, 'M')).toBe(true);
		});
		await expect(cancelPurchase(adminId, r.id)).rejects.toThrow(/sebagian sudah terjual/);
		expect(await sizeOf(id, 'L')).toBe(5);
		expect(await sizeOf(id, 'M')).toBe(2);
		await expectInvariant(id);
		expect((await db.select().from(purchases).where(eq(purchases.id, r.id)))[0]!.status).toBe(
			'diterima'
		);
	});

	it('produk sudah dinonaktifkan tetap bisa ditarik stoknya', async () => {
		const id = await newProduct('Kaos G', [], 0);
		const r = await createPurchase(adminId, {
			...BASE,
			items: [{ productId: id, quantity: 5, unitCost: 1 }]
		});
		await db.update(products).set({ isActive: false }).where(eq(products.id, id));
		await cancelPurchase(adminId, r.id);
		expect(await stockOf(id)).toBe(0);
	});
});
