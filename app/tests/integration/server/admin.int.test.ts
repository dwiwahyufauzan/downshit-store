/**
 * Uji integrasi fitur Admin (SRS-F-003, 004, 006, 007, 012 + pengaturan toko; BR-03, 05, 09, 15, 16, 19, 23).
 * Memakai DB MySQL sementara terisolasi milik berkas ini (tests/setup/mysql.ts).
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
	UPLOAD_DIR: './tests/.tmp-uploads-admin',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq, sql } from 'drizzle-orm';
import { closeDb, db, transact } from '#lib/server/db';
import { dbErrno } from '#lib/server/db/retry';
import {
	activityLogs,
	bundleItems,
	bundles,
	categories,
	cartItems,
	carts,
	orderItems,
	orders,
	productSizes,
	products,
	voucherRules,
	purchaseItems,
	purchases,
	sessions,
	settings,
	stockMovements,
	users
} from '#lib/server/db/schema';
import { createPurchase, PurchaseRuleError } from '#lib/server/purchase';
import { productUsageIn, INITIAL_STOCK_NOTE } from '#lib/server/product-usage';
import { checkBundleComponents } from '#lib/server/bundle-validate';
import { getStockOverview } from '#lib/server/stock-overview';
import { setBundleStock, setProductStock } from '#lib/server/stock';
import { getSettings, setSettings, SETTING_KEYS } from '#lib/server/settings';
import { resetCustomerPassword, setCustomerActive } from '#lib/server/customer-admin';
import { uniqueSlug } from '#lib/server/slug';
import { settingsSchema } from '#lib/schemas/settings';
import { verifyPassword } from '#lib/server/auth';
import { listAdminProducts } from '#lib/server/admin-lists';
import * as adminDashboard from '../../../src/routes/admin/+page.server';
import * as kategori from '../../../src/routes/admin/kategori/+page.server';

let adminId: number;
let ownerId: number;
let custId: number;
let catId: number;
let aId: number;
let bId: number;
let cId: number;

/** Pengaman: jangan pernah menghapus data kecuali ini DB tes sementara milik berkas ini. */
function assertTestDb() {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK reset: bukan DB tes sementara');
}

async function reset() {
	assertTestDb();
	for (const t of [
		activityLogs,
		stockMovements,
		cartItems,
		carts,
		orderItems,
		orders,
		purchaseItems,
		purchases,
		bundleItems,
		bundles,
		products,
		categories,
		sessions,
		settings,
		users
	]) {
		await db.delete(t);
	}
	const mkUser = async (name: string, role: 'konsumen' | 'admin' | 'owner', email: string) =>
		(await db.insert(users).values({ name, email, passwordHash: 'x', role }))[0].insertId;
	adminId = await mkUser('Admin', 'admin', 'a@x.id');
	ownerId = await mkUser('Owner', 'owner', 'o@x.id');
	custId = await mkUser('Cust', 'konsumen', 'c@x.id');
	catId = (await db.insert(categories).values({ name: 'Kaos', slug: 'kaos' }))[0].insertId;
	const mk = async (
		name: string,
		slug: string,
		stock: number,
		extra: Partial<typeof products.$inferInsert> = {}
	) =>
		(
			await db
				.insert(products)
				.values({ name, slug, price: 100_000, stock, categoryId: catId, ...extra })
		)[0].insertId;
	aId = await mk('Produk A', 'a', 10);
	bId = await mk('Produk B', 'b', 3);
	cId = await mk('Produk C', 'c', 20, { isBundleable: false });
}

const stockOf = async (id: number) =>
	(await db.select({ s: products.stock }).from(products).where(eq(products.id, id)))[0]!.s;

beforeEach(reset);
afterAll(async () => {
	assertTestDb();
	await closeDb(); // database sementara dihapus oleh tests/setup/global-setup.ts
});

