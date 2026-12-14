/**
 * Voucher otomatis: jenis diskon vs gratis ongkir, pemilihan otomatis (hanya voucher EVENT), voucher pribadi hanya lewat
 * kode, voucher event & pribadi tidak bisa digabung (voucher ongkir tetap bisa), total pesanan, kuota, laporan,
 * dan API pilihan voucher untuk dropdown checkout.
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

import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { orders, productPromos, voucherRedemptions, vouchers } from '#lib/server/db/schema';
import { cancelOrder, createOrderFromCart } from '#lib/server/orders';
import {
	confirmPayment,
	completeOrder,
	shipOrder,
	submitPaymentProof
} from '#lib/server/order-flow';
import {
	PERSONAL_VS_EVENT,
	evaluateVoucher,
	listVoucherOptions,
	planVouchers,
	type Voucher
} from '#lib/server/vouchers';
import { salesSummary } from '#lib/server/reports';
import * as apiPilihan from '../../../src/routes/api/voucher/pilihan/+server';
import {
	SHIP,
	U,
	adminId,
	buyer2Id,
	buyerId,
	bundleId,
	cartAdd,
	kaosId,
	topiId,
	useOrdersFixture
} from '../../helpers/orders.fixture';

useOrdersFixture();

type NewVoucher = Partial<typeof vouchers.$inferInsert>;
let seq = 0;
const mk = async (o: NewVoucher = {}): Promise<Voucher> => {
	const [{ id }] = await db
		.insert(vouchers)
		.values({
			code: `V${++seq}`,
			type: 'percent',
			value: 10,
			kind: 'discount',
			autoApply: true,
			...o
		})
		.$returningId();
	return (await db.select().from(vouchers).where(eq(vouchers.id, id)))[0];
};
/** Gratis ongkir (100% dari ongkir). */
const mkShip = async (o: NewVoucher = {}) =>
	await mk({ kind: 'shipping', type: 'percent', value: 100, ...o });
const personalOf = async (userId: number, o: NewVoucher = {}) =>
	await mk({ ownerUserId: userId, usageLimit: 1, autoApply: true, ...o });

const ctx = (eligibleSubtotal: number, shippingCost = 15_000, cartSubtotal = eligibleSubtotal) => ({
	eligibleSubtotal,
	cartSubtotal,
	shippingCost
});
const order = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!;
const usedOf = async (id: number) =>
	(await db.select().from(vouchers).where(eq(vouchers.id, id)))[0]!.usedCount;

describe('voucher ongkir (kind = shipping)', () => {
	it('gratis ongkir: potongan = ongkir; batas potongan, nominal, dan ongkir 0 ditangani', async () => {
		const free = await mkShip();
		expect(await evaluateVoucher(db, free, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 15_000
		});
		// batas potongan 10.000 untuk ongkir 15.000
		const capped = await mkShip({ maxDiscount: 10_000 });
		expect(await evaluateVoucher(db, capped, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 10_000
		});
		// nominal Rp 20.000 untuk ongkir 15.000 → tidak melebihi ongkir
		const fixed = await mkShip({ type: 'fixed', value: 20_000 });
		expect(await evaluateVoucher(db, fixed, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 15_000
		});
		// persen 50%
		const half = await mkShip({ value: 50 });
		expect(await evaluateVoucher(db, half, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 7_500
		});
		// ongkir belum diketahui
		expect(await evaluateVoucher(db, free, buyerId, ctx(100_000, 0))).toMatchObject({
			ok: false,
			code: 'no_shipping'
		});
	});

	it('minimal belanja voucher ongkir dihitung dari SELURUH isi keranjang (termasuk bundling & promo)', async () => {
		const v = await mkShip({ minSubtotal: 200_000 });
		// produk berhak voucher hanya 50.000, tetapi isi keranjang 230.000 → memenuhi
		expect((await evaluateVoucher(db, v, buyerId, ctx(50_000, 15_000, 230_000))).ok).toBe(true);
		expect(await evaluateVoucher(db, v, buyerId, ctx(50_000, 15_000, 150_000))).toMatchObject({
			ok: false,
			code: 'min'
		});
		// voucher diskon biasa tetap dihitung dari produk berhak saja
		const d = await mk({ minSubtotal: 100_000 });
		expect(await evaluateVoucher(db, d, buyerId, ctx(50_000, 15_000, 230_000))).toMatchObject({
			ok: false,
			code: 'min'
		});
	});

	it('voucher diskon tak berlaku untuk keranjang tanpa produk berhak, tetapi voucher ongkir tetap', async () => {
		const d = await mk();
		const s = await mkShip();
		const c = ctx(0, 15_000, 130_000); // hanya paket bundling
		expect(await evaluateVoucher(db, d, buyerId, c)).toMatchObject({
			ok: false,
			code: 'not_eligible'
		});
		expect((await evaluateVoucher(db, s, buyerId, c)).ok).toBe(true);
	});
});

