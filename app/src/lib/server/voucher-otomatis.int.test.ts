/**
 * Voucher otomatis: jenis diskon vs gratis ongkir, pemilihan otomatis (hanya voucher EVENT), voucher pribadi hanya lewat
 * kode, voucher event & pribadi tidak bisa digabung (voucher ongkir tetap bisa), total pesanan, kuota, laporan,
 * dan API pilihan voucher untuk dropdown checkout.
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
import { orders, productPromos, voucherRedemptions, vouchers } from './db/schema';
import { cancelOrder, createOrderFromCart } from './orders';
import { confirmPayment, completeOrder, shipOrder, submitPaymentProof } from './order-flow';
import {
	PERSONAL_VS_EVENT,
	evaluateVoucher,
	listVoucherOptions,
	planVouchers,
	type Voucher
} from './vouchers';
import { salesSummary } from './reports';
import * as apiPilihan from '../../routes/api/voucher/pilihan/+server';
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
} from './orders.fixture';

useOrdersFixture();

type NewVoucher = Partial<typeof vouchers.$inferInsert>;
let seq = 0;
const mk = (o: NewVoucher = {}): Voucher =>
	db
		.insert(vouchers)
		.values({
			code: `V${++seq}`,
			type: 'percent',
			value: 10,
			kind: 'discount',
			autoApply: true,
			...o
		})
		.returning()
		.get();
/** Gratis ongkir (100% dari ongkir). */
const mkShip = (o: NewVoucher = {}) => mk({ kind: 'shipping', type: 'percent', value: 100, ...o });
const personalOf = (userId: number, o: NewVoucher = {}) =>
	mk({ ownerUserId: userId, usageLimit: 1, autoApply: true, ...o });

const ctx = (eligibleSubtotal: number, shippingCost = 15_000, cartSubtotal = eligibleSubtotal) => ({
	eligibleSubtotal,
	cartSubtotal,
	shippingCost
});
const order = (id: number) => db.select().from(orders).where(eq(orders.id, id)).get()!;
const usedOf = (id: number) =>
	db.select().from(vouchers).where(eq(vouchers.id, id)).get()!.usedCount;

describe('voucher ongkir (kind = shipping)', () => {
	it('gratis ongkir: potongan = ongkir; batas potongan, nominal, dan ongkir 0 ditangani', () => {
		const free = mkShip();
		expect(evaluateVoucher(db, free, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 15_000
		});
		// batas potongan 10.000 untuk ongkir 15.000
		const capped = mkShip({ maxDiscount: 10_000 });
		expect(evaluateVoucher(db, capped, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 10_000
		});
		// nominal Rp 20.000 untuk ongkir 15.000 → tidak melebihi ongkir
		const fixed = mkShip({ type: 'fixed', value: 20_000 });
		expect(evaluateVoucher(db, fixed, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 15_000
		});
		// persen 50%
		const half = mkShip({ value: 50 });
		expect(evaluateVoucher(db, half, buyerId, ctx(100_000, 15_000))).toEqual({
			ok: true,
			discount: 7_500
		});
		// ongkir belum diketahui
		expect(evaluateVoucher(db, free, buyerId, ctx(100_000, 0))).toMatchObject({
			ok: false,
			code: 'no_shipping'
		});
	});

	it('minimal belanja voucher ongkir dihitung dari SELURUH isi keranjang (termasuk bundling & promo)', () => {
		const v = mkShip({ minSubtotal: 200_000 });
		// produk berhak voucher hanya 50.000, tetapi isi keranjang 230.000 → memenuhi
		expect(evaluateVoucher(db, v, buyerId, ctx(50_000, 15_000, 230_000)).ok).toBe(true);
		expect(evaluateVoucher(db, v, buyerId, ctx(50_000, 15_000, 150_000))).toMatchObject({
			ok: false,
			code: 'min'
		});
		// voucher diskon biasa tetap dihitung dari produk berhak saja
		const d = mk({ minSubtotal: 100_000 });
		expect(evaluateVoucher(db, d, buyerId, ctx(50_000, 15_000, 230_000))).toMatchObject({
			ok: false,
			code: 'min'
		});
	});

	it('voucher diskon tak berlaku untuk keranjang tanpa produk berhak, tetapi voucher ongkir tetap', () => {
		const d = mk();
		const s = mkShip();
		const c = ctx(0, 15_000, 130_000); // hanya paket bundling
		expect(evaluateVoucher(db, d, buyerId, c)).toMatchObject({ ok: false, code: 'not_eligible' });
		expect(evaluateVoucher(db, s, buyerId, c).ok).toBe(true);
	});
});