describe('Pembelian / restock (BR-09, TC-006)', () => {
	it('menambah stok, mencatat mutasi pembelian, kode PBL berurutan (TC-006-01, 02, 06)', async () => {
		const r1 = await createPurchase(adminId, {
			supplierName: 'CV X',
			purchaseDate: '2026-11-14',
			items: [
				{ productId: aId, quantity: 10, unitCost: 5000 },
				{ productId: bId, quantity: 4, unitCost: 7000 }
			]
		});
		expect(await stockOf(aId)).toBe(20);
		expect(await stockOf(bId)).toBe(7);
		expect(r1.total).toBe(10 * 5000 + 4 * 7000);
		expect(r1.code).toMatch(/^PBL-\d{6}-001$/);

		const r2 = await createPurchase(adminId, {
			purchaseDate: '2026-11-14',
			items: [{ productId: aId, quantity: 1, unitCost: 0 }]
		});
		expect(r2.code).toMatch(/^PBL-\d{6}-002$/);

		const mv = await db.select().from(stockMovements).where(eq(stockMovements.type, 'pembelian'));
		expect(mv).toHaveLength(3);
		expect(mv.every((m) => m.referenceType === 'purchase' && m.createdBy === adminId)).toBe(true);
		const mA = mv.find((m) => m.productId === aId && m.quantityChange === 10)!;
		expect(mA.stockAfter).toBe(20);
		expect(
			await db.select().from(activityLogs).where(eq(activityLogs.action, 'purchase.create'))
		).toHaveLength(2);
	});

	it('gagal di tengah → rollback total: stok tak berubah, tak ada purchases/mutasi/log (TC-006-05)', async () => {
		// CHECK constraint sementara memaksa kegagalan di LANGKAH TERAKHIR (log), setelah semua stok sudah dinaikkan & baris dibuat
		// (MySQL tes tak punya hak SUPER untuk membuat trigger, jadi memakai CHECK constraint sementara)
		await db.execute(
			sql`ALTER TABLE activity_logs ADD CONSTRAINT t_fail_purchase_log CHECK (action <> 'purchase.create')`
		);
		try {
			await expect(
				createPurchase(adminId, {
					purchaseDate: '2026-11-14',
					items: [
						{ productId: aId, quantity: 5, unitCost: 1000 },
						{ productId: bId, quantity: 5, unitCost: 2000 }
					]
				})
			).rejects.toSatisfy(
				(e: { cause?: { message?: string } }) =>
					dbErrno(e) === 3819 && /t_fail_purchase_log/.test(e.cause?.message ?? '')
			);
		} finally {
			await db.execute(sql`ALTER TABLE activity_logs DROP CHECK t_fail_purchase_log`);
		}

		expect(await stockOf(aId)).toBe(10);
		expect(await stockOf(bId)).toBe(3);
		expect(await db.select().from(purchases)).toHaveLength(0);
		expect(await db.select().from(purchaseItems)).toHaveLength(0);
		expect(await db.select().from(stockMovements)).toHaveLength(0);
		expect(await db.select().from(activityLogs)).toHaveLength(0);

		// setelah rollback, pembelian berikutnya tetap bisa dan kode kembali -001 (tidak ada lubang)
		const ok = await createPurchase(adminId, {
			purchaseDate: '2026-11-14',
			items: [{ productId: aId, quantity: 1, unitCost: 1 }]
		});
		expect(ok.code).toMatch(/-001$/);
	});

	it('menolak produk tidak ada / sudah dihapus tanpa mengubah apa pun', async () => {
		await db
			.update(products)
			.set({ deletedAt: new Date().toISOString() })
			.where(eq(products.id, bId));
		await expect(
			createPurchase(adminId, {
				purchaseDate: '2026-11-14',
				items: [
					{ productId: aId, quantity: 5, unitCost: 1 },
					{ productId: bId, quantity: 5, unitCost: 1 }
				]
			})
		).rejects.toBeInstanceOf(PurchaseRuleError);
		await expect(
			createPurchase(adminId, {
				purchaseDate: '2026-11-14',
				items: [{ productId: 99999, quantity: 1, unitCost: 1 }]
			})
		).rejects.toBeInstanceOf(PurchaseRuleError);
		expect(await stockOf(aId)).toBe(10);
		expect(await db.select().from(purchases)).toHaveLength(0);
	});
});

