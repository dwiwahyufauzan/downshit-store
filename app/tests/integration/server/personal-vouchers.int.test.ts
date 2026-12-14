/**
 * Voucher pribadi: klaim voucher selamat datang (pengguna baru), hadiah pencapaian TOTAL BELANJA (sekali & berulang),
 * kepemilikan (hanya pemilik yang bisa memakai), notifikasi, banner beranda (hanya voucher event), dan pengelolaan
 * aturan oleh admin.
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
import { db, transact } from '#lib/server/db';
import { orders, products, voucherRules, vouchers } from '#lib/server/db/schema';
import { cancelOrder, createOrderFromCart } from '#lib/server/orders';
import {
	completeOrder,
	confirmPayment,
	shipOrder,
	submitPaymentProof
} from '#lib/server/order-flow';
import { checkVoucher, listHomeVouchers } from '#lib/server/vouchers';
import * as home from '../../../src/routes/+page.server';
import {
	claimWelcomeVoucher,
	claimableWelcomeRules,
	sumCompletedSpend,
	grantMilestoneVouchers,
	listPersonalVouchers,
	milestoneProgress,
	milestoneTarget,
	milestonesReached
} from '#lib/server/personal-vouchers';
import { setMailTransport } from '#lib/server/mail';
import { DEFAULT_VOUCHER_RULES } from '#lib/server/voucher-rule-defaults';
import * as myVouchers from '../../../src/routes/profil/voucher/+page.server';
import * as adminRules from '../../../src/routes/admin/voucher-pribadi/+page.server';
import * as adminVoucher from '../../../src/routes/admin/voucher/+page.server';
import * as apiVoucher from '../../../src/routes/api/voucher/+server';
import {
	SHIP,
	U,
	adminId,
	buyer2Id,
	buyerId,
	bundleId,
	cartAdd,
	catchResult,
	kaosId,
	newOrder,
	ownerId,
	topiId,
	useOrdersFixture
} from '../../helpers/orders.fixture';

useOrdersFixture();

type NewRule = Partial<typeof voucherRules.$inferInsert>;
const mkRule = async (o: NewRule = {}) => {
	const [{ id }] = await db
		.insert(voucherRules)
		.values({
			name: 'Aturan uji',
			kind: 'milestone',
			thresholdAmount: 300_000,
			type: 'percent',
			value: 10,
			minSubtotal: 0,
			validDays: 30,
			...o
		})
		.$returningId();
	return (await db.select().from(voucherRules).where(eq(voucherRules.id, id)))[0];
};
const mkWelcome = async (o: NewRule = {}) =>
	await mkRule({
		name: 'Selamat datang',
		kind: 'welcome',
		thresholdAmount: null,
		value: 15,
		maxDiscount: 30_000,
		minSubtotal: 100_000,
		...o
	});

/** Pesanan (qty barang) sampai berstatus selesai. */
const finish = async (userId = buyerId, product = kaosId, qty = 1) => {
	const o = await newOrder(userId, product, qty);
	await submitPaymentProof(o.code, userId, '/uploads/proofs/a.png');
	await confirmPayment(o.code, adminId);
	await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'JNE123' });
	await completeOrder(o.code, { id: userId, role: 'konsumen' });
	return o;
};
const owned = async (userId = buyerId) =>
	await db.select().from(vouchers).where(eq(vouchers.ownerUserId, userId));