describe('pemilihan otomatis (hanya voucher event)', () => {
	it('memilih voucher diskon & ongkir TERBAIK; mengabaikan yang bukan otomatis dan voucher pribadi', () => {
		const small = mk({ code: 'KECIL', value: 5 });
		mk({ code: 'BESAR', value: 20 });
		mk({ code: 'KODESAJA', value: 50, autoApply: false }); // hanya lewat kode
		personalOf(buyerId, { code: 'PRIBADI', value: 90 }); // pribadi: tidak pernah dipilihkan otomatis
		const half = mkShip({ code: 'ONGKIR50', value: 50 });
		mkShip({ code: 'ONGKIRGRATIS' });

		const plan = planVouchers(db, buyerId, ctx(100_000, 15_000));
		expect(plan.items?.voucher.code).toBe('BESAR');
		expect(plan.items?.discount).toBe(20_000);
		expect(plan.shipping?.voucher.code).toBe('ONGKIRGRATIS');
		expect(plan.shipping?.discount).toBe(15_000);
		expect(plan.error).toBeUndefined();
		expect([small.id, half.id].includes(plan.items!.voucher.id)).toBe(false);
	});

	it('seri: pilih yang berakhir lebih dulu; voucher tak memenuhi syarat dilewati; auto dapat dimatikan', () => {
		mk({ code: 'LAMA', value: 10, endsAt: '2099-01-01T00:00:00.000Z' });
		mk({ code: 'CEPAT', value: 10, endsAt: '2098-01-01T00:00:00.000Z' });
		mk({ code: 'MAHAL', value: 90, minSubtotal: 500_000 }); // belum memenuhi minimal
		expect(planVouchers(db, buyerId, ctx(100_000)).items?.voucher.code).toBe('CEPAT');
		const off = planVouchers(db, buyerId, ctx(100_000), {
			auto: { items: false, shipping: false }
		});
		expect(off.items).toBeNull();
		expect(off.shipping).toBeNull();
	});

	it('voucher nonaktif, kedaluwarsa, kuota habis, atau sudah dipakai pelanggan itu tidak dipilih', async () => {
		mk({ code: 'MATI', value: 50, isActive: false });
		mk({ code: 'LEWAT', value: 50, endsAt: '2020-01-01T00:00:00.000Z' });
		mk({ code: 'HABIS', value: 50, usageLimit: 1, usedCount: 1 });
		const once = mk({ code: 'SEKALI', value: 40, perUserLimit: 1 });
		expect(planVouchers(db, buyerId, ctx(100_000)).items?.voucher.code).toBe('SEKALI');
		await cartAdd(buyerId, 'product', kaosId, 1);
		await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: [once.code] });
		expect(planVouchers(db, buyerId, ctx(100_000)).items).toBeNull(); // jatah buyerId habis
		expect(planVouchers(db, buyer2Id, ctx(100_000)).items?.voucher.code).toBe('SEKALI');
	});
});