describe('Pemakaian produk & hapus (BR-03, TC-003-08/09/10)', () => {
	it('produk baru ber-stok awal tanpa riwayat nyata → boleh hapus permanen', async () => {
		await db.insert(stockMovements).values({
			productId: aId,
			type: 'penyesuaian',
			quantityChange: 10,
			stockAfter: 10,
			referenceType: 'manual',
			note: INITIAL_STOCK_NOTE
		});
		const u = await productUsageIn(db, aId);
		expect(u).toMatchObject({ inActiveBundle: false, hasHistory: false });
	});

	it('pembelian / opname → hasHistory', async () => {
		await createPurchase(adminId, {
			purchaseDate: '2026-11-14',
			items: [{ productId: aId, quantity: 1, unitCost: 1 }]
		});
		expect((await productUsageIn(db, aId)).hasHistory).toBe(true);

		await transact((tx) => setProductStock(tx, bId, 5, adminId, 'opname uji'));
		expect((await productUsageIn(db, bId)).hasHistory).toBe(true);
	});

	it('komponen bundling aktif memblokir hapus; bundling terhapus tidak memblokir tetapi tetap riwayat', async () => {
		const bundleId = (
			await db.insert(bundles).values({ name: 'Paket', slug: 'paket', price: 150_000, stock: 5 })
		)[0].insertId;
		await db.insert(bundleItems).values([
			{ bundleId, productId: aId, quantity: 1 },
			{ bundleId, productId: bId, quantity: 1 }
		]);
		let u = await productUsageIn(db, aId);
		expect(u.inActiveBundle).toBe(true);
		expect(u.activeBundleNames).toEqual(['Paket']);

		await db
			.update(bundles)
			.set({ deletedAt: new Date().toISOString() })
			.where(eq(bundles.id, bundleId));
		u = await productUsageIn(db, aId);
		expect(u.inActiveBundle).toBe(false);
		expect(u.hasHistory).toBe(true); // bundle_items masih menunjuk produk (FK RESTRICT) → hanya soft delete
	});
});

describe('Komponen bundling (BR-05/16, TC-004-04/08)', () => {
	it('hanya produk aktif + bundleable + belum dihapus', async () => {
		expect(await checkBundleComponents(db, [aId, bId])).toBeNull();
		expect(await checkBundleComponents(db, [aId, cId])).toContain('Produk C'); // non-bundleable
		await db.update(products).set({ isActive: false }).where(eq(products.id, bId));
		expect(await checkBundleComponents(db, [aId, bId])).toContain('Produk B');
		expect(await checkBundleComponents(db, [aId, bId], [bId])).toBeNull(); // komponen lama yang sekadar nonaktif ditoleransi saat ubah
		expect(await checkBundleComponents(db, [aId, 424242])).toContain('424242');
	});

	it('stok efektif = min(kuota, floor(stok komponen / qty)) di ikhtisar stok (TC-005-11)', async () => {
		const bundleId = (
			await db.insert(bundles).values({ name: 'Paket', slug: 'paket', price: 150_000, stock: 15 })
		)[0].insertId;
		await db.insert(bundleItems).values([
			{ bundleId, productId: aId, quantity: 1 }, // 10
			{ bundleId, productId: bId, quantity: 1 } // 3  → efektif 3
		]);
		const ov = await getStockOverview();
		expect(ov.bundles[0].effectiveStock).toBe(3);
		expect(ov.bundles[0].blocked).toBe(false);

		await db.update(products).set({ isActive: false }).where(eq(products.id, aId));
		const ov2 = await getStockOverview();
		expect(ov2.bundles[0]).toMatchObject({ effectiveStock: 0, blocked: true });
	});
});