const claim = (ruleId: number, userId = buyerId) =>
	transact((tx) => claimWelcomeVoucher(tx, userId, ruleId));
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('voucher selamat datang: diklaim pengguna baru', () => {
	it('pengguna baru bisa mengklaim; voucher pribadi berkode unik, sekali pakai, nilai disalin dari aturan', async () => {
		const rule = await mkWelcome({ validDays: 14 });
		expect((await claimableWelcomeRules(db, buyerId)).map((r) => r.id)).toEqual([rule.id]);

		const r = await claim(rule.id);
		expect(r.ok).toBe(true);
		const [v] = await owned();
		expect(v).toMatchObject({
			ownerUserId: buyerId,
			ruleId: rule.id,
			milestone: 0,
			type: 'percent',
			value: 15,
			maxDiscount: 30_000,
			minSubtotal: 100_000,
			usageLimit: 1,
			perUserLimit: 1,
			isActive: true,
			showOnHome: false
		});
		expect(v.code).toMatch(/^WELCOME-[A-Z2-9]{6}$/);
		const days = (Date.parse(v.endsAt!) - Date.now()) / 86_400_000;
		expect(days).toBeGreaterThan(13.9);
		expect(days).toBeLessThanOrEqual(14);
		// sudah diklaim → tidak muncul lagi sebagai "bisa diklaim"
		expect(await claimableWelcomeRules(db, buyerId)).toHaveLength(0);
	});

	it('klaim dua kali tidak menerbitkan voucher kedua (idempoten, juga untuk klaim bersamaan)', async () => {
		const rule = await mkWelcome();
		await claim(rule.id);
		const again = await claim(rule.id);
		expect(again).toEqual({ ok: false, reason: 'sudah_diklaim' });
		expect(await owned()).toHaveLength(1);
		const racing = await Promise.all([claim(rule.id, buyer2Id), claim(rule.id, buyer2Id)]);
		expect(racing.filter((x) => x.ok)).toHaveLength(1);
		expect(await owned(buyer2Id)).toHaveLength(1);
	});

	it('aturan nonaktif / bukan aturan selamat datang / tidak ada → tidak tersedia', async () => {
		const off = await mkWelcome({ isActive: false });
		const miles = await mkRule();
		expect(await claimableWelcomeRules(db, buyerId)).toHaveLength(0);
		for (const id of [off.id, miles.id, 9999]) {
			expect(await claim(id)).toEqual({ ok: false, reason: 'tidak_tersedia' });
		}
		expect(await owned()).toHaveLength(0);
	});

	it('hanya untuk pengguna baru: yang sudah punya pesanan tidak bisa; pesanan dibatalkan tidak dihitung', async () => {
		const rule = await mkWelcome();
		const o = await newOrder(buyerId, kaosId, 1);
		expect(await claimableWelcomeRules(db, buyerId)).toHaveLength(0);
		expect(await claim(rule.id)).toEqual({ ok: false, reason: 'bukan_pengguna_baru' });

		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Salah pilih');
		expect(await claimableWelcomeRules(db, buyerId)).toHaveLength(1); // belum benar-benar berbelanja
		expect((await claim(rule.id)).ok).toBe(true);
	});

	it('halaman Voucher saya: tombol klaim (aksi) memberi pesan; ruleId palsu & staf ditolak', async () => {
		const rule = await mkWelcome();
		const page = (await myVouchers.load({
			locals: U(buyerId),
			url: new URL('http://x/profil/voucher?baru=1')
		} as never)) as {
			claimable: { ruleId: number; name: string }[];
			vouchers: unknown[];
			justRegistered: boolean;
		};
		expect(page.claimable.map((c) => c.ruleId)).toEqual([rule.id]);
		expect(page.justRegistered).toBe(true);

		const post = (id: string, uid = buyerId) => {
			const fd = new FormData();
			fd.set('ruleId', id);
			return myVouchers.actions.klaim({
				locals: U(uid),
				request: new Request('http://x', { method: 'POST', body: fd })
			} as never) as Promise<{ success?: boolean; status?: number; data?: { message: string } }>;
		};
		const bad = await post('abc');
		expect(bad.status).toBe(400);
		const ok = await post(String(rule.id));
		expect(ok.success).toBe(true);
		const dup = await post(String(rule.id));
		expect(dup.status).toBe(400);
		expect(dup.data?.message).toMatch(/sudah pernah kamu klaim/);

		const after = (await myVouchers.load({
			locals: U(buyerId),
			url: new URL('http://x/profil/voucher')
		} as never)) as { claimable: unknown[]; vouchers: { code: string; state: string }[] };
		expect(after.claimable).toHaveLength(0);
		expect(after.vouchers).toHaveLength(1);
		expect(after.vouchers[0].state).toBe('aktif');
		// tidak membocorkan kolom internal
		expect(Object.keys(after.vouchers[0]).sort()).toEqual(
			[
				'code',
				'createdAt',
				'description',
				'endsAt',
				'id',
				'maxDiscount',
				'minSubtotal',
				'state',
				'type',
				'value'
			].sort()
		);

		const staff = await catchResult(() =>
			myVouchers.load({
				locals: U(adminId, 'admin'),
				url: new URL('http://x/profil/voucher')
			} as never)
		);
		expect(!staff.ok && staff.error.status).toBe(403);
	});
});