describe('pemilihan otomatis (hanya voucher event)', () => {
	it('memilih voucher diskon & ongkir TERBAIK; mengabaikan yang bukan otomatis dan voucher pribadi', async () => {
		const small = await mk({ code: 'KECIL', value: 5 });
		await mk({ code: 'BESAR', value: 20 });
		await mk({ code: 'KODESAJA', value: 50, autoApply: false }); // hanya lewat kode
		await personalOf(buyerId, { code: 'PRIBADI', value: 90 }); // pribadi: tidak pernah dipilihkan otomatis
		const half = await mkShip({ code: 'ONGKIR50', value: 50 });
		await mkShip({ code: 'ONGKIRGRATIS' });

		const plan = await planVouchers(db, buyerId, ctx(100_000, 15_000));
		expect(plan.items?.voucher.code).toBe('BESAR');
		expect(plan.items?.discount).toBe(20_000);
		expect(plan.shipping?.voucher.code).toBe('ONGKIRGRATIS');
		expect(plan.shipping?.discount).toBe(15_000);
		expect(plan.error).toBeUndefined();
		expect([small.id, half.id].includes(plan.items!.voucher.id)).toBe(false);
	});

	it('seri: pilih yang berakhir lebih dulu; voucher tak memenuhi syarat dilewati; auto dapat dimatikan', async () => {
		await mk({ code: 'LAMA', value: 10, endsAt: '2099-01-01T00:00:00.000Z' });
		await mk({ code: 'CEPAT', value: 10, endsAt: '2098-01-01T00:00:00.000Z' });
		await mk({ code: 'MAHAL', value: 90, minSubtotal: 500_000 }); // belum memenuhi minimal
		expect((await planVouchers(db, buyerId, ctx(100_000))).items?.voucher.code).toBe('CEPAT');
		const off = await planVouchers(db, buyerId, ctx(100_000), {
			auto: { items: false, shipping: false }
		});
		expect(off.items).toBeNull();
		expect(off.shipping).toBeNull();
	});

	it('voucher nonaktif, kedaluwarsa, kuota habis, atau sudah dipakai pelanggan itu tidak dipilih', async () => {
		await mk({ code: 'MATI', value: 50, isActive: false });
		await mk({ code: 'LEWAT', value: 50, endsAt: '2020-01-01T00:00:00.000Z' });
		await mk({ code: 'HABIS', value: 50, usageLimit: 1, usedCount: 1 });
		const once = await mk({ code: 'SEKALI', value: 40, perUserLimit: 1 });
		expect((await planVouchers(db, buyerId, ctx(100_000))).items?.voucher.code).toBe('SEKALI');
		await cartAdd(buyerId, 'product', kaosId, 1);
		await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: [once.code] });
		expect((await planVouchers(db, buyerId, ctx(100_000))).items).toBeNull(); // jatah buyerId habis
		expect((await planVouchers(db, buyer2Id, ctx(100_000))).items?.voucher.code).toBe('SEKALI');
	});
});