describe('Stok & penyesuaian (SRS-F-012, BR-19, TC-012)', () => {
	it('setProductStock / setBundleStock mencatat selisih; selisih 0 tidak mencatat apa pun', async () => {
		const diff = await transact((tx) => setProductStock(tx, aId, 4, adminId, 'opname mingguan'));
		expect(diff).toBe(-6);
		expect(await stockOf(aId)).toBe(4);
		const mv = await db.select().from(stockMovements);
		expect(mv).toHaveLength(1);
		expect(mv[0]).toMatchObject({
			type: 'penyesuaian',
			quantityChange: -6,
			stockAfter: 4,
			referenceType: 'manual',
			note: 'opname mingguan',
			createdBy: adminId
		});
		expect(await transact((tx) => setProductStock(tx, aId, 4, adminId, 'tidak berubah'))).toBe(0);
		expect(await db.select().from(stockMovements)).toHaveLength(1);

		const bid = (
			await db.insert(bundles).values({ name: 'Paket', slug: 'paket', price: 1000, stock: 2 })
		)[0].insertId;
		expect(await transact((tx) => setBundleStock(tx, bid, 9, adminId, 'tambah kuota'))).toBe(7);
		await expect(
			transact((tx) => setProductStock(tx, 99999, 1, adminId, 'tak ada'))
		).rejects.toThrow('tidak ditemukan');
	});

	it('ikhtisar: habis / menipis mengikuti ambang pengaturan (TC-012-05, 07) & nilai persediaan hanya produk', async () => {
		let ov = await getStockOverview();
		expect(ov.lowStock).toBe(5);
		expect(ov.summary).toMatchObject({ total: 3, empty: 0, low: 1 }); // B stok 3
		expect(ov.summary.inventoryValue).toBe(100_000 * (10 + 3 + 20));

		await db.insert(settings).values({ key: 'low_stock_threshold', value: '10' });
		ov = await getStockOverview();
		expect(ov.lowStock).toBe(10);
		expect(ov.summary.low).toBe(2); // A (10) dan B (3)
		const lowOnly = await getStockOverview({ lowOnly: true });
		expect(lowOnly.products.map((p) => p.name).sort()).toEqual(['Produk A', 'Produk B']);
		expect(lowOnly.summary.total).toBe(3); // ringkasan tidak ikut tersaring
	});
});

describe('Pelanggan (SRS-F-007, TC-007)', () => {
	it('nonaktifkan → sesi berakhir & tidak valid; aktifkan kembali; admin/owner tak tersentuh (TC-007-04/05/06)', async () => {
		await db
			.insert(sessions)
			.values({ id: 's1', userId: custId, expiresAt: '2999-01-01T00:00:00.000Z' });
		const r = await setCustomerActive(adminId, custId, false);
		expect(r).toMatchObject({ ok: true, isActive: false });
		expect(await db.select().from(sessions).where(eq(sessions.userId, custId))).toHaveLength(0);
		expect((await db.select().from(users).where(eq(users.id, custId)))[0]!.isActive).toBe(false);

		expect(await setCustomerActive(adminId, custId, true)).toMatchObject({
			ok: true,
			isActive: true
		});
		// tanpa `to` → dibalik
		expect(await setCustomerActive(adminId, custId)).toMatchObject({ ok: true, isActive: false });

		for (const id of [adminId, ownerId]) {
			expect(await setCustomerActive(adminId, id, false)).toMatchObject({ ok: false, status: 404 });
			expect(await resetCustomerPassword(adminId, id)).toMatchObject({ ok: false, status: 404 });
			expect((await db.select().from(users).where(eq(users.id, id)))[0]!.isActive).toBe(true);
		}
		expect(
			await db.select().from(activityLogs).where(eq(activityLogs.action, 'user.deactivate'))
		).toHaveLength(2);
	});

	it('reset password: sementara acak, must_change_password, sesi lama dihapus, tidak ada di log (TC-007-07)', async () => {
		await db
			.insert(sessions)
			.values({ id: 's2', userId: custId, expiresAt: '2999-01-01T00:00:00.000Z' });
		const r = await resetCustomerPassword(adminId, custId);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.tempPassword).toMatch(/^[A-Za-z0-9_-]{12}$/);
		const u = (await db.select().from(users).where(eq(users.id, custId)))[0]!;
		expect(u.mustChangePassword).toBe(true);
		expect(await verifyPassword(u.passwordHash, r.tempPassword!)).toBe(true);
		expect(await db.select().from(sessions).where(eq(sessions.userId, custId))).toHaveLength(0);
		const logs = await db.select().from(activityLogs);
		expect(logs.some((l) => l.description.includes(r.tempPassword!))).toBe(false);
		// reset kedua menghasilkan password berbeda
		const r2 = await resetCustomerPassword(adminId, custId);
		expect(r2.ok && r2.tempPassword).not.toBe(r.tempPassword);
	});
});

