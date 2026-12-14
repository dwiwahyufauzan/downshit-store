/**
 * Pembayaran online Midtrans: mulai bayar, notifikasi (webhook), sinkronisasi Status API, pembatalan,
 * kedaluwarsa, dan benturan dengan transfer manual. Midtrans dipalsukan lewat stub `fetch`.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
	MIDTRANS_SERVER_KEY: 'SB-Mid-server-test',
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { orders, payments, vouchers } from '#lib/server/db/schema';
import { setSetting } from '#lib/server/settings';
import { cancelOrder, createOrderFromCart, expireUnpaidOrders } from '#lib/server/orders';
import { confirmPayment, submitPaymentProof } from '#lib/server/order-flow';
import {
	applyGatewayStatus,
	enabledMethods,
	startOnlinePayment,
	syncPendingForOrder
} from '#lib/server/gateway-payments';
import { getSettings } from '#lib/server/settings';
import type { MidtransStatus } from '#lib/server/midtrans';
import { POST as webhook } from '../../../src/routes/api/midtrans/notification/+server';
import {
	PAYMENT_NOTE_GATEWAY_EXPIRED,
	PAYMENT_NOTE_GATEWAY_REPLACED,
	PAYMENT_NOTE_LATE_REFUND,
	PAYMENT_NOTE_PARTIAL_REFUND
} from '#lib/constants';
import {
	adminId,
	buyer2Id,
	buyerId,
	cartAdd,
	catchResult,
	expireNow,
	kaosId,
	logsOf,
	newOrder,
	orderOf,
	paysOf,
	SHIP,
	useOrdersFixture
} from '../../helpers/orders.fixture';

useOrdersFixture();

const KEY = 'SB-Mid-server-test';
const sign = (id: string, code: string, gross: string) =>
	createHash('sha512').update(`${id}${code}${gross}${KEY}`).digest('hex');

/* ---------- Midtrans palsu ---------- */
let calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
let remote = new Map<string, MidtransStatus | 'down'>();
let snapFails: boolean | 'network' = false;

const fakeFetch = async (url: string | URL, init?: RequestInit) => {
	const u = String(url);
	const method = init?.method ?? 'GET';
	const body = init?.body ? JSON.parse(String(init.body)) : undefined;
	calls.push({ method, url: u, body });
	const reply = (status: number, json: unknown) =>
		new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });

	if (u.includes('/snap/v1/transactions')) {
		if (snapFails === 'network') throw new TypeError('fetch failed'); // timeout: hasil di Midtrans tidak pasti
		if (snapFails) return reply(500, { error_messages: ['boom'] });
		const t = `tok-${calls.length}`;
		return reply(201, {
			token: t,
			redirect_url: `https://app.sandbox.midtrans.com/snap/v4/redirection/${t}`
		});
	}
	const m = u.match(/\/v2\/([^/]+)\/(status|cancel)$/);
	if (m) {
		const id = decodeURIComponent(m[1]);
		if (m[2] === 'cancel') return reply(200, { status_code: '200' });
		const r = remote.get(id);
		if (r === 'down') return reply(503, { status_message: 'down' });
		return reply(200, r ?? { status_code: '404', status_message: "Transaction doesn't exist." });
	}
	return reply(404, {});
};

beforeEach(() => {
	calls = [];
	remote = new Map();
	snapFails = false;
	vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterAll(() => vi.unstubAllGlobals());

const enable = async (...keys: string[]) => {
	for (const k of keys) await setSetting(`pay_${k}_enabled`, 'true');
};
const cancelsOf = () => calls.filter((c) => c.url.endsWith('/cancel')).map((c) => c.url);

/** Status transaksi seperti yang dikembalikan Midtrans untuk percobaan bayar `gid` */
const status = async (gid: string, over: Partial<MidtransStatus> = {}): Promise<MidtransStatus> => {
	const p = (await db.select().from(payments).where(eq(payments.gatewayOrderId, gid)))[0]!;
	return {
		order_id: gid,
		status_code: '200',
		gross_amount: `${p.amount}.00`,
		transaction_status: 'settlement',
		payment_type: 'gopay',
		transaction_id: 'trx-1',
		...over
	};
};

/** Kirim notifikasi seperti Midtrans: status resmi di Status API, tanda tangan di body */
async function notify(
	n: MidtransStatus,
	official: MidtransStatus | 'down' = n,
	signature?: string
) {
	remote.set(n.order_id, official);
	try {
		const res = await webhook({
			request: new Request('http://localhost/api/midtrans/notification', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					...n,
					signature_key: signature ?? sign(n.order_id, n.status_code, n.gross_amount)
				})
			})
		} as never);
		return { status: res.status, body: await res.json() };
	} catch (e) {
		return { status: (e as { status: number }).status, body: null };
	}
}