describe('kepemilikan voucher pribadi', () => {
	const mine = async () => {
		const rule = await mkWelcome({ minSubtotal: 0, maxDiscount: null });
		await claim(rule.id);
		return (await owned())[0];
	};

	it('pemilik memakainya di checkout; orang lain ditolak dengan pesan umum; tak bisa dipakai ulang', async () => {
		const v = await mine();
		await cartAdd(buyer2Id, 'product', kaosId, 1);
		await expect(createOrderFromCart(buyer2Id, { ...SHIP, voucherCode: v.code })).rejects.toThrow(
			/tidak valid atau sudah tidak berlaku/
		);
		expect(await checkVoucher(db, v.code, buyer2Id, 100_000)).toMatchObject({ ok: false });

		await cartAdd(buyerId, 'product', kaosId, 1);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCode: v.code.toLowerCase() });
		const row = (await db.select().from(orders).where(eq(orders.id, o.orderId)))[0]!;
		expect(row).toMatchObject({ discount: 15_000, voucherCode: v.code }); // 15% × 100.000

		await cartAdd(buyerId, 'product', kaosId, 1);
		await expect(createOrderFromCart(buyerId, { ...SHIP, voucherCode: v.code })).rejects.toThrow();
		expect((await listPersonalVouchers(db, buyerId))[0].state).toBe('terpakai');
	});

	it('pesanan dibatalkan → voucher pribadi kembali bisa dipakai pemiliknya', async () => {
		const v = await mine();
		await cartAdd(buyerId, 'product', kaosId, 1);
		const o = await createOrderFromCart(buyerId, { ...SHIP, voucherCode: v.code });
		expect((await listPersonalVouchers(db, buyerId))[0].state).toBe('terpakai');
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		expect((await listPersonalVouchers(db, buyerId))[0].state).toBe('aktif');
	});

	it('/api/voucher: pemilik melihat potongan, orang lain mendapat pesan umum', async () => {
		const v = await mine();
		await cartAdd(buyerId, 'product', kaosId, 1);
		await cartAdd(buyer2Id, 'product', kaosId, 1);
		const call = async (uid: number) =>
			(
				(await apiVoucher.GET({
					locals: U(uid),
					url: new URL(`http://x/api/voucher?code=${v.code}`)
				} as never)) as Response
			).json();
		expect(await call(buyerId)).toMatchObject({ ok: true, discount: 15_000 });
		expect(await call(buyer2Id)).toMatchObject({
			ok: false,
			message: expect.stringMatching(/tidak valid/)
		});
	});

	it('tetap tunduk aturan voucher: tidak memotong bundling', async () => {
		const v = await mine();
		await cartAdd(buyerId, 'bundle', bundleId, 1);
		await expect(createOrderFromCart(buyerId, { ...SHIP, voucherCode: v.code })).rejects.toThrow(
			/tidak berlaku untuk item/
		);
	});

	it('daftar voucher umum admin tidak memuat voucher pribadi', async () => {
		await mine();
		await db.insert(vouchers).values({ code: 'UMUM10', type: 'percent', value: 10 });
		const r = (await adminVoucher.load({
			locals: U(adminId, 'admin'),
			url: new URL('http://x/admin/voucher')
		} as never)) as { vouchers: { code: string }[]; stats: { total: number } };
		expect(r.vouchers.map((x) => x.code)).toEqual(['UMUM10']);
		expect(r.stats.total).toBe(1);
	});
});