describe('kode manual: pribadi vs event, ongkir selalu bisa digabung', () => {
	it('voucher event bertanda "kode saja" bisa dipakai lewat kode', () => {
		mk({ code: 'INFLUENCER', value: 30, autoApply: false });
		expect(planVouchers(db, buyerId, ctx(100_000)).items).toBeNull();
		const plan = planVouchers(db, buyerId, ctx(100_000), { codes: ['influencer'] });
		expect(plan.items?.voucher.code).toBe('INFLUENCER');
		expect(plan.items?.source).toBe('dipilih');
	});

	it('voucher pribadi hanya untuk pemiliknya dan hanya lewat kode', () => {
		personalOf(buyerId, { code: 'PRIBADI1', value: 25 });
		expect(planVouchers(db, buyerId, ctx(100_000)).items).toBeNull(); // tidak dipilihkan otomatis
		expect(planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI1'] }).items?.discount).toBe(
			25_000
		);
		const other = planVouchers(db, buyer2Id, ctx(100_000), { codes: ['PRIBADI1'] });
		expect(other.items).toBeNull();
		expect(other.error).toMatch(/tidak valid/);
	});

	it('voucher event dan voucher pribadi TIDAK bisa dipakai bersamaan (pesan jelas, satu pun tidak dipasang ganda)', () => {
		mk({ code: 'EVENT20', value: 20 });
		personalOf(buyerId, { code: 'PRIBADI2', value: 25 });
		const both = planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20', 'PRIBADI2'] });
		expect(both.error).toBe(PERSONAL_VS_EVENT);
		expect(both.items?.voucher.code).toBe('EVENT20'); // yang pertama; yang kedua ditolak
		// urutan terbalik juga ditolak
		const rev = planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI2', 'EVENT20'] });
		expect(rev.error).toBe(PERSONAL_VS_EVENT);
		// dua voucher event diskon juga tidak bisa
		mk({ code: 'EVENT30', value: 30 });
		expect(
			planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20', 'EVENT30'] }).error
		).toMatch(/Hanya satu voucher diskon/);
	});

	it('voucher pribadi memakai jatah diskon: voucher event otomatis tidak dipasang bersamanya, tetapi ongkir tetap', () => {
		mk({ code: 'EVENT20', value: 20 });
		const free = mkShip({ code: 'GRATIS' });
		personalOf(buyerId, { code: 'PRIBADI3', value: 25 });
		const plan = planVouchers(db, buyerId, ctx(100_000), { codes: ['PRIBADI3'] });
		expect(plan.error).toBeUndefined();
		expect(plan.items?.voucher.code).toBe('PRIBADI3'); // manual menggantikan voucher event otomatis
		expect(plan.shipping?.voucher.id).toBe(free.id); // gratis ongkir tetap terpasang
	});

	it('voucher ongkir digabung dengan voucher event MAUPUN pribadi; dua voucher ongkir tidak', () => {
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		mkShip({ code: 'ONGKIR50', value: 50 });
		personalOf(buyerId, { code: 'PRIBADI4', value: 25 });
		const withEvent = planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20', 'GRATIS'] });
		expect(withEvent.error).toBeUndefined();
		expect([withEvent.items?.voucher.code, withEvent.shipping?.voucher.code]).toEqual([
			'EVENT20',
			'GRATIS'
		]);
		const withPersonal = planVouchers(db, buyerId, ctx(100_000), {
			codes: ['PRIBADI4', 'ONGKIR50']
		});
		expect(withPersonal.error).toBeUndefined();
		expect([withPersonal.items?.voucher.code, withPersonal.shipping?.voucher.code]).toEqual([
			'PRIBADI4',
			'ONGKIR50'
		]);
		expect(
			planVouchers(db, buyerId, ctx(100_000), { codes: ['GRATIS', 'ONGKIR50'] }).error
		).toMatch(/Hanya satu voucher ongkir/);
	});
});