/* ====================================================================== */
describe('metode yang ditawarkan', () => {
	it('bawaan: hanya transfer bank (metode online perlu diaktifkan admin)', async () => {
		expect(enabledMethods(await getSettings())).toEqual(['transfer_bank']);
	});

	it('metode online yang diaktifkan muncul (Midtrans terkonfigurasi)', async () => {
		await enable('ewallet', 'qris', 'va', 'minimarket');
		expect(enabledMethods(await getSettings())).toEqual([
			'transfer_bank',
			'ewallet',
			'qris',
			'va',
			'minimarket'
		]);
	});

	it('semua dimatikan → tetap transfer bank (tidak ada jalan buntu)', async () => {
		await setSetting('pay_transfer_enabled', 'false');
		expect(enabledMethods(await getSettings())).toEqual(['transfer_bank']);
	});

	it('metode online yang belum diaktifkan ditolak', async () => {
		const { code } = await newOrder();
		const r = await catchResult(() => startOnlinePayment(code, buyerId, 'ewallet'));
		expect(r.ok).toBe(false);
		expect(r.ok === false && r.error.message).toMatch(/tidak tersedia/);
		expect(calls).toHaveLength(0);
	});
});

describe('mulai pembayaran online', () => {
	it('membuat satu baris menunggu + transaksi Snap dengan nominal & saluran yang benar', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		const r = await startOnlinePayment(code, buyerId, 'ewallet');

		expect(r.redirectUrl).toMatch(
			/^https:\/\/app\.sandbox\.midtrans\.com\/snap\/v4\/redirection\//
		);
		const pays = await paysOf(orderId);
		expect(pays).toHaveLength(1);
		expect(pays[0]).toMatchObject({
			method: 'ewallet',
			status: 'menunggu',
			amount: 115_000,
			gatewayOrderId: `${code}-1`,
			redirectUrl: r.redirectUrl,
			proofUrl: null
		});
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');

		const snap = calls.find((c) => c.url.includes('/snap/v1/transactions'))!;
		const body = snap.body as {
			transaction_details: { order_id: string; gross_amount: number };
			item_details: { price: number; quantity: number }[];
			enabled_payments: string[];
			expiry: { unit: string; duration: number };
		};
		expect(body.transaction_details).toEqual({ order_id: `${code}-1`, gross_amount: 115_000 });
		// jumlah item_details wajib = gross_amount (kalau tidak, Midtrans menolak)
		expect(body.item_details.reduce((s, i) => s + i.price * i.quantity, 0)).toBe(115_000);
		expect(body.enabled_payments).toEqual(['gopay', 'ovo', 'dana', 'shopeepay']);
		expect(body.expiry.unit).toBe('minutes');
		expect(body.expiry.duration).toBeGreaterThan(24 * 60 - 3);
		expect(body.expiry.duration).toBeLessThanOrEqual(24 * 60);
		expect((await logsOf(orderId)).map((l) => l.action)).toContain('payment.start');
	});

	it('pesanan bervoucher: jumlah item_details (termasuk diskon negatif) = gross_amount', async () => {
		await enable('ewallet');
		await db.insert(vouchers).values({ code: 'HEMAT10', type: 'percent', value: 10 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const { code } = await createOrderFromCart(buyerId, { ...SHIP, voucherCode: 'HEMAT10' });
		await startOnlinePayment(code, buyerId, 'ewallet');

		const snap = calls.find((c) => c.url.includes('/snap/v1/transactions'))!;
		const body = snap.body as {
			transaction_details: { gross_amount: number };
			item_details: { name: string; price: number; quantity: number }[];
		};
		expect(body.transaction_details.gross_amount).toBe(105_000);
		expect(body.item_details.reduce((s, i) => s + i.price * i.quantity, 0)).toBe(105_000);
		expect(body.item_details.some((i) => i.price < 0)).toBe(true);
	});

	it('voucher diskon + gratis ongkir: jumlah item_details (diskon negatif, tanpa baris ongkir) = gross_amount', async () => {
		await enable('ewallet');
		await db.insert(vouchers).values({ code: 'EVENT20', type: 'percent', value: 20 });
		await db
			.insert(vouchers)
			.values({ code: 'GRATIS', kind: 'shipping', type: 'percent', value: 100 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const { code } = await createOrderFromCart(buyerId, {
			...SHIP,
			voucherCodes: ['EVENT20', 'GRATIS']
		});
		await startOnlinePayment(code, buyerId, 'ewallet');

		const snap = calls.find((c) => c.url.includes('/snap/v1/transactions'))!;
		const body = snap.body as {
			transaction_details: { gross_amount: number };
			item_details: { name: string; price: number; quantity: number }[];
		};
		// Rp 100.000 − 20% + ongkir Rp 15.000 − gratis ongkir = Rp 80.000
		expect(body.transaction_details.gross_amount).toBe(80_000);
		expect(body.item_details.reduce((s, i) => s + i.price * i.quantity, 0)).toBe(80_000);
		expect(body.item_details.some((i) => i.name === 'Ongkos kirim')).toBe(false);
		expect(body.item_details.some((i) => i.price < 0)).toBe(true);
	});

	it('voucher ongkir sebagian: baris ongkir memuat ongkir yang masih ditagihkan', async () => {
		await enable('ewallet');
		await db
			.insert(vouchers)
			.values({ code: 'ONGKIR5', kind: 'shipping', type: 'fixed', value: 5_000 });
		await cartAdd(buyerId, 'product', kaosId, 1);
		const { code } = await createOrderFromCart(buyerId, { ...SHIP, voucherCodes: ['ONGKIR5'] });
		await startOnlinePayment(code, buyerId, 'ewallet');
		const body = calls.find((c) => c.url.includes('/snap/v1/transactions'))!.body as {
			transaction_details: { gross_amount: number };
			item_details: { name: string; price: number; quantity: number }[];
		};
		expect(body.transaction_details.gross_amount).toBe(110_000); // 100.000 + (15.000 − 5.000)
		expect(body.item_details.find((i) => i.name === 'Ongkos kirim')?.price).toBe(10_000);
		expect(body.item_details.reduce((s, i) => s + i.price * i.quantity, 0)).toBe(110_000);
	});

	it('memakai ulang halaman bayar untuk metode yang sama (tanpa transaksi baru)', async () => {
		await enable('qris');
		const { orderId, code } = await newOrder();
		const a = await startOnlinePayment(code, buyerId, 'qris');
		const b = await startOnlinePayment(code, buyerId, 'qris');
		expect(b.redirectUrl).toBe(a.redirectUrl);
		expect(await paysOf(orderId)).toHaveLength(1);
		expect(calls.filter((c) => c.url.includes('/snap/')).length).toBe(1);
	});

	it('ganti metode: percobaan lama ditolak & dibatalkan di Midtrans, percobaan baru dibuat', async () => {
		await enable('ewallet', 'va');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await startOnlinePayment(code, buyerId, 'va');

		const pays = await paysOf(orderId);
		expect(pays.map((p) => [p.gatewayOrderId, p.status])).toEqual([
			[`${code}-1`, 'ditolak'],
			[`${code}-2`, 'menunggu']
		]);
		expect(pays[0].note).toBe(PAYMENT_NOTE_GATEWAY_REPLACED);
		expect(cancelsOf().some((u) => u.includes(`${code}-1`))).toBe(true);
	});

	it('Midtrans error → pesanan utuh, tidak ada baris sisa, pelanggan dapat pesan jelas', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		snapFails = true;
		const r = await catchResult(() => startOnlinePayment(code, buyerId, 'ewallet'));
		expect(r.ok).toBe(false);
		expect(r.ok === false && r.error.message).toMatch(/Pembayaran online sedang bermasalah/);
		expect(await paysOf(orderId)).toHaveLength(0);
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('timeout saat membuat transaksi → baris disimpan (ditolak) agar order_id tidak dipakai ulang', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		snapFails = 'network';
		const r1 = await catchResult(() => startOnlinePayment(code, buyerId, 'ewallet'));
		expect(r1.ok).toBe(false);
		expect((await paysOf(orderId)).map((p) => [p.gatewayOrderId, p.status])).toEqual([
			[`${code}-1`, 'ditolak']
		]);
		expect(cancelsOf().some((u) => u.includes(`${code}-1`))).toBe(true);

		snapFails = false;
		await startOnlinePayment(code, buyerId, 'ewallet');
		const ids = (await paysOf(orderId)).map((p) => p.gatewayOrderId);
		expect(ids).toContain(`${code}-2`); // bukan -1 lagi (Midtrans menolak order_id kembar)
	});

	it('klik ganda: percobaan yang baru dibuat & belum punya halaman bayar tidak ditimpa', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await db.insert(payments).values({
			orderId,
			method: 'ewallet',
			amount: 115_000,
			status: 'menunggu',
			gatewayOrderId: `${code}-1`
		});
		const r = await catchResult(() => startOnlinePayment(code, buyerId, 'ewallet'));
		expect(r.ok === false && r.error.message).toMatch(/sedang disiapkan/);
		expect(await paysOf(orderId)).toHaveLength(1);
		expect((await paysOf(orderId))[0].status).toBe('menunggu');
		expect(calls).toHaveLength(0);
	});

	it('pesanan orang lain → tidak ditemukan; status bukan menunggu_pembayaran → ditolak', async () => {
		await enable('ewallet');
		const { code } = await newOrder();
		const other = await catchResult(() => startOnlinePayment(code, buyer2Id, 'ewallet'));
		expect(other.ok === false && other.error.kind).toBe('not_found');

		await cancelOrder(
			(await orderOf((await newOrder()).orderId)).id,
			{ id: adminId, role: 'admin' },
			'tes batal'
		);
		const o = (await db.select().from(orders).where(eq(orders.status, 'dibatalkan')))[0]!;
		const r = await catchResult(() => startOnlinePayment(o.code, o.userId, 'ewallet'));
		expect(r.ok).toBe(false);
	});

	it('batas bayar hampir habis → ditolak (tidak membuat transaksi)', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await db
			.update(orders)
			.set({ expiresAt: new Date(Date.now() + 30_000).toISOString() })
			.where(eq(orders.id, orderId));
		const r = await catchResult(() => startOnlinePayment(code, buyerId, 'ewallet'));
		expect(r.ok === false && r.error.message).toMatch(/batas waktu/i);
		expect(calls).toHaveLength(0);
	});
});

describe('notifikasi Midtrans (webhook)', () => {
	async function started(method: 'ewallet' | 'va' = 'ewallet') {
		await enable('ewallet', 'va', 'qris');
		const o = await newOrder();
		await startOnlinePayment(o.code, buyerId, method);
		return { ...o, gid: `${o.code}-1` };
	}

	it('settlement: pembayaran dikonfirmasi otomatis, pesanan langsung diproses', async () => {
		const { orderId, gid } = await started();
		const r = await notify(await status(gid));
		expect(r.status).toBe(200);

		const [p] = await paysOf(orderId);
		expect(p).toMatchObject({
			status: 'dikonfirmasi',
			gatewayType: 'gopay',
			gatewayTxId: 'trx-1',
			confirmedBy: null
		});
		expect(p.confirmedAt).toBeTruthy();
		expect((await orderOf(orderId)).status).toBe('diproses');
		const log = (await logsOf(orderId)).find((l) => l.action === 'payment.confirm')!;
		expect(log.userId).toBeNull(); // sistem, bukan admin
		expect(log.description).toMatch(/GoPay/);
	});

	it('idempoten: notifikasi yang sama berulang tidak mengubah apa pun', async () => {
		const { orderId, gid } = await started();
		await notify(await status(gid));
		const before = {
			p: await paysOf(orderId),
			o: await orderOf(orderId),
			logs: (await logsOf(orderId)).length
		};
		for (let i = 0; i < 3; i++) expect((await notify(await status(gid))).status).toBe(200);
		expect(await paysOf(orderId)).toEqual(before.p);
		expect(await orderOf(orderId)).toEqual(before.o);
		expect(await logsOf(orderId)).toHaveLength(before.logs);
	});

	it('tanda tangan salah → 403 dan tidak ada perubahan', async () => {
		const { orderId, gid } = await started();
		const r = await notify(await status(gid), await status(gid), 'bukan-signature');
		expect(r.status).toBe(403);
		expect((await paysOf(orderId))[0].status).toBe('menunggu');
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('notifikasi palsu "settlement" tapi Status API bilang pending → tidak dianggap lunas', async () => {
		const { orderId, gid } = await started();
		await notify(await status(gid), await status(gid, { transaction_status: 'pending' }));
		expect((await paysOf(orderId))[0].status).toBe('menunggu');
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('nominal tidak cocok dengan tagihan → diabaikan', async () => {
		const { orderId, gid } = await started();
		await notify(await status(gid, { gross_amount: '1000.00' }));
		expect((await paysOf(orderId))[0].status).toBe('menunggu');
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('Status API tidak bisa dihubungi → 503 agar Midtrans mengirim ulang', async () => {
		const { gid } = await started();
		expect((await notify(await status(gid), 'down')).status).toBe(503);
	});

	it('order_id tak dikenal / transaksi tak ada → 200 (tidak diulang terus), tanpa perubahan', async () => {
		await started();
		const ghost: MidtransStatus = {
			order_id: 'DWN-000000-ZZZZ-1',
			status_code: '200',
			gross_amount: '1.00',
			transaction_status: 'settlement'
		};
		const r = await notify(ghost);
		expect(r.status).toBe(200);
		expect(await applyGatewayStatus(ghost)).toBe('unknown');
	});

	it('pending VA: kode bayar & saluran tersimpan untuk ditampilkan ke pelanggan', async () => {
		const { orderId, gid } = await started('va');
		await notify(
			await status(gid, {
				status_code: '201',
				transaction_status: 'pending',
				payment_type: 'bank_transfer',
				va_numbers: [{ bank: 'bca', va_number: '81234567890' }],
				expiry_time: '2030-01-01 10:00:00'
			})
		);
		expect((await paysOf(orderId))[0]).toMatchObject({
			status: 'menunggu',
			gatewayType: 'bca_va',
			paymentCode: '81234567890',
			expiresAt: '2030-01-01T03:00:00.000Z'
		});
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('expire: baris ditolak, pesanan tetap menunggu_pembayaran dan bisa bayar ulang', async () => {
		const { orderId, code, gid } = await started();
		await notify(await status(gid, { transaction_status: 'expire', status_code: '407' }));
		const [p] = await paysOf(orderId);
		expect(p).toMatchObject({ status: 'ditolak', note: PAYMENT_NOTE_GATEWAY_EXPIRED });
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');

		await startOnlinePayment(code, buyerId, 'qris');
		expect((await paysOf(orderId)).map((x) => x.gatewayOrderId)).toEqual([gid, `${code}-2`]);
	});

	it('lunas setelah pesanan dibatalkan → dana ditandai dikembalikan (refund manual) + log', async () => {
		const { orderId, gid } = await started();
		await cancelOrder(orderId, { id: buyerId, role: 'konsumen' }, 'berubah pikiran');
		expect(cancelsOf().some((u) => u.includes(gid))).toBe(true); // transaksi ikut dibatalkan di Midtrans

		await notify(await status(gid)); // pelanggan sempat membayar sebelum pembatalan berlaku
		const [p] = await paysOf(orderId);
		expect(p).toMatchObject({ status: 'dikembalikan', note: PAYMENT_NOTE_LATE_REFUND });
		expect((await orderOf(orderId)).status).toBe('dibatalkan');
		expect((await logsOf(orderId)).map((l) => l.action)).toContain('payment.refund_needed');
	});

	it('refund lewat dashboard Midtrans → baris menjadi dikembalikan', async () => {
		const { orderId, gid } = await started();
		await notify(await status(gid));
		await notify(await status(gid, { transaction_status: 'refund' }));
		expect((await paysOf(orderId))[0].status).toBe('dikembalikan');
		expect((await logsOf(orderId)).map((l) => l.action)).toContain('payment.refund');
	});
});

describe('benturan dengan transfer manual', () => {
	it('unggah bukti transfer membatalkan pembayaran online yang menunggu', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');

		const pays = await paysOf(orderId);
		expect(pays.map((p) => [p.method, p.status])).toEqual([
			['ewallet', 'ditolak'],
			['transfer_bank', 'menunggu']
		]);
		expect(cancelsOf().some((u) => u.includes(`${code}-1`))).toBe(true);
		expect((await orderOf(orderId)).status).toBe('menunggu_konfirmasi');
	});

	it('refund SEBAGIAN dari Midtrans: pembayaran & pesanan tidak berubah, hanya ditandai + log (sekali)', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await applyGatewayStatus(await status(`${code}-1`));
		const partial = await status(`${code}-1`, { transaction_status: 'partial_refund' });
		expect(await applyGatewayStatus(partial)).toBe('applied');
		expect(await applyGatewayStatus(partial)).toBe('ignored'); // notifikasi berulang tidak menggandakan log
		expect((await paysOf(orderId))[0]).toMatchObject({
			status: 'dikonfirmasi',
			note: PAYMENT_NOTE_PARTIAL_REFUND
		});
		expect((await orderOf(orderId)).status).toBe('diproses');
		expect(
			(await logsOf(orderId)).filter((l) => l.action === 'payment.partial_refund')
		).toHaveLength(1);
	});

	it('percobaan lama yang telat lunas setelah pembayaran utama di-refund: status pesanan TIDAK mundur', async () => {
		await enable('ewallet', 'qris');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet'); // -1
		await startOnlinePayment(code, buyerId, 'qris'); // -2 menggantikan -1
		await applyGatewayStatus(await status(`${code}-2`)); // lunas → diproses
		await applyGatewayStatus(await status(`${code}-2`, { transaction_status: 'refund' })); // refund penuh
		expect((await orderOf(orderId)).status).toBe('diproses');

		await applyGatewayStatus(await status(`${code}-1`)); // -1 ternyata lunas juga, telat
		expect((await orderOf(orderId)).status).toBe('diproses');
		const late = (await paysOf(orderId)).find((p) => p.gatewayOrderId === `${code}-1`)!;
		expect(late.status).toBe('dikembalikan');
		expect((await logsOf(orderId)).some((l) => l.action === 'payment.refund_needed')).toBe(true);
	});

	it('transfer manual dimatikan (ada metode online lain) → unggah bukti ditolak', async () => {
		await enable('ewallet');
		await setSetting('pay_transfer_enabled', 'false');
		const { code } = await newOrder();
		const r = await catchResult(() => submitPaymentProof(code, buyerId, '/uploads/proofs/a.png'));
		expect(r.ok === false && r.error.message).toMatch(/Transfer bank manual/);
	});

	it('tidak ada metode aktif sama sekali → transfer jadi cadangan di checkout DAN di unggah bukti (konsisten)', async () => {
		await setSetting('pay_transfer_enabled', 'false');
		expect(enabledMethods(await getSettings())).toEqual(['transfer_bank']);
		const { code } = await newOrder();
		const r = await catchResult(() => submitPaymentProof(code, buyerId, '/uploads/proofs/a.png'));
		expect(r.ok).toBe(true);
	});

	it('admin tidak bisa "mengonfirmasi" pembayaran online secara manual', async () => {
		await enable('ewallet');
		const { code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		const r = await catchResult(() => confirmPayment(code, adminId));
		expect(r.ok).toBe(false);
	});

	it('online lunas saat bukti transfer sudah diunggah → bukti ditolak otomatis, pesanan diproses', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png'); // gateway ditolak + dibatalkan

		// pelanggan terlanjur membayar di halaman lama
		await notify(await status(`${code}-1`));
		const pays = await paysOf(orderId);
		expect(pays[0].status).toBe('dikonfirmasi');
		expect(pays[1]).toMatchObject({ method: 'transfer_bank', status: 'ditolak' });
		expect((await orderOf(orderId)).status).toBe('diproses');
	});

	it('bayar dua kali (online lalu online lain) → yang kedua ditandai dikembalikan', async () => {
		await enable('ewallet', 'va');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await startOnlinePayment(code, buyerId, 'va');
		await notify(await status(`${code}-2`, { payment_type: 'bank_transfer' }));
		await notify(await status(`${code}-1`)); // halaman lama juga dibayar
		const pays = await paysOf(orderId);
		expect(pays[1].status).toBe('dikonfirmasi');
		expect(pays[0].status).toBe('dikembalikan');
		expect((await orderOf(orderId)).status).toBe('diproses');
	});
});

describe('sinkronisasi tanpa notifikasi', () => {
	it('syncPendingForOrder membaca Status API dan melunasi pesanan', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		remote.set(`${code}-1`, await status(`${code}-1`));
		await syncPendingForOrder(orderId);
		expect((await orderOf(orderId)).status).toBe('diproses');
		expect((await paysOf(orderId))[0].status).toBe('dikonfirmasi');
	});

	it('Status API error → diam-diam dilewati, data tidak berubah', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		remote.set(`${code}-1`, 'down');
		await syncPendingForOrder(orderId);
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
	});

	it('kedaluwarsa otomatis: pembayaran online yang lunas di batas waktu tidak ikut dibatalkan', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await expireNow(orderId);
		remote.set(`${code}-1`, await status(`${code}-1`)); // notifikasi telat, tapi sudah lunas di Midtrans

		expect(await expireUnpaidOrders()).toBe(0);
		expect((await orderOf(orderId)).status).toBe('diproses');
	});

	it('kedaluwarsa otomatis ditunda bila Midtrans gagal dicek (bisa jadi sudah lunas), dibatalkan setelah pulih', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await expireNow(orderId);
		remote.set(`${code}-1`, 'down'); // Status API 503 saat cron berjalan

		expect(await expireUnpaidOrders()).toBe(0);
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');

		remote.set(
			`${code}-1`,
			await status(`${code}-1`, { transaction_status: 'pending', status_code: '201' })
		);
		expect(await expireUnpaidOrders()).toBe(1);
		expect((await orderOf(orderId)).status).toBe('dibatalkan');
	});

	it('webhook: body bukan objek / signature_key bukan string → 4xx, bukan 500', async () => {
		const post = (body: unknown) =>
			catchResult(() =>
				webhook({
					request: new Request('http://localhost/api/midtrans/notification', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body)
					})
				} as never)
			);
		for (const body of [null, 42, 'x', [], { order_id: 123 }]) {
			const r = await post(body);
			expect(!r.ok && r.error.status, JSON.stringify(body)).toBe(400);
		}
		const r = await post({ order_id: 'A-1', signature_key: 12345 });
		expect(!r.ok && r.error.status).toBe(403);
	});

	it('kedaluwarsa otomatis: yang benar-benar belum dibayar dibatalkan + transaksi Midtrans dibatalkan', async () => {
		await enable('ewallet');
		const { orderId, code } = await newOrder();
		await startOnlinePayment(code, buyerId, 'ewallet');
		await expireNow(orderId);
		remote.set(
			`${code}-1`,
			await status(`${code}-1`, { transaction_status: 'pending', status_code: '201' })
		);

		expect(await expireUnpaidOrders()).toBe(1);
		expect((await orderOf(orderId)).status).toBe('dibatalkan');
		expect((await paysOf(orderId))[0].status).toBe('ditolak');
		expect(cancelsOf().some((u) => u.includes(`${code}-1`))).toBe(true);
	});
});