describe('hadiah pencapaian belanja (milestone: total uang yang dibelanjakan)', () => {
	// harga fixture: kaos Rp 100.000, topi Rp 50.000, paket Rp 130.000; ongkir flat Rp 15.000 TIDAK dihitung
	it('sekali: terbit saat total belanja pesanan SELESAI melewati target; pesanan belum selesai tidak dihitung', async () => {
		const rule = await mkRule({ thresholdAmount: 300_000 });
		await finish(buyerId, kaosId, 2); // Rp 200.000
		expect(await owned()).toHaveLength(0); // 200.000 < 300.000
		// pesanan lain baru diproses (belum selesai) → belum dihitung
		const o = await newOrder(buyerId, topiId, 2); // Rp 100.000
		await submitPaymentProof(o.code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(o.code, adminId);
		expect(await sumCompletedSpend(db, buyerId)).toBe(200_000);
		expect(await owned()).toHaveLength(0);

		await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'X1' });
		await completeOrder(o.code, { id: buyerId, role: 'konsumen' }); // total 300.000 → mencapai target
		const [v] = await owned();
		expect(v).toMatchObject({ ruleId: rule.id, milestone: 1, ownerUserId: buyerId, usageLimit: 1 });
		expect(v.code).toMatch(/^LOYAL-[A-Z2-9]{6}$/);
		expect(v.description).toMatch(/^Hadiah belanja Rp\s?300\.000$/);

		await finish(buyerId, kaosId, 1); // total 400.000: tidak terbit lagi
		expect(await owned()).toHaveLength(1);
	});

	it('ongkos kirim tidak dihitung; diskon voucher mengurangi nilai belanja', async () => {
		// satu kaos = Rp 100.000 produk + Rp 15.000 ongkir → hanya 100.000 yang dihitung
		await mkRule({ thresholdAmount: 110_000 });
		await finish(buyerId, kaosId, 1);
		expect(await sumCompletedSpend(db, buyerId)).toBe(100_000);
		expect(await owned()).toHaveLength(0);

		// voucher 10% (Rp 10.000) → nilai belanja pesanan itu 90.000
		await db.insert(vouchers).values({ code: 'HEMAT10', type: 'percent', value: 10 });
		await cartAdd(buyer2Id, 'product', kaosId, 1);
		const o = await createOrderFromCart(buyer2Id, { ...SHIP, voucherCode: 'HEMAT10' });
		await submitPaymentProof(o.code, buyer2Id, '/uploads/proofs/a.png');
		await confirmPayment(o.code, adminId);
		await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'D1' });
		await completeOrder(o.code, { id: buyer2Id, role: 'konsumen' });
		expect(await sumCompletedSpend(db, buyer2Id)).toBe(90_000);
		expect(await owned(buyer2Id)).toHaveLength(0);
	});

	it('pesanan dibatalkan tidak menambah total belanja', async () => {
		await mkRule({ thresholdAmount: 200_000 });
		const o = await newOrder(buyerId, kaosId, 3);
		await cancelOrder(o.orderId, { id: buyerId, role: 'konsumen' }, 'Batal');
		await finish(buyerId, kaosId, 1);
		expect(await sumCompletedSpend(db, buyerId)).toBe(100_000);
		expect(await owned()).toHaveLength(0);
	});

	it('berulang: target naik tiap hadiah (200rb → 600rb → 1,2jt → 2jt) dan satu pesanan bisa melewati beberapa target', async () => {
		const rule = await mkRule({ thresholdAmount: 200_000, repeat: true, name: 'Naik 200rb' });
		await db.update(products).set({ stock: 100 }).where(eq(products.id, kaosId));
		const tahap = async () => (await owned()).map((v) => v.milestone).sort();
		await finish(buyerId, kaosId, 6); // 600.000 → target 1 (200rb) dan 2 (600rb)
		expect(await tahap()).toEqual([1, 2]);
		await finish(buyerId, kaosId, 1); // 700.000 → target 3 baru di 1,2jt
		expect(await tahap()).toEqual([1, 2]);
		await finish(buyerId, kaosId, 5); // 1.200.000 tepat di target 3
		expect(await tahap()).toEqual([1, 2, 3]);
		await finish(buyerId, kaosId, 8); // 2.000.000 tepat di target 4
		expect(await tahap()).toEqual([1, 2, 3, 4]);
		expect(new Set((await owned()).map((v) => v.code)).size).toBe(4);
		expect((await owned()).every((v) => v.ruleId === rule.id)).toBe(true);
	});

	it('target aturan berulang: makin tinggi tiap tahap, dan jumlah tahap tercapai konsisten dengan targetnya', () => {
		expect([1, 2, 3, 4].map((k) => milestoneTarget(500_000, k))).toEqual([
			500_000, 1_500_000, 3_000_000, 5_000_000
		]);
		for (const t of [1, 7, 200_000, 500_000]) {
			for (let k = 0; k <= 60; k++) {
				const at = milestoneTarget(t, k);
				expect(milestonesReached(t, at)).toBe(k); // tepat di target = sudah tercapai
				if (at > 0) expect(milestonesReached(t, at - 1)).toBe(k - 1);
			}
		}
		expect(milestonesReached(500_000, 0)).toBe(0);
	});

	it('idempoten: memicu ulang untuk pesanan yang sama tidak menggandakan voucher', async () => {
		await mkRule({ thresholdAmount: 100_000 });
		await finish(buyerId, kaosId, 1);
		expect(await owned()).toHaveLength(1);
		const again = await transact((tx) => grantMilestoneVouchers(tx, buyerId, 100_000));
		expect(again).toHaveLength(0);
		expect(await owned()).toHaveLength(1);
	});

	it('tidak berlaku surut: pelanggan lama yang sudah melewati target sebelum aturan dibuat tidak dibanjiri', async () => {
		await finish(buyerId, kaosId, 4); // Rp 400.000, belum ada aturan
		await mkRule({ thresholdAmount: 200_000, repeat: true });
		await mkRule({ thresholdAmount: 300_000, name: 'Tiga ratus ribu' });
		await finish(buyerId, kaosId, 1); // 500.000; sebelumnya 400.000 → target 1 (200rb) sudah terlewati, target 2 (600rb) belum
		expect(await owned()).toHaveLength(0);
		await finish(buyerId, kaosId, 1); // 600.000 → target 2 untuk aturan berulang
		expect((await owned()).map((v) => v.milestone)).toEqual([2]);
	});

	it('aturan nonaktif dan aturan tanpa target tidak menerbitkan; nilai paket bundling ikut dihitung', async () => {
		await mkRule({ thresholdAmount: 10_000, isActive: false });
		await mkRule({ thresholdAmount: null });
		await finish(buyerId, kaosId, 1);
		expect(await owned()).toHaveLength(0);

		const rule = await mkRule({ thresholdAmount: 250_000, name: 'Dua ratus lima puluh' });
		await cartAdd(buyerId, 'bundle', bundleId, 1);
		const o = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(o.code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(o.code, adminId);
		await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'B1' });
		await completeOrder(o.code, { id: buyerId, role: 'konsumen' });
		expect(await sumCompletedSpend(db, buyerId)).toBe(230_000); // 100.000 kaos + 130.000 paket
		expect((await owned()).filter((v) => v.ruleId === rule.id)).toHaveLength(0); // 230.000 < 250.000
	});

	it('penyelesaian otomatis oleh sistem juga memicu hadiah', async () => {
		await mkRule({ thresholdAmount: 100_000 });
		const o = await newOrder(buyerId, kaosId, 1);
		await submitPaymentProof(o.code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(o.code, adminId);
		await shipOrder(o.code, adminId, { courier: 'JNE', trackingNumber: 'S1' });
		await completeOrder(o.code, { id: null, role: 'system' });
		expect(await owned()).toHaveLength(1);
	});

	it('kemajuan: sisa belanja, aturan berulang per putaran, hadiah diterima, dan aturan yang sudah terlewat disembunyikan', async () => {
		const once = await mkRule({ thresholdAmount: 500_000, name: 'Lima ratus ribu' });
		const rep = await mkRule({ thresholdAmount: 400_000, repeat: true, name: 'Tiap 400rb' });
		await finish(buyerId, kaosId, 2); // 200.000
		let p = await milestoneProgress(db, buyerId);
		expect(p.totalSpend).toBe(200_000);
		expect(p.rules.find((r) => r.ruleId === once.id)).toMatchObject({
			remaining: 300_000,
			received: false
		});
		expect(p.rules.find((r) => r.ruleId === rep.id)).toMatchObject({
			nextAt: 400_000,
			remaining: 200_000
		});

		await finish(buyerId, kaosId, 3); // +300.000 → 500.000: hadiah sekali diterima
		p = await milestoneProgress(db, buyerId);
		expect(p.rules.find((r) => r.ruleId === once.id)).toMatchObject({
			received: true,
			remaining: 0
		});
		expect(p.rules.find((r) => r.ruleId === rep.id)).toMatchObject({
			nextAt: 1_200_000, // target 400rb sudah terlewati → target berikutnya naik jadi 1,2jt
			prevAt: 400_000,
			remaining: 700_000
		});

		// aturan sekali-pakai yang ambangnya sudah lewat sebelum aturan itu ada: tidak dijanjikan
		const late = await mkRule({ thresholdAmount: 100_000, name: 'Terlambat' });
		p = await milestoneProgress(db, buyerId);
		expect(p.rules.some((r) => r.ruleId === late.id)).toBe(false);
	});

	it('email pemberitahuan memuat kode, syarat, dan tautan Voucher saya', async () => {
		const sent: { to: string; subject: string; text: string }[] = [];
		setMailTransport(async (m) => void sent.push(m));
		try {
			await mkRule({ thresholdAmount: 100_000, name: 'Seratus ribu' });
			await finish(buyerId, kaosId, 1);
			await settle();
			const [v] = await owned();
			const mail = sent.find((m) => m.subject.includes('mendapat voucher'));
			expect(mail).toBeTruthy();
			expect(mail!.to).toBe('b@x.id');
			expect(mail!.text).toContain(v.code);
			expect(mail!.text).toContain('Diskon 10%');
			expect(mail!.text).toContain('http://localhost:5173/profil/voucher');
		} finally {
			setMailTransport(null);
		}
	});
});