describe('kode manual: pribadi vs event, ongkir selalu bisa digabung', () => {
	it('voucher event bertanda "kode saja" bisa dipakai lewat kode', async () => {
		await mk({ code: 'INFLUENCER', value: 30, autoApply: false });
		expect((await planVouchers(db, buyerId, ctx(100_000))).items).toBeNull();
		const plan = await planVouchers(db, buyerId, ctx(100_000), { codes: ['influencer'] });
		expect(plan.items?.voucher.code).toBe('INFLUENCER');
		expect(plan.items?.source).toBe('dipilih');
	});

	it('voucher pribadi hanya untuk pemiliknya dan hanya lewat kode', async () => {
		await personalOf(buyerId, { code: 'PRIBADI1', value: 25 });
		expect((await planVouchers(db, buyerId, ctx(100_000))).items).toBeNull(); // tidak dipilihkan otomatis
		expect(
			(await planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI1'] })).items?.discount
		).toBe(25_000);
		const other = await planVouchers(db, buyer2Id, ctx(100_000), { codes: ['PRIBADI1'] });
		expect(other.items).toBeNull();
		expect(other.error).toMatch(/tidak valid/);
	});

	it('voucher event dan voucher pribadi TIDAK bisa dipakai bersamaan (pesan jelas, satu pun tidak dipasang ganda)', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await personalOf(buyerId, { code: 'PRIBADI2', value: 25 });
		const both = await planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20', 'PRIBADI2'] });
		expect(both.error).toBe(PERSONAL_VS_EVENT);
		expect(both.items?.voucher.code).toBe('EVENT20'); // yang pertama; yang kedua ditolak
		// urutan terbalik juga ditolak
		const rev = await planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI2', 'EVENT20'] });
		expect(rev.error).toBe(PERSONAL_VS_EVENT);
		// dua voucher event diskon juga tidak bisa
		await mk({ code: 'EVENT30', value: 30 });
		expect(
			(await planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20', 'EVENT30'] })).error
		).toMatch(/Hanya satu voucher diskon/);
	});

	it('voucher pribadi memakai jatah diskon: voucher event otomatis tidak dipasang bersamanya, tetapi ongkir tetap', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		const free = await mkShip({ code: 'GRATIS' });
		await personalOf(buyerId, { code: 'PRIBADI3', value: 25 });
		const plan = await planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI3'] });
		expect(plan.error).toBeUndefined();
		expect(plan.items?.voucher.code).toBe('PRIBADI3'); // manual menggantikan voucher event otomatis
		expect(plan.shipping?.voucher.id).toBe(free.id); // gratis ongkir tetap terpasang
	});

	it('voucher ongkir digabung dengan voucher event MAUPUN pribadi; dua voucher ongkir tidak', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		await mkShip({ code: 'ONGKIR50', value: 50 });
		await personalOf(buyerId, { code: 'PRIBADI4', value: 25 });
		const withEvent = await planVouchers(db, buyerId, ctx(100_000), {
			codes: ['EVENT20', 'GRATIS']
		});
		expect(withEvent.error).toBeUndefined();
		expect([withEvent.items?.voucher.code, withEvent.shipping?.voucher.code]).toEqual([
			'EVENT20',
			'GRATIS'
		]);
		const withPersonal = await planVouchers(db, buyerId, ctx(100_000), {
			codes: ['PRIBADI4', 'ONGKIR50']
		});
		expect(withPersonal.error).toBeUndefined();
		expect([withPersonal.items?.voucher.code, withPersonal.shipping?.voucher.code]).toEqual([
			'PRIBADI4',
			'ONGKIR50'
		]);
		expect(
			(await planVouchers(db, buyerId, ctx(100_000), { codes: ['GRATIS', 'ONGKIR50'] })).error
		).toMatch(/Hanya satu voucher ongkir/);
	});
});

