/**
 * Promo produk: rumus harga (JS = SQL), periode, harga di keranjang/pesanan (dikunci), tidak ikut voucher diskon,
 * katalog (urut & filter harga memakai harga promo), aturan bundling (dua arah), dan pengelolaan oleh admin
 * (banyak produk sekaligus, atomik).
 */
import { describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	const rand = Math.random().toString(36).slice(2);
	return { url: await cloneTestDb(), uploads: `./tests/.tmp-uploads-orders-${rand}` };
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

import { eq, sql } from 'drizzle-orm';
import { db } from '#lib/server/db';
import {
	bundleItems,
	bundles,
	categories,
	orderItems,
	productPromos,
	products
} from '#lib/server/db/schema';
import { getCartDetails } from '#lib/server/cart';
import { createOrderFromCart } from '#lib/server/orders';
import { listCatalog, findActiveProductBySlug } from '#lib/server/catalog';
import { listWishlist, toggleWishlist } from '#lib/server/wishlist';
import { checkBundleComponents } from '#lib/server/bundle-validate';
import {
	attachPromos,
	effectivePriceSql,
	getLivePromos,
	promoIsLive,
	promoPriceOf
} from '#lib/server/promos';
import * as adminPromo from '../../../src/routes/admin/promo/+page.server';
import {
	SHIP,
	U,
	adminId,
	buyerId,
	cartAdd,
	catId,
	catchResult,
	hoodieId,
	kaosId,
	topiId,
	useOrdersFixture
} from '../../helpers/orders.fixture';

useOrdersFixture();

type NewPromo = Partial<typeof productPromos.$inferInsert>;
const promo = async (productId: number, o: NewPromo = {}) => {
	const [{ id }] = await db
		.insert(productPromos)
		.values({ productId, type: 'percent', value: 20, ...o })
		.$returningId();
	return (await db.select().from(productPromos).where(eq(productPromos.id, id)))[0];
};
let n = 0;
const mkProduct = async (price: number, extra: Partial<typeof products.$inferInsert> = {}) => {
	n++;
	const [{ id }] = await db
		.insert(products)
		.values({
			name: `Produk ${n}`,
			slug: `produk-${n}-${Math.random().toString(36).slice(2, 6)}`,
			price,
			stock: 10,
			categoryId: catId,
			...extra
		})
		.$returningId();
	return (await db.select().from(products).where(eq(products.id, id)))[0];
};
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe('rumus harga promo', () => {
	it('persen dibulatkan ke bawah; nominal; batas minimal Rp 1.000; tidak menurunkan harga → null', () => {
		expect(promoPriceOf(100_000, { type: 'percent', value: 20 })).toBe(80_000);
		expect(promoPriceOf(99_000, { type: 'percent', value: 15 })).toBe(84_150); // 99.000 − floor(14.850)
		expect(promoPriceOf(33_333, { type: 'percent', value: 10 })).toBe(30_000); // 33.333 − floor(3.333,3)
		expect(promoPriceOf(100_000, { type: 'fixed', value: 25_000 })).toBe(75_000);
		expect(promoPriceOf(5_000, { type: 'fixed', value: 4_900 })).toBe(1_000); // dibatasi minimal
		expect(promoPriceOf(1_000, { type: 'percent', value: 50 })).toBeNull(); // sudah minimal
		expect(promoPriceOf(100_000, { type: 'fixed', value: 0 })).toBeNull();
	});

	it('SQL (urut & filter katalog) identik dengan JS untuk banyak harga dan aturan', async () => {
		const rules = [
			{ type: 'percent' as const, value: 1 },
			{ type: 'percent' as const, value: 33 },
			{ type: 'percent' as const, value: 90 },
			{ type: 'fixed' as const, value: 1_500 },
			{ type: 'fixed' as const, value: 999_999_999 }
		];
		let checked = 0;
		for (const price of [1_000, 1_001, 4_999, 12_345, 99_000, 250_000, 1_234_567]) {
			for (const r of rules) {
				const p = await mkProduct(price);
				await promo(p.id, r);
				const [row] = await db
					.select({ eff: effectivePriceSql() })
					.from(products)
					.where(eq(products.id, p.id));
				expect(row.eff, `harga ${price} ${r.type} ${r.value}`).toBe(
					promoPriceOf(price, r) ?? price
				);
				checked++;
			}
		}
		expect(checked).toBe(35);
	});

	it('periode: aktif, belum mulai, berakhir (batas akhir eksklusif), nonaktif', () => {
		const now = new Date('2026-12-10T05:00:00.000Z');
		const base = { isActive: true, startsAt: null, endsAt: null };
		expect(promoIsLive(base, now)).toBe(true);
		expect(promoIsLive({ ...base, startsAt: '2026-12-10T05:00:00.000Z' }, now)).toBe(true); // mulai tepat sekarang
		expect(promoIsLive({ ...base, startsAt: '2026-12-10T05:00:00.001Z' }, now)).toBe(false);
		expect(promoIsLive({ ...base, endsAt: '2026-12-10T05:00:00.000Z' }, now)).toBe(false); // berakhir tepat sekarang
		expect(promoIsLive({ ...base, endsAt: '2026-12-10T05:00:00.001Z' }, now)).toBe(true);
		expect(promoIsLive({ ...base, isActive: false }, now)).toBe(false);
	});

	it('getLivePromos/attachPromos hanya memuat promo yang sedang berlaku', async () => {
		await promo(kaosId); // aktif
		await promo(topiId, { endsAt: iso(-1000) }); // berakhir
		await promo(hoodieId, { startsAt: iso(86_400_000) }); // belum mulai
		const live = await getLivePromos(db, [kaosId, topiId, hoodieId]);
		expect([...live.keys()]).toEqual([kaosId]);
		expect(live.get(kaosId)).toMatchObject({ price: 100_000, promoPrice: 80_000, percent: 20 });
		const rows = await attachPromos(db, [
			{ id: kaosId, price: 100_000 },
			{ id: topiId, price: 50_000 }
		]);
		expect(rows.map((r) => r.promoPrice)).toEqual([80_000, null]);
	});
});

describe('keranjang & pesanan memakai harga promo', () => {
	it('keranjang: harga promo, harga normal untuk coret, dan produk promo tidak berhak voucher diskon', async () => {
		await promo(kaosId, { type: 'fixed', value: 10_000 }); // 100.000 → 90.000
		await cartAdd(buyerId, 'product', kaosId, 2);
		await cartAdd(buyerId, 'product', topiId, 1); // tanpa promo
		const c = await getCartDetails(buyerId);
		const kaos = c.items.find((i) => i.productId === kaosId)!;
		expect(kaos).toMatchObject({
			price: 90_000,
			originalPrice: 100_000,
			voucherEligible: false,
			subtotal: 180_000
		});
		expect(kaos.promoPercent).toBe(10);
		const topi = c.items.find((i) => i.productId === topiId)!;
		expect(topi).toMatchObject({ price: 50_000, originalPrice: null, voucherEligible: true });
		expect(c.subtotal).toBe(230_000);
		expect(c.voucherSubtotal).toBe(50_000); // hanya produk tanpa promo
	});

	it('pesanan mengunci harga promo; mengubah/menghapus promo sesudahnya tidak mengubah pesanan lama', async () => {
		const p = await promo(kaosId); // 20% → 80.000
		await cartAdd(buyerId, 'product', kaosId, 2);
		const o = await createOrderFromCart(buyerId, SHIP);
		const item = (await db.select().from(orderItems).where(eq(orderItems.orderId, o.orderId)))[0]!;
		expect(item).toMatchObject({ unitPrice: 80_000, quantity: 2, subtotal: 160_000 });

		await db.update(productPromos).set({ value: 50 }).where(eq(productPromos.id, p.id));
		await db.delete(productPromos);
		expect((await db.select().from(orderItems).where(eq(orderItems.id, item.id)))[0]).toMatchObject(
			{
				unitPrice: 80_000,
				subtotal: 160_000
			}
		);
		// pesanan baru setelah promo dihapus → harga normal
		await cartAdd(buyerId, 'product', kaosId, 1);
		const o2 = await createOrderFromCart(buyerId, SHIP);
		expect(
			(await db.select().from(orderItems).where(eq(orderItems.orderId, o2.orderId)))[0]!.unitPrice
		).toBe(100_000);
	});

	it('promo yang sudah berakhir tidak dipakai di pesanan baru', async () => {
		await promo(kaosId, { endsAt: iso(-1000) });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const o = await createOrderFromCart(buyerId, SHIP);
		expect(
			(await db.select().from(orderItems).where(eq(orderItems.orderId, o.orderId)))[0]!.unitPrice
		).toBe(100_000);
	});
});

describe('katalog', () => {
	const list = (o: Partial<Parameters<typeof listCatalog>[0]> = {}) =>
		listCatalog({
			page: 1,
			perPage: 50,
			q: '',
			cat: '',
			sort: 'terbaru',
			min: null,
			max: null,
			ukuran: '',
			...o
		});

	it('kartu memuat harga promo; urut termurah/termahal & filter harga memakai harga promo', async () => {
		await promo(hoodieId, { type: 'percent', value: 80 }); // 250.000 → 50.000 (batas atas promo 90%)
		const all = await list();
		const hoodie = all.items.find((i) => i.id === hoodieId)!;
		expect(hoodie).toMatchObject({ price: 250_000, promoPrice: 50_000, promoPercent: 80 });
		expect(all.items.find((i) => i.id === kaosId)).toMatchObject({ promoPrice: null });

		// termurah: topi 50.000 dan hoodie-promo 50.000 sama; kaos 100.000 terakhir
		const cheap = (await list({ sort: 'termurah' })).items.map((i) => i.id);
		expect(cheap.indexOf(hoodieId)).toBeLessThan(cheap.indexOf(kaosId));
		const dear = (await list({ sort: 'termahal' })).items.map((i) => i.id);
		expect(dear.indexOf(kaosId)).toBeLessThan(dear.indexOf(hoodieId)); // hoodie kini lebih murah dari kaos

		// filter maks Rp 60.000 → hoodie (harga promo 50.000) ikut, kaos tidak
		const under = (await list({ max: 60_000 })).items.map((i) => i.id);
		expect(under).toContain(hoodieId);
		expect(under).not.toContain(kaosId);
		// filter min Rp 200.000 → hoodie tidak lagi (harga efektif 50.000)
		expect((await list({ min: 200_000 })).items.map((i) => i.id)).not.toContain(hoodieId);
	});

	it('detail produk & favorit memuat promo', async () => {
		await promo(kaosId);
		const slug = (await db.select().from(products).where(eq(products.id, kaosId)))[0]!.slug;
		expect(await findActiveProductBySlug(slug)).toMatchObject({
			price: 100_000,
			promoPrice: 80_000,
			promoPercent: 20
		});
		await toggleWishlist(buyerId, kaosId);
		expect((await listWishlist(buyerId))[0]).toMatchObject({ promoPrice: 80_000 });
	});
});

describe('aturan bundling (dua arah)', () => {
	it('produk yang punya promo tidak boleh jadi isi bundling; yang promonya berakhir/nonaktif lain hal', async () => {
		await promo(hoodieId); // hoodie belum di bundling mana pun
		const msg = await checkBundleComponents(db, [hoodieId]);
		expect(msg).toMatch(/Promo produk/);
		expect(msg).toMatch(/Hoodie/);
		// promo sudah berakhir → boleh
		await db.update(productPromos).set({ endsAt: iso(-1000) });
		expect(await checkBundleComponents(db, [hoodieId])).toBeNull();
		// promo nonaktif → boleh
		await db.update(productPromos).set({ endsAt: null, isActive: false });
		expect(await checkBundleComponents(db, [hoodieId])).toBeNull();
		// komponen yang sudah ada di paket ini (keepIds) tidak memblokir penyimpanan
		await db.update(productPromos).set({ isActive: true });
		expect(await checkBundleComponents(db, [hoodieId], [hoodieId])).toBeNull();
	});
});

describe('admin: Promo produk', () => {
	const post = (
		action: keyof typeof adminPromo.actions,
		fields: Record<string, string | string[]>,
		uid = adminId,
		role: 'admin' | 'konsumen' = 'admin'
	) => {
		const fd = new FormData();
		for (const [k, v] of Object.entries(fields)) {
			if (Array.isArray(v)) for (const x of v) fd.append(k, x);
			else fd.set(k, v);
		}
		return (adminPromo.actions[action] as (e: never) => Promise<unknown>)({
			locals: U(uid, role),
			request: new Request('http://x', { method: 'POST', body: fd })
		} as never) as Promise<{
			success?: boolean;
			message?: string;
			status?: number;
			data?: { errors?: Record<string, string[]>; message?: string };
		}>;
	};
	const promos = async () => await db.select().from(productPromos);
	const base = { type: 'percent', value: '20', isActive: 'on' };

	it('tambah BANYAK produk sekaligus dengan potongan & periode yang sama', async () => {
		const a = await mkProduct(100_000);
		const b = await mkProduct(60_000);
		const c = await mkProduct(40_000);
		const r = await post('simpan', {
			...base,
			productIds: [a.id, b.id, c.id].map(String),
			startsOn: '2026-12-01',
			endsOn: '2026-12-31'
		});
		expect(r.success).toBe(true);
		expect(r.message).toBe('3 produk ditambahkan ke promo.');
		expect((await promos()).map((p) => p.productId).sort()).toEqual([a.id, b.id, c.id].sort());
		expect(
			(await promos()).every((p) => p.type === 'percent' && p.value === 20 && p.isActive)
		).toBe(true);
		expect((await promos())[0].startsAt).toBe('2026-11-30T17:00:00.000Z'); // 00:00 WIB
		expect((await promos())[0].endsAt).toBe('2026-12-31T16:59:59.999Z'); // 23:59:59 WIB
	});

	it('atomik: satu produk bermasalah → tidak ada yang tersimpan, pesan menyebut produknya', async () => {
		const ok = await mkProduct(100_000);
		const bundled = kaosId; // isi paket bundling di fixture
		const r = await post('simpan', { ...base, productIds: [String(ok.id), String(bundled)] });
		expect(r.status).toBe(400);
		expect(r.data?.errors?.productId?.[0]).toMatch(/Kaos Classic/);
		expect(r.data?.errors?.productId?.[0]).toMatch(/isi paket bundling/);
		expect(await promos()).toHaveLength(0);
	});

	it('menolak: tanpa produk, produk ganda, persen > 90, nominal terlalu besar, banyak produk berlebih', async () => {
		const p = await mkProduct(50_000);
		expect((await post('simpan', base)).data?.errors?.productId?.[0]).toMatch(
			/minimal satu produk/
		);
		expect(
			(await post('simpan', { ...base, productIds: String(p.id), value: '95' })).data?.errors
				?.value?.[0]
		).toMatch(/maksimal 90/);
		expect(
			(await post('simpan', { ...base, type: 'fixed', value: '49500', productIds: String(p.id) }))
				.data?.errors?.productId?.[0]
		).toMatch(/terlalu besar/);
		expect((await post('simpan', { ...base, productIds: String(p.id) })).success).toBe(true);
		const dup = await post('simpan', { ...base, productIds: String(p.id) });
		expect(dup.data?.errors?.productId?.[0]).toMatch(/sudah ada di daftar promo/);
		expect(await promos()).toHaveLength(1);
	});

	it('hanya produk aktif & belum dihapus; paket bundling tidak ada di pilihan; ubah, nonaktifkan, hapus', async () => {
		const off = await mkProduct(80_000, { isActive: false });
		const gone = await mkProduct(80_000, { deletedAt: iso(-1000) });
		const r1 = await post('simpan', { ...base, productIds: String(off.id) });
		expect(r1.data?.errors?.productId?.[0]).toMatch(/tidak aktif/);
		const r2 = await post('simpan', { ...base, productIds: String(gone.id) });
		expect(r2.data?.errors?.productId?.[0]).toMatch(/tidak ditemukan/);

		const p = await mkProduct(100_000);
		await post('simpan', { ...base, productIds: String(p.id) });
		const id = String((await promos())[0].id);
		expect((await post('simpan', { ...base, id, type: 'fixed', value: '30000' })).success).toBe(
			true
		);
		expect((await promos())[0]).toMatchObject({ type: 'fixed', value: 30_000 });
		await post('toggle', { id, active: '0' });
		expect((await promos())[0].isActive).toBe(false);
		expect((await getLivePromos(db, [p.id])).size).toBe(0);
		expect((await post('hapus', { id })).success).toBe(true);
		expect(await promos()).toHaveLength(0);
	});

	it('halaman memuat produk yang BISA dipromo (kartu: foto, stok, kategori) tanpa isi bundling & yang sudah promo', async () => {
		const free = await mkProduct(75_000, { imageUrl: '/uploads/products/a.webp' });
		const taken = await mkProduct(75_000);
		await promo(taken.id);
		const page = (await adminPromo.load({
			locals: U(adminId, 'admin'),
			url: new URL('http://x/admin/promo')
		} as never)) as {
			eligible: {
				id: number;
				imageUrl: string | null;
				stock: number;
				categoryName: string | null;
			}[];
			bundledCount: number;
			stats: { aktif: number; total: number };
		};
		const ids = page.eligible.map((e) => e.id);
		expect(ids).toContain(free.id);
		expect(ids).toContain(hoodieId);
		expect(ids).not.toContain(taken.id); // sudah promo
		expect(ids).not.toContain(kaosId); // isi paket bundling
		expect(ids).not.toContain(topiId);
		expect(page.eligible.find((e) => e.id === free.id)).toMatchObject({
			imageUrl: '/uploads/products/a.webp',
			stock: 10,
			categoryName: 'Kaos'
		});
		expect(page.bundledCount).toBe(2);
		expect(page.stats).toMatchObject({ aktif: 1, total: 1 });
	});

	it('hanya admin', async () => {
		const p = await mkProduct(100_000);
		const r = await catchResult(() =>
			post('simpan', { ...base, productIds: String(p.id) }, buyerId, 'konsumen')
		);
		expect(!r.ok && r.error.status).toBe(403);
		expect(await promos()).toHaveLength(0);
	});

	it('produk yang kemudian masuk bundling tidak membuat hitungan harga promo salah (bundle tetap harga tetap)', async () => {
		// bundling memakai harga paket sendiri; promo pada komponen tidak mengubah harga paket di keranjang
		const [b] = await db.select().from(bundles);
		expect(b).toBeTruthy();
		await cartAdd(buyerId, 'bundle', b.id, 1);
		const c = await getCartDetails(buyerId);
		expect(c.items[0]).toMatchObject({
			price: b.price,
			originalPrice: null,
			voucherEligible: false
		});
		expect(await db.select().from(bundleItems).where(eq(bundleItems.bundleId, b.id))).toHaveLength(
			2
		);
		void sql;
		void categories;
	});
});