describe('Pengaturan toko (BR-15, BR-23, TC-016)', () => {
	const valid = {
		storeName: 'Toko Uji',
		whatsapp: '6281299998888',
		shippingCost: '20000',
		bankName: 'BNI',
		bankNumber: '0123456789',
		bankHolder: 'Uji',
		lowStock: '8',
		paymentDeadlineHours: '12',
		maxUnpaidOrders: '2',
		autoCompleteDays: '5',
		payTransfer: 'on',
		payQris: 'on'
	};

	it('menyimpan SEMUA kunci dan terbaca kembali', async () => {
		const parsed = settingsSchema.parse(valid);
		await transact((tx) => setSettings(tx, parsed));
		const rows = Object.fromEntries(
			(await db.select().from(settings)).map((r) => [r.key, r.value])
		);
		expect(Object.keys(rows).sort()).toEqual(Object.values(SETTING_KEYS).sort());
		expect(rows.shipping_flat_cost).toBe('20000');
		const cfg = await getSettings();
		expect(cfg).toEqual({
			storeName: 'Toko Uji',
			whatsapp: '6281299998888',
			shippingCost: 20000,
			shippingOriginPostal: '',
			shippingCouriers: 'jne,jnt,sicepat,anteraja',
			bankName: 'BNI',
			bankNumber: '0123456789',
			bankHolder: 'Uji',
			lowStock: 8,
			paymentDeadlineHours: 12,
			maxUnpaidOrders: 2,
			autoCompleteDays: 5,
			payTransfer: true,
			payEwallet: false,
			payQris: true,
			payVa: false,
			payMinimarket: false
		});
		// simpan ulang (upsert) tidak menggandakan baris
		await transact((tx) => setSettings(tx, { ...parsed, shippingCost: 25000 }));
		expect(await db.select().from(settings)).toHaveLength(Object.keys(SETTING_KEYS).length);
		expect((await getSettings()).shippingCost).toBe(25000);
	});

	it('nilai rusak di DB jatuh ke default (bukan NaN)', async () => {
		await db.insert(settings).values({ key: 'shipping_flat_cost', value: 'abc' });
		await db.insert(settings).values({ key: 'low_stock_threshold', value: '' });
		const cfg = await getSettings();
		expect(cfg.shippingCost).toBe(15000);
		expect(cfg.lowStock).toBe(5);
	});
});

describe('Kategori & slug', () => {
	it('uniqueSlug: bentrok → -2, -3; nama tanpa huruf/angka → item, item-2', async () => {
		expect(await uniqueSlug(categories, categories.slug, 'kaos')).toBe('kaos-2');
		await db.insert(categories).values({ name: 'Kaos 2', slug: 'kaos-2' });
		expect(await uniqueSlug(categories, categories.slug, 'kaos')).toBe('kaos-3');
		expect(await uniqueSlug(categories, categories.slug, '')).toBe('item');
		await db.insert(categories).values({ name: '!!!', slug: 'item' });
		expect(await uniqueSlug(categories, categories.slug, '')).toBe('item-2');
	});

	const call = (
		action: 'create' | 'update' | 'delete',
		fields: Record<string, string>,
		user = adminId
	) => {
		const fd = new FormData();
		for (const [k, v] of Object.entries(fields)) fd.set(k, v);
		const role = user === adminId ? 'admin' : 'konsumen';
		return (kategori.actions[action] as (e: unknown) => Promise<Record<string, unknown>>)({
			request: { formData: async () => fd },
			locals: { user: { id: user, role, name: 'x', email: 'x', mustChangePassword: false } }
		});
	};

	it('hapus kategori: ditolak bila dipakai produk (pesan jumlah), boleh bila kosong (TC-003-11)', async () => {
		const r = (await call('delete', { id: String(catId) })) as { data: { message: string } };
		expect(r.data.message).toContain('masih dipakai 3 produk');
		expect(await db.select().from(categories)).toHaveLength(1);

		const empty = (await db.insert(categories).values({ name: 'Kosong', slug: 'kosong' }))[0]
			.insertId;
		const ok = (await call('delete', { id: String(empty) })) as { success?: boolean };
		expect(ok.success).toBe(true);
		const gone = (await call('delete', { id: String(empty) })) as { status: number };
		expect(gone.status).toBe(404);
	});

	it('nama kategori unik (tanpa beda huruf besar/kecil) & hanya admin yang boleh (TC-003-12)', async () => {
		const dup = (await call('create', { name: 'kaos' })) as {
			status: number;
			data: { errors: { name: string[] } };
		};
		expect(dup.status).toBe(400);
		expect(dup.data.errors.name[0]).toContain('sudah dipakai');
		await expect(call('create', { name: 'Hoodie' }, custId)).rejects.toMatchObject({ status: 403 });
	});
});