describe('banner beranda: hanya voucher event, tidak pernah voucher pribadi', () => {
	it('voucher yang diklaim / hadiah pencapaian tidak tampil di banner siapa pun, termasuk pemiliknya', async () => {
		const welcome = await mkWelcome({ minSubtotal: 0 });
		await claim(welcome.id);
		await mkRule({ thresholdAmount: 100_000 });
		await finish(buyerId, kaosId, 1); // hadiah pencapaian diterbitkan
		expect(await owned()).toHaveLength(2);

		await db
			.insert(vouchers)
			.values({ code: 'EVENT', type: 'fixed', value: 5000, showOnHome: true });
		// pribadi milik orang lain yang (keliru) ditandai tampil di banner pun tidak muncul
		await db.insert(vouchers).values({
			code: 'RAHASIA',
			type: 'fixed',
			value: 9000,
			showOnHome: true,
			ownerUserId: buyer2Id
		});
		// voucher pribadi milik sendiri yang ditandai tampil di banner pun tidak muncul
		await db.update(vouchers).set({ showOnHome: true }).where(eq(vouchers.ownerUserId, buyerId));

		const codes = async (u: number | null) =>
			(await listHomeVouchers(db, u, new Date())).map((p) => p.code);
		expect(await codes(buyerId)).toEqual(['EVENT']); // pemilik: hanya event
		expect(await codes(buyer2Id)).toEqual(['EVENT']);
		expect(await codes(null)).toEqual(['EVENT']);
		expect(await codes(ownerId)).toEqual(['EVENT']);
		for (const p of await listHomeVouchers(db, buyerId, new Date())) {
			expect(p).not.toHaveProperty('personal');
		}
	});

	it('beranda (load) tidak membawa voucher pribadi walau pengguna punya banyak', async () => {
		const welcome = await mkWelcome({ minSubtotal: 0 });
		await claim(welcome.id);
		const buyerUser = {
			id: buyerId,
			role: 'konsumen',
			name: 'x',
			email: 'x@x.id',
			mustChangePassword: false
		};
		const run = (user: unknown) =>
			(home.load as never as (e: unknown) => Promise<{ promos: { code: string }[] }>)({
				locals: { user }
			});
		expect((await run(buyerUser)).promos).toEqual([]);
		await db
			.insert(vouchers)
			.values({ code: 'EVENT', type: 'fixed', value: 5000, showOnHome: true });
		expect((await run(buyerUser)).promos.map((p) => p.code)).toEqual(['EVENT']);
	});

	it('voucher pribadi yang sudah kedaluwarsa berstatus kedaluwarsa di Voucher saya', async () => {
		const rule = await mkWelcome({ minSubtotal: 0 });
		await claim(rule.id);
		await db
			.update(vouchers)
			.set({ endsAt: '2020-01-01T00:00:00.000Z' })
			.where(eq(vouchers.ownerUserId, buyerId));
		expect((await listPersonalVouchers(db, buyerId))[0].state).toBe('kedaluwarsa');
	});
});