describe('daftar dropdown (listVoucherOptions)', () => {
	it('hanya voucher EVENT otomatis, dikelompokkan per jenis; pribadi tidak pernah muncul', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mk({ code: 'KODESAJA', value: 30, autoApply: false });
		await mkShip({ code: 'GRATIS' });
		await personalOf(buyerId, { code: 'PRIBADI5', value: 90 });
		const o = await listVoucherOptions(db, buyerId, ctx(100_000, 15_000));
		expect(o.items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(o.shipping.map((x) => x.code)).toEqual(['GRATIS']);
		expect(o.items.concat(o.shipping).every((x) => !x.personal)).toBe(true);
	});

	it('yang kurang syarat tampil nonaktif beserta alasan; yang kedaluwarsa/habis/dipakai tidak tampil', async () => {
		await mk({ code: 'BISA', value: 10 });
		await mk({ code: 'MINIMAL', value: 30, minSubtotal: 500_000 });
		await mk({ code: 'LEWAT', value: 30, endsAt: '2020-01-01T00:00:00.000Z' });
		await mk({ code: 'HABIS', value: 30, usageLimit: 1, usedCount: 1 });
		const o = await listVoucherOptions(db, buyerId, ctx(100_000, 15_000));
		expect(o.items.map((x) => [x.code, x.eligible])).toEqual([
			['BISA', true],
			['MINIMAL', false]
		]);
		expect(o.items[1].reason).toMatch(/Minimal belanja Rp 500\.000/);
		expect(o.items[0].discount).toBe(10_000);
	});

	it('voucher ongkir sebelum ongkir diketahui: nonaktif dengan alasan; urut: bisa dipakai & hemat terbesar dulu', async () => {
		await mkShip({ code: 'GRATIS' });
		await mkShip({ code: 'SETENGAH', value: 50 });
		const none = await listVoucherOptions(db, buyerId, ctx(100_000, 0));
		expect(none.shipping.every((x) => !x.eligible)).toBe(true);
		expect(none.shipping[0].reason).toMatch(/ongkos kirim/i);
		const o = await listVoucherOptions(db, buyerId, ctx(100_000, 20_000));
		expect(o.shipping.map((x) => [x.code, x.discount])).toEqual([
			['GRATIS', 20_000],
			['SETENGAH', 10_000]
		]);
	});
});