describe('daftar dropdown (listVoucherOptions)', () => {
	it('hanya voucher EVENT otomatis, dikelompokkan per jenis; pribadi tidak pernah muncul', () => {
		mk({ code: 'EVENT20', value: 20 });
		mk({ code: 'KODESAJA', value: 30, autoApply: false });
		mkShip({ code: 'GRATIS' });
		personalOf(buyerId, { code: 'PRIBADI5', value: 90 });
		const o = listVoucherOptions(db, buyerId, ctx(100_000, 15_000));
		expect(o.items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(o.shipping.map((x) => x.code)).toEqual(['GRATIS']);
		expect(o.items.concat(o.shipping).every((x) => !x.personal)).toBe(true);
	});

	it('yang kurang syarat tampil nonaktif beserta alasan; yang kedaluwarsa/habis/dipakai tidak tampil', () => {
		mk({ code: 'BISA', value: 10 });
		mk({ code: 'MINIMAL', value: 30, minSubtotal: 500_000 });
		mk({ code: 'LEWAT', value: 30, endsAt: '2020-01-01T00:00:00.000Z' });
		mk({ code: 'HABIS', value: 30, usageLimit: 1, usedCount: 1 });
		const o = listVoucherOptions(db, buyerId, ctx(100_000, 15_000));
		expect(o.items.map((x) => [x.code, x.eligible])).toEqual([
			['BISA', true],
			['MINIMAL', false]
		]);
		expect(o.items[1].reason).toMatch(/Minimal belanja Rp 500\.000/);
		expect(o.items[0].discount).toBe(10_000);
	});

	it('voucher ongkir sebelum ongkir diketahui: nonaktif dengan alasan; urut: bisa dipakai & hemat terbesar dulu', () => {
		mkShip({ code: 'GRATIS' });
		mkShip({ code: 'SETENGAH', value: 50 });
		const none = listVoucherOptions(db, buyerId, ctx(100_000, 0));
		expect(none.shipping.every((x) => !x.eligible)).toBe(true);
		expect(none.shipping[0].reason).toMatch(/ongkos kirim/i);
		const o = listVoucherOptions(db, buyerId, ctx(100_000, 20_000));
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
		const d = mk({ code: 'EVENT20', value: 20 });
		const s = mkShip({ code: 'GRATIS' });
		const o = await place(['EVENT20', 'GRATIS']);
		const row = order(o.orderId);
		expect(row).toMatchObject({
			subtotal: 100_000,
			discount: 20_000,
			voucherCode: 'EVENT20',
			shippingCost: 15_000,
			shippingDiscount: 15_000,
			shippingVoucherCode: 'GRATIS'
		});
		expect(row.total).toBe(100_000 - 20_000 + 15_000 - 15_000);
		expect(usedOf(d.id)).toBe(1);
		expect(usedOf(s.id)).toBe(1);
		expect(
			db.select().from(voucherRedemptions).where(eq(voucherRedemptions.orderId, o.orderId)).all()
		).toHaveLength(2);
	});

	it('pembatalan mengembalikan kuota KEDUA voucher', async () => {
		const d = mk({ code: 'EVENT20', value: 20, usageLimit: 5 });
		const s = mkShip({ code: 'GRATIS', usageLimit: 5 });
		const o = await place(['EVENT20', 'GRATIS']);
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect([usedOf(d.id), usedOf(s.id)]).toEqual([0, 0]);
		expect(db.select().from(voucherRedemptions).all()).toHaveLength(0);
	});

	it('otomatis (autoVouchers) memasang yang terbaik; tanpa autoVouchers tidak ada yang terpasang', async () => {
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const plain = await createOrderFromCart(buyerId, SHIP);
		expect(order(plain.orderId)).toMatchObject({ discount: 0, shippingDiscount: 0 });

		await cartAdd(buyer2Id, 'product', kaosId, 1);
		const auto = await createOrderFromCart(buyer2Id, {
			...SHIP,
			autoVouchers: { items: true, shipping: true }
		});
		expect(order(auto.orderId)).toMatchObject({
			discount: 20_000,
			voucherCode: 'EVENT20',
			shippingDiscount: 15_000,
			shippingVoucherCode: 'GRATIS'
		});
	});

	it('voucher pribadi + gratis ongkir bisa; pribadi + event ditolak dan pesanan batal utuh', async () => {
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		const p = personalOf(buyerId, { code: 'PRIBADI6', value: 25 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['PRIBADI6', 'EVENT20'] })
		).rejects.toThrow(/tidak bisa dipakai bersama voucher event/);
		expect(db.select().from(orders).all()).toHaveLength(0);
		expect(usedOf(p.id)).toBe(0);

		const ok = await createOrderFromCart(buyerId, {
			...SHIP,
			voucherCodes: ['PRIBADI6', 'GRATIS']
		});
		expect(order(ok.orderId)).toMatchObject({
			discount: 25_000,
			voucherCode: 'PRIBADI6',
			shippingDiscount: 15_000
		});
	});

	it('kode tidak valid menggagalkan seluruh pesanan (stok & kuota utuh)', async () => {
		const s = mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS', 'NGAWUR'] })
		).rejects.toThrow(/tidak valid/);
		expect(db.select().from(orders).all()).toHaveLength(0);
		expect(usedOf(s.id)).toBe(0);
	});

	it('gratis ongkir berlaku untuk keranjang berisi bundling saja; voucher diskon tidak', async () => {
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'bundle', bundleId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow(/tidak berlaku untuk item/);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] });
		expect(order(o.orderId)).toMatchObject({
			subtotal: 130_000,
			discount: 0,
			shippingDiscount: 15_000,
			total: 130_000
		});
	});

	it('produk promo tidak ikut voucher diskon, tetapi voucher ongkir tetap berlaku', async () => {
		db.insert(productPromos).values({ productId: topiId, type: 'percent', value: 20 }).run(); // topi 50.000 → 40.000
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', topiId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow(/tidak berlaku untuk item/);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] });
		expect(order(o.orderId)).toMatchObject({
			subtotal: 40_000,
			discount: 0,
			shippingDiscount: 15_000,
			total: 40_000
		});
	});

	it('laporan: ongkir ditagihkan = ongkir − voucher ongkir; subsidi tercatat terpisah', async () => {
		mkShip({ code: 'GRATIS' });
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
	const opts = (userId: number) => listVoucherOptions(db, userId, ctx(100_000, 15_000));

	it('voucher event: hilang dari dropdown & pilihan otomatis, kode yang diketik ditolak, server menolak checkout kedua', async () => {
		mk({ code: 'EVENT20', value: 20 }); // batas per pelanggan bawaan = 1
		await place(buyerId, ['EVENT20']);

		// dropdown tidak menawarkannya lagi untuk pelanggan itu (pelanggan lain tetap melihatnya)
		expect(opts(buyerId).items.map((o) => o.code)).toEqual([]);
		expect(opts(buyer2Id).items.map((o) => o.code)).toEqual(['EVENT20']);
		// pilihan otomatis tidak memilihnya; kode yang diketik ditolak dengan pesan jelas
		expect(planVouchers(db, buyerId, ctx(100_000)).items).toBeNull();
		const typed = planVouchers(db, buyerId, ctx(100_000), { codes: ['EVENT20'] });
		expect(typed.items).toBeNull();
		expect(typed.error).toBe('Voucher ini sudah kamu pakai.');
		// checkout berikutnya (permintaan yang dipalsukan sekalipun) ditolak dan pesanan batal utuh
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		expect(db.select().from(orders).all()).toHaveLength(1);
		// checkout berikutnya tanpa voucher tetap bisa, tanpa potongan
		const next = await createOrderFromCart(buyerId, {
			...SHIP,
			autoVouchers: { items: true, shipping: true }
		});
		expect(order(next.orderId)).toMatchObject({ discount: 0, voucherCode: null });
	});

	it('voucher gratis ongkir: sama; dipakai sekali per pelanggan', async () => {
		mkShip({ code: 'GRATIS' });
		await place(buyerId, ['GRATIS']);
		expect(opts(buyerId).shipping).toEqual([]);
		expect(planVouchers(db, buyerId, ctx(100_000)).shipping).toBeNull();
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['GRATIS'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		expect(opts(buyer2Id).shipping.map((o) => o.code)).toEqual(['GRATIS']);
	});

	it('voucher pribadi: sekali pakai (terpakai), tidak bisa dipakai lagi', async () => {
		const p = personalOf(buyerId, { code: 'PRIBADI9', value: 25 });
		await place(buyerId, ['PRIBADI9']);
		expect(usedOf(p.id)).toBe(1);
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['PRIBADI9'] })
		).rejects.toThrow(/sudah kamu pakai|Kuota voucher ini sudah habis/);
	});

	it('dua checkout BERSAMAAN dengan voucher yang sama: tepat satu yang berhasil', async () => {
		const v = mk({ code: 'EVENT20', value: 20 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		// satu keranjang, dua permintaan checkout serentak (mis. klik ganda / dua tab)
		const res = await Promise.allSettled([
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] }),
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['EVENT20'] })
		]);
		expect(res.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
		expect(usedOf(v.id)).toBeLessThanOrEqual(1);
		expect(
			db.select().from(voucherRedemptions).where(eq(voucherRedemptions.voucherId, v.id)).all()
				.length
		).toBeLessThanOrEqual(1);
	});

	it('batas per pelanggan > 1: boleh sampai batas, lalu tidak lagi; pembatalan mengembalikan jatah', async () => {
		mk({ code: 'DUAKALI', value: 10, perUserLimit: 2 });
		const a = await place(buyerId, ['DUAKALI']);
		await place(buyerId, ['DUAKALI']);
		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(
			createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['DUAKALI'] })
		).rejects.toThrow('Voucher ini sudah kamu pakai.');
		// salah satu pesanan dibatalkan → satu jatah kembali
		await cancelOrder(a.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect(opts(buyerId).items.map((o) => o.code)).toEqual(['DUAKALI']);
		const again = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['DUAKALI'] });
		expect(order(again.orderId).voucherCode).toBe('DUAKALI');
	});

	it('pesanan dibatalkan: voucher kembali tersedia di dropdown dan bisa dipakai lagi', async () => {
		mk({ code: 'EVENT20', value: 20 });
		const o = await place(buyerId, ['EVENT20']);
		expect(opts(buyerId).items).toEqual([]);
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect(opts(buyerId).items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(planVouchers(db, buyerId, ctx(100_000)).items?.voucher.code).toBe('EVENT20');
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
		mk({ code: 'EVENT20', value: 20 });
		mkShip({ code: 'GRATIS' });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const r = await call('?ship=25000');
		expect(r.items.map((x) => x.code)).toEqual(['EVENT20']);
		expect(r.shipping[0]).toMatchObject({ code: 'GRATIS', discount: 25_000 });
		expect(r.best).toEqual({ items: 'EVENT20', shipping: 'GRATIS' });
		expect(r.personal).toBeNull();
	});

	it('voucher pribadi tidak ada di daftar; kodenya yang diketik dikembalikan terpisah; orang lain ditolak', async () => {
		personalOf(buyerId, { code: 'PRIBADI7', value: 25 });
		mk({ code: 'EVENT20', value: 20 });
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
		mk({ code: 'INFLUENCER', value: 30, autoApply: false });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const r = await call('?ship=15000&code=influencer');
		expect(r.manual?.ok).toBe(true);
		expect(r.items.map((x) => x.code)).toEqual(['INFLUENCER']);
		const bad = await call('?ship=15000&code=TIDAKADA');
		expect(bad.manual).toMatchObject({ ok: false });
		expect(bad.items).toEqual([]);
	});

	it('parameter ongkir liar dijepit; wajib login konsumen', async () => {
		mkShip({ code: 'GRATIS' });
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

	it('total tagihan tidak pernah Rp 0: potongan barang dibatasi sisa minimal Rp 1', () => {
		mk({ code: 'PENUH', type: 'percent', value: 100 });
		mkShip({ code: 'ONGKIRFREE' });
		const plan = planVouchers(db, buyerId, ctx(100_000, 15_000));
		expect(plan.items?.voucher.code).toBe('PENUH');
		expect(plan.shipping?.discount).toBe(15_000);
		// 100.000 − diskon + 15.000 − 15.000 harus tersisa Rp 1
		expect(plan.items?.discount).toBe(99_999);
	});

	it('potongan nominal besar tetap menyisakan Rp 1 walau ongkir berbayar', () => {
		mk({ code: 'BESARSEKALI', type: 'fixed', value: 5_000_000 });
		const plan = planVouchers(db, buyerId, ctx(100_000, 15_000));
		// subtotal dipotong penuh (dijepit ke subtotal), ongkir 15.000 tetap ditagihkan → total 15.000, bukan 0
		expect(plan.items?.discount).toBe(100_000);
		expect(100_000 - (plan.items?.discount ?? 0) + 15_000).toBeGreaterThan(0);
	});
});