describe('stok menipis memperhitungkan ukuran (dashboard & filter)', () => {
	const U = (id: number, role: 'admin') => ({
		user: { id, role, name: 'x', email: 'x@x.id', mustChangePassword: false },
		sessionId: 's'
	});
	// A: total stok 10 (> ambang 5) tetapi ukuran S habis; B: total 3 (menipis); C: 20 tanpa ukuran
	const sizeUp = async () =>
		await db.insert(productSizes).values([
			{ productId: aId, label: 'S', stock: 0 },
			{ productId: aId, label: 'M', stock: 10 }
		]);

	it('kartu dashboard: produk dengan ukuran habis terhitung terpisah dari yang menipis/habis', async () => {
		await sizeUp();
		const d = (await adminDashboard.load({ locals: U(adminId, 'admin') } as never)) as {
			metrics: { empty: number; low: number; sizeAlert: number };
		};
		expect(d.metrics).toMatchObject({ empty: 0, low: 1, sizeAlert: 1 }); // low = B, sizeAlert = A
	});

	it('peringatan: tanpa aturan voucher selamat datang yang aktif, dashboard memberi tahu admin', async () => {
		const load = async () =>
			(await adminDashboard.load({ locals: U(adminId, 'admin') } as never)) as {
				noWelcomeRule: boolean;
			};
		expect((await load()).noWelcomeRule).toBe(true);
		const [ins] = await db
			.insert(voucherRules)
			.values({ name: 'Selamat datang', kind: 'welcome', type: 'percent', value: 10 });
		const rule = { id: ins.insertId };
		expect((await load()).noWelcomeRule).toBe(false);
		await db.update(voucherRules).set({ isActive: false }).where(eq(voucherRules.id, rule.id));
		expect((await load()).noWelcomeRule).toBe(true);
		await db.delete(voucherRules);
	});

	it('tanpa ukuran bermasalah, sizeAlert = 0 dan tidak menggandakan hitungan', async () => {
		await db.insert(productSizes).values([
			{ productId: aId, label: 'S', stock: 5 },
			{ productId: aId, label: 'M', stock: 5 }
		]);
		// A: total 10, ukuran 5 & 5 → keduanya ≤ ambang 5 → tetap bermasalah (konsisten dengan panel stok terendah)
		let d = (await adminDashboard.load({ locals: U(adminId, 'admin') } as never)) as {
			metrics: { sizeAlert: number };
		};
		expect(d.metrics.sizeAlert).toBe(1);
		await db.update(productSizes).set({ stock: 6 }).where(eq(productSizes.productId, aId));
		d = (await adminDashboard.load({ locals: U(adminId, 'admin') } as never)) as {
			metrics: { sizeAlert: number };
		};
		expect(d.metrics.sizeAlert).toBe(0);
	});

	it('filter "stok menipis" (stok & daftar produk) ikut menampilkan produk dengan ukuran habis', async () => {
		await sizeUp();
		const ov = await getStockOverview({ lowOnly: true });
		expect(ov.products.map((p) => p.name).sort()).toEqual(['Produk A', 'Produk B']);
		const list = await listAdminProducts({ q: '', categoryId: null, lowOnly: true, page: 1 });
		expect(list.products.map((p) => p.name).sort()).toEqual(['Produk A', 'Produk B']);
	});
});