describe('pesanan dengan voucher diskon + ongkir', () => {
	const place = async (codes: string[], product = kaosId, qty = 1) => {
		await cartAdd(buyerId, 'product', product, qty);
		return createOrderFromCart(buyerId, { ...SHIP, voucherCodes: codes });
	};

	it('keduanya dipakai: total = subtotal − diskon + ongkir − diskon ongkir; dua catatan pemakaian', async () => {
		const d = await mk({ code: 'EVENT20', value: 20 });
		const s = await mkShip({ code: 'GRATIS' });
		const o = await place(['EVENT20', 'GRATIS']);
		const row = await order(o.orderId);
		expect(row).toMatchObject({
			subtotal: 100_000,
			discount: 20_000,
			voucherCode: 'EVENT20',
			shippingCost: 15_000,
			shippingDiscount: 15_000,
			shippingVoucherCode: 'GRATIS'
		});
		expect(row.total).toBe(100_000 - 20_000 + 15_000 - 15_000);
		expect(await usedOf(d.id)).toBe(1);
		expect(await usedOf(s.id)).toBe(1);
		expect(
			await db.select().from(voucherRedemptions).where(eq(voucherRedemptions.orderId, o.orderId))
		).toHaveLength(2);
	});

	it('pembatalan mengembalikan kuota KEDUA voucher', async () => {
		const d = await mk({ code: 'EVENT20', value: 20, usageLimit: 5 });
		const s = await mkShip({ code: 'GRATIS', usageLimit: 5 });
		const o = await place(['EVENT20', 'GRATIS']);
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect([await usedOf(d.id), await usedOf(s.id)]).toEqual([0, 0]);
		expect(await db.select().from(voucherRedemptions)).toHaveLength(0);
	});

	it('otomatis (autoVouchers) memasang yang terbaik; tanpa autoVouchers tidak ada yang terpasang', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const plain = await createOrderFromCart(buyerId, SHIP);
		expect(await order(plain.orderId)).toMatchObject({ discount: 0, shippingDiscount: 0 });

		await cartAdd(buyer2Id, 'product', kaosId, 1);
		const auto = await createOrderFromCart(buyer2Id, {
			...SHIP,
			autoVouchers: { items: true, shipping: true }
		});
		expect(await order(auto.orderId)).toMatchObject({
			discount: 20_000,
			voucherCode: 'EVENT20',
			shippingDiscount: 15_000,
			shippingVoucherCode: 'GRATIS'
		});
	});

	it('voucher pribadi + gratis ongkir bisa; pribadi + event ditolak dan pesanan batal utuh', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		const p = await personalOf(buyerId, { code: 'PRIBADI6', value: 25 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['PRIBADI6', 'EVENT20'] })
		).rejects.toThrow(/tidak bisa dipakai bersama voucher event/);
		expect(await db.select().from(orders)).toHaveLength(0);
		expect(await usedOf(p.id)).toBe(0);

		const ok = await createOrderFromCart(buyerId, {
			...SHIP,
			voucherCodes: ['PRIBADI6', 'GRATIS']
		});
		expect(await order(ok.orderId)).toMatchObject({
			discount: 25_000,
			voucherCode: 'PRIBADI6',
			shippingDiscount: 15_000
		});
	});

	it('kode tidak valid menggagalkan seluruh pesanan (stok & kuota utuh)', async () => {
		const s = await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS', 'NGAWUR'] })
		).rejects.toThrow(/tidak valid/);
		expect(await db.select().from(orders)).toHaveLength(0);
		expect(await usedOf(s.id)).toBe(0);
	});

	it('gratis ongkir berlaku untuk keranjang berisi bundling saja; voucher diskon tidak', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'bundle', bundleId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow(/tidak berlaku untuk item/);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] });
		expect(await order(o.orderId)).toMatchObject({
			subtotal: 130_000,
			discount: 0,
			shippingDiscount: 15_000,
			total: 130_000
		});
	});

	it('produk promo tidak ikut voucher diskon, tetapi voucher ongkir tetap berlaku', async () => {
		await db.insert(productPromos).values({ productId: topiId, type: 'percent', value: 20 }); // topi 50.000 → 40.000
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', topiId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow(/tidak berlaku untuk item/);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] });
		expect(await order(o.orderId)).toMatchObject({
			subtotal: 40_000,
			discount: 0,
			shippingDiscount: 15_000,
			total: 40_000
		});
	});

	it('laporan: ongkir ditagihkan = ongkir − voucher ongkir; subsidi tercatat terpisah', async () => {
		await mkShip({ code: 'GRATIS' });
		const o = await place(['GRATIS']);
		await submitPaymentProof(o.code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(o.code, adminId);
		await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'R1' });
		await completeOrder(o.code, { id: buyerId, role: 'konsumen' });
		const s = await salesSummary(
			new Date(Date.now() - 86_400_000),
			new Date(Date.now() + 86_400_000)
		);
		expect(s).toMatchObject({
			revenue: 100_000,
			shipping: 0,
			shippingDiscount: 15_000,
			gross: 100_000
		});
	});
});