describe('admin: aturan voucher pribadi', () => {
	const post = (
		action: keyof typeof adminRules.actions,
		fields: Record<string, string>,
		uid = adminId,
		role: 'admin' | 'konsumen' = 'admin'
	) => {
		const fd = new FormData();
		for (const [k, v] of Object.entries(fields)) fd.set(k, v);
		return (adminRules.actions[action] as (e: never) => Promise<unknown>)({
			locals: U(uid, role),
			request: new Request('http://x', { method: 'POST', body: fd })
		} as never) as Promise<{
			success?: boolean;
			status?: number;
			data?: { errors?: Record<string, string[]>; message?: string };
		}>;
	};
	const base = {
		name: 'Selamat datang',
		kind: 'welcome',
		type: 'percent',
		value: '15',
		minSubtotal: '100000',
		maxDiscount: '30000',
		validDays: '30',
		isActive: 'on'
	};
	const rules = async () => await db.select().from(voucherRules);

	it('membuat aturan, hanya satu aturan selamat datang, validasi nilai', async () => {
		expect((await post('simpan', base)).success).toBe(true);
		expect((await rules())[0]).toMatchObject({
			kind: 'welcome',
			thresholdAmount: null,
			repeat: false,
			value: 15
		});

		const dup = await post('simpan', { ...base, name: 'Kedua' });
		expect(dup.status).toBe(400);
		expect(dup.data?.errors?.kind?.[0]).toMatch(/sudah ada/);

		const noTarget = await post('simpan', { ...base, name: 'Misi', kind: 'milestone' });
		expect(noTarget.data?.errors?.thresholdAmount?.length).toBeGreaterThan(0);
		const ok = await post('simpan', {
			...base,
			name: 'Misi',
			kind: 'milestone',
			thresholdAmount: '500000',
			repeat: 'on'
		});
		expect(ok.success).toBe(true);
		expect(await rules()).toHaveLength(2);
		expect((await rules()).find((r) => r.name === 'Misi')).toMatchObject({
			thresholdAmount: 500_000,
			repeat: true
		});

		expect(
			(
				await post('simpan', {
					...base,
					name: 'X1',
					kind: 'milestone',
					thresholdAmount: '200000',
					value: '150'
				})
			).status
		).toBe(400);
	});

	it('ubah aturan tidak mengubah voucher yang sudah diterbitkan; jenis tidak bisa diubah setelah menerbitkan', async () => {
		const rule = await mkRule({ thresholdAmount: 100_000, name: 'Seratus ribu' });
		await finish(buyerId, kaosId, 1);
		const before = (await owned())[0];
		const edit = await post('simpan', {
			id: String(rule.id),
			name: 'Satu (baru)',
			kind: 'milestone',
			thresholdAmount: '100000',
			type: 'fixed',
			value: '99000',
			minSubtotal: '0',
			maxDiscount: '',
			validDays: '10',
			isActive: 'on'
		});
		expect(edit.success).toBe(true);
		expect((await db.select().from(vouchers).where(eq(vouchers.id, before.id)))[0]).toMatchObject({
			type: 'percent',
			value: 10
		});

		const kind = await post('simpan', {
			id: String(rule.id),
			name: 'Satu',
			kind: 'welcome',
			type: 'percent',
			value: '10',
			minSubtotal: '0',
			validDays: '30'
		});
		expect(kind.status).toBe(400);
		expect(kind.data?.errors?.kind?.[0]).toMatch(/tidak bisa diubah/);
	});

	it('nonaktifkan menghentikan penerbitan; hapus hanya bila belum pernah menerbitkan', async () => {
		const rule = await mkRule({ thresholdAmount: 100_000 });
		await post('toggle', { id: String(rule.id), active: '0' });
		await finish(buyerId, kaosId, 1);
		expect(await owned()).toHaveLength(0);
		await post('toggle', { id: String(rule.id), active: '1' });
		await finish(buyer2Id, kaosId, 1);
		expect(await owned(buyer2Id)).toHaveLength(1);

		const refused = await post('hapus', { id: String(rule.id) });
		expect(refused.status).toBe(400);
		expect(refused.data?.message).toMatch(/Nonaktifkan saja/);
		const fresh = await mkRule({ name: 'Belum dipakai', thresholdAmount: 50_000_000 });
		expect((await post('hapus', { id: String(fresh.id) })).success).toBe(true);
		expect((await rules()).some((r) => r.id === fresh.id)).toBe(false);
	});

	it('"Pasang aturan bawaan" hanya saat belum ada aturan; aturan bawaan valid & memakai data yang sama dengan seed', async () => {
		const ok = await post('pasangBawaan', {});
		expect(ok.success).toBe(true);
		expect(await rules()).toHaveLength(DEFAULT_VOUCHER_RULES.length);
		expect((await rules()).filter((r) => r.kind === 'welcome')).toHaveLength(1);
		const again = await post('pasangBawaan', {});
		expect(again.status).toBe(400);
		expect(await rules()).toHaveLength(DEFAULT_VOUCHER_RULES.length);
	});

	it('halaman memuat statistik per aturan; hanya admin', async () => {
		const rule = await mkRule({ thresholdAmount: 100_000 });
		await finish(buyerId, kaosId, 1);
		const v = (await owned())[0];
		await cartAdd(buyerId, 'product', topiId, 1);
		await createOrderFromCart(buyerId, { ...SHIP, voucherCode: v.code });
		const page = (await adminRules.load({
			locals: U(adminId, 'admin'),
			url: new URL('http://x/admin/voucher-pribadi')
		} as never)) as {
			rules: { id: number; granted: number; used: number }[];
			canInstallDefaults: boolean;
		};
		expect(page.rules.find((r) => r.id === rule.id)).toMatchObject({ granted: 1, used: 1 });
		expect(page.canInstallDefaults).toBe(false);

		const denied = await catchResult(() =>
			adminRules.load({
				locals: U(buyerId),
				url: new URL('http://x/admin/voucher-pribadi')
			} as never)
		);
		expect(!denied.ok && denied.error.status).toBe(403);
		const denied2 = await catchResult(() => post('simpan', base, buyerId, 'konsumen'));
		expect(!denied2.ok && denied2.error.status).toBe(403);
	});
});