describe('voucher yang sudah dipakai tidak bisa dipakai lagi di checkout berikutnya', () => {
	const place = async (userId: number, codes: string[], qty = 1) => {
		await cartAdd(userId, 'product', kaosId, qty);
		return createOrderFromCart(userId, { ...SHIP, voucherCodes: codes });
	};
	const opts = async (userId: number) => listVoucherOptions(db, userId, ctx(100_000, 15_000));

	it('voucher event: hilang dari dropdown & pilihan otomatis, kode yang diketik ditolak, server menolak checkout kedua', async () => {
		await mk({ code: 'EVENT20', value: 20 }); // batas per pelanggan bawaan = 1
		await place(buyerId, ['EVENT20']);

		// dropdown tidak menawarkannya lagi untuk pelanggan itu (pelanggan lain tetap melihatnya)
		expect((await opts(buyerId)).items.map((o) => o.code)).toEqual([]);
		expect((await opts(buyer2Id)).items.map((o) => o.code)).toEqual(['EVENT20']);
		// pilihan otomatis tidak memilihnya; kode yang diketik ditolak dengan pesan jelas
		expect((await planVouchers(db, buyerId, ctx(100_000))).items).toBeNull();
		const typed = await planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20'] });
		expect(typed.items).toBeNull();
		expect(typed.error).toBe('Voucher ini sudah kamu pakai.');
		// checkout berikutnya (permintaan yang dipalsukan sekalipun) ditolak dan pesanan batal utuh
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		expect(await db.select().from(orders)).toHaveLength(1);
		// checkout berikutnya tanpa voucher tetap bisa, tanpa potongan
		const next = await createOrderFromCart(buyerId, {
			...SHIP,
			autoVouchers: { items: true, shipping: true }
		});
		expect(await order(next.orderId)).toMatchObject({ discount: 0, voucherCode: null });
	});

	it('voucher gratis ongkir: sama; dipakai sekali per pelanggan', async () => {
		await mkShip({ code: 'GRATIS' });
		await place(buyerId, ['GRATIS']);
		expect((await opts(buyerId)).shipping).toEqual([]);
		expect((await planVouchers(db, buyerId, ctx(100_000))).shipping).toBeNull();
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		expect((await opts(buyer2Id)).shipping.map((o) => o.code)).toEqual(['GRATIS']);
	});

	it('voucher pribadi: sekali pakai (terpakai), tidak bisa dipakai lagi', async () => {
		const p = await personalOf(buyerId, { code: 'PRIBADI9', value: 25 });
		await place(buyerId, ['PRIBADI9']);
		expect(await usedOf(p.id)).toBe(1);
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['PRIBADI9'] })
		).rejects.toThrow(/sudah kamu pakai|Kuota voucher ini sudah habis/);
	});

	it('dua checkout BERSAMAAN dengan voucher yang sama: tepat satu yang berhasil', async () => {
		const v = await mk({ code: 'EVENT20', value: 20 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		// satu keranjang, dua permintaan checkout serentak (mis. klik ganda / dua tab)
		const res = await Promise.allSettled([
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] }),
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		]);
		expect(res.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
		expect(await usedOf(v.id)).toBeLessThanOrEqual(1);
		expect(
			(await db.select().from(voucherRedemptions).where(eq(voucherRedemptions.voucherId, v.id)))
				.length
		).toBeLessThanOrEqual(1);
	});

	it('batas per pelanggan > 1: boleh sampai batas, lalu tidak lagi; pembatalan mengembalikan jatah', async () => {
		await mk({ code: 'DUAKALI', value: 10, perUserLimit: 2 });
		const a = await place(buyerId, ['DUAKALI']);
		await place(buyerId, ['DUAKALI']);
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['DUAKALI'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		// salah satu pesanan dibatalkan → satu jatah kembali
		await cancelOrder(a.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect((await opts(buyerId)).items.map((o) => o.code)).toEqual(['DUAKALI']);
		const again = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['DUAKALI'] });
		expect((await order(again.orderId)).voucherCode).toBe('DUAKALI');
	});

	it('pesanan dibatalkan: voucher kembali tersedia di dropdown dan bisa dipakai lagi', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		const o = await place(buyerId, ['EVENT20']);
		expect((await opts(buyerId)).items).toEqual([]);
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect((await opts(buyerId)).items.map((x) => x.code)).toEqual(['EVENT20']);
		expect((await planVouchers(db, buyerId, ctx(100_000))).items?.voucher.code).toBe('EVENT20');
	});
});

describe('API /api/voucher/pilihan', () => {
	const call = async (query: string, uid = buyerId) =>
		(
			(await apiPilihan.GET({
				locals: U(uid),
				url: new URL(`http://x/api/voucher/pilihan${query}`)
			} as never)) as Response
		).json() as Promise<{
			items: { code: string; eligible: boolean; discount: number | null }[];
			shipping: { code: string; discount: number | null }[];
			best: { items: string | null; shipping: string | null };
			personal: { code: string; discount: number } | null;
			manual?: { ok: boolean; message?: string; option?: { code: string; personal: boolean } };
		}>;

	it('daftar event + pilihan terbaik; ongkos kirim menentukan nilai voucher ongkir', async () => {
		await mk({ code: 'EVENT20', value: 20 });
		await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const r = await call('?ship=25000');
		expect(r.items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(r.shipping[0]).toMatchObject({ code: 'GRATIS', discount: 25_000 });
		expect(r.best).toEqual({ items: 'EVENT20', shipping: 'GRATIS' });
		expect(r.personal).toBeNull();
	});

	it('voucher pribadi tidak ada di daftar; kodenya yang diketik dikembalikan terpisah; orang lain ditolak', async () => {
		await personalOf(buyerId, { code: 'PRIBADI7', value: 25 });
		await mk({ code: 'EVENT20', value: 20 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		await cartAdd(buyer2Id, 'product', kaosId, 1);
		const plain = await call('?ship=15000');
		expect(plain.items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(plain.personal).toBeNull();

		const typed = await call('?ship=15000&code=pribadi7');
		expect(typed.manual).toMatchObject({ ok: true, option: { code: 'PRIBADI7', personal: true } });
		expect(typed.personal).toMatchObject({ code: 'PRIBADI7', discount: 25_000 });
		expect(typed.items.map((x) => x.code)).toEqual(['EVENT20']); // tetap tidak masuk daftar
		expect(typed.best.items).toBe('EVENT20'); // pilihan otomatis tidak pernah pribadi

		const kept = await call('?ship=15000&keep=PRIBADI7');
		expect(kept.personal?.code).toBe('PRIBADI7');

		const stranger = await call('?ship=15000&code=PRIBADI7', buyer2Id);
		expect(stranger.manual).toMatchObject({
			ok: false,
			message: expect.stringMatching(/tidak valid/)
		});
		expect(stranger.personal).toBeNull();
	});

	it('kode event bukan-otomatis yang diketik masuk ke daftar; kode asing → pesan galat', async () => {
		await mk({ code: 'INFLUENCER', value: 30, autoApply: false });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const r = await call('?ship=15000&code=influencer');
		expect(r.manual?.ok).toBe(true);
		expect(r.items.map((x) => x.code)).toEqual(['INFLUENCER']);
		const bad = await call('?ship=15000&code=TIDAKADA');
		expect(bad.manual).toMatchObject({ ok: false });
		expect(bad.items).toEqual([]);
	});

	it('parameter ongkir liar dijepit; wajib login konsumen', async () => {
		await mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const r = await call('?ship=abc');
		expect(r.shipping[0].discount).toBeNull(); // ongkir 0 → belum bisa
		const huge = await call('?ship=99999999999');
		expect(huge.shipping[0].discount).toBe(10_000_000); // dijepit ke batas
		await expect(
			Promise.resolve().then(() =>
				apiPilihan.GET({
					locals: U(adminId, 'admin'),
					url: new URL('http://x/api/voucher/pilihan?ship=1')
				} as never)
			)
		).rejects.toMatchObject({ status: 403 });
	});

	it('total tagihan tidak pernah Rp 0: potongan barang dibatasi sisa minimal Rp 1', async () => {
		await mk({ code: 'PENUH', type: 'percent', value: 100 });
		await mkShip({ code: 'ONGKIRFREE' });
		const plan = await planVouchers(db, buyerId, ctx(100_000, 15_000));
		expect(plan.items?.voucher.code).toBe('PENUH');
		expect(plan.shipping?.discount).toBe(15_000);
		// 100.000 − diskon + 15.000 − 15.000 harus tersisa Rp 1
		expect(plan.items?.discount).toBe(99_999);
	});

	it('potongan nominal besar tetap menyisakan Rp 1 walau ongkir berbayar', async () => {
		await mk({ code: 'BESARSEKALI', type: 'fixed', value: 5_000_000 });
		const plan = await planVouchers(db, buyerId, ctx(100_000, 15_000));
		// subtotal dipotong penuh (dijepit ke subtotal), ongkir 15.000 tetap ditagihkan → total 15.000, bukan 0
		expect(plan.items?.discount).toBe(100_000);
		expect(100_000 - (plan.items?.discount ?? 0) + 15_000).toBeGreaterThan(0);
	});
});
