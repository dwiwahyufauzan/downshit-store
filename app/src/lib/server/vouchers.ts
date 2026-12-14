import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { voucherRedemptions, vouchers } from './db/schema';
import type { PromoVoucher } from '#lib/utils/promo';
import type { VoucherOption } from '#lib/utils/voucher-options';

type Exec = typeof db | Tx;
export type Voucher = typeof vouchers.$inferSelect;

/** Kode voucher dinormalkan: huruf besar, tanpa spasi di tepi. */
export const normalizeVoucherCode = (raw: string) => raw.trim().toUpperCase();

export type VoucherCheck =
	{ ok: true; voucher: Voucher; discount: number } | { ok: false; message: string };

/** Potongan (Rp) untuk subtotal tertentu; tidak pernah melebihi subtotal. */
export function computeDiscount(
	v: Pick<Voucher, 'type' | 'value' | 'maxDiscount'>,
	subtotal: number
) {
	const raw = v.type === 'percent' ? Math.floor((subtotal * v.value) / 100) : v.value;
	const capped = v.type === 'percent' && v.maxDiscount ? Math.min(raw, v.maxDiscount) : raw;
	return Math.max(0, Math.min(capped, subtotal));
}

/** Satu pesan untuk semua penyebab "tidak bisa dipakai" agar tidak membocorkan detail voucher. */
const INVALID = 'Kode voucher tidak valid atau sudah tidak berlaku.';
const NOT_ELIGIBLE =
	'Voucher tidak berlaku untuk item yang kamu pilih (paket bundling, produk eksklusif, dan produk promo tidak ikut voucher diskon).';
export const PERSONAL_VS_EVENT =
	'Voucher pribadi tidak bisa dipakai bersama voucher event. Pilih salah satu (voucher ongkir tetap bisa digabung).';
const NO_SHIPPING =
	'Voucher ongkir baru bisa dipakai setelah ongkos kirim diketahui (pilih alamat & kurir).';

/** Data keranjang yang dipakai menilai voucher. */
export type VoucherContext = {
	/** subtotal produk yang berhak voucher DISKON (tanpa bundling, eksklusif, dan produk promo) */
	eligibleSubtotal: number;
	/** subtotal seluruh item (dasar minimal belanja voucher gratis ongkir) */
	cartSubtotal: number;
	/** ongkos kirim pesanan (0 bila belum diketahui) */
	shippingCost: number;
};

/** Alasan voucher tidak bisa dipakai: `min`/`not_eligible`/`no_shipping` bersifat sementara (bisa terpenuhi). */
export type VoucherFailure =
	'invalid' | 'quota' | 'user_limit' | 'min' | 'not_eligible' | 'no_shipping';
export type VoucherEval =
	{ ok: true; discount: number } | { ok: false; message: string; code: VoucherFailure };

/**
 * Nilai satu voucher untuk pengguna & keranjang: pemilik (voucher pribadi), aktif, periode, kuota total &
 * per pengguna, minimal belanja, dan besar potongan. Murni baca; pemakaian dicatat `redeemVoucher` di transaksi pesanan.
 *  - kind `discount`: potongan dari `eligibleSubtotal`; minimal belanja juga dari angka itu.
 *  - kind `shipping`: potongan dari `shippingCost`; minimal belanja dari `cartSubtotal` (seluruh item).
 */
export async function evaluateVoucher(
	ex: Exec,
	v: Voucher,
	userId: number,
	ctx: VoucherContext,
	now = new Date()
): Promise<VoucherEval> {
	const bad = (message: string, code: VoucherFailure): VoucherEval => ({
		ok: false,
		message,
		code
	});
	if (!v.isActive) return bad(INVALID, 'invalid');
	// Voucher pribadi hanya untuk pemiliknya; pesan sama dengan "tidak ada" agar kode orang lain tak bisa dikenali
	if (v.ownerUserId !== null && v.ownerUserId !== userId) return bad(INVALID, 'invalid');
	const t = now.toISOString();
	if ((v.startsAt && t < v.startsAt) || (v.endsAt && t > v.endsAt)) return bad(INVALID, 'invalid');

	const shipping = v.kind === 'shipping';
	if (shipping) {
		if (ctx.shippingCost <= 0) return bad(NO_SHIPPING, 'no_shipping');
	} else if (ctx.eligibleSubtotal <= 0 && ctx.cartSubtotal > 0) {
		return bad(NOT_ELIGIBLE, 'not_eligible');
	}
	if (v.usageLimit !== null && v.usedCount >= v.usageLimit) {
		return bad('Kuota voucher ini sudah habis.', 'quota');
	}
	const [mine] = await ex
		.select({ n: count() })
		.from(voucherRedemptions)
		.where(and(eq(voucherRedemptions.voucherId, v.id), eq(voucherRedemptions.userId, userId)));
	if ((mine?.n ?? 0) >= v.perUserLimit) return bad('Voucher ini sudah kamu pakai.', 'user_limit');

	const minBase = shipping ? ctx.cartSubtotal : ctx.eligibleSubtotal;
	if (minBase < v.minSubtotal) {
		const rp = v.minSubtotal.toLocaleString('id-ID');
		return bad(
			!shipping && ctx.cartSubtotal > ctx.eligibleSubtotal
				? `Minimal belanja Rp ${rp} untuk produk yang berhak voucher diskon (bundling, eksklusif, dan produk promo tidak dihitung).`
				: `Minimal belanja Rp ${rp} untuk voucher ini.`,
			'min'
		);
	}
	const discount = computeDiscount(v, shipping ? ctx.shippingCost : ctx.eligibleSubtotal);
	if (discount <= 0) return bad(INVALID, 'invalid');
	return { ok: true, discount };
}

/**
 * Periksa voucher berdasarkan KODE. `subtotal` = subtotal yang BERHAK voucher diskon (lihat `VoucherContext`);
 * `cartSubtotal` = seluruh item; `shippingCost` hanya perlu untuk voucher ongkir.
 */
export async function checkVoucher(
	ex: Exec,
	rawCode: string,
	userId: number,
	subtotal: number,
	now = new Date(),
	cartSubtotal = subtotal,
	shippingCost = 0
): Promise<VoucherCheck> {
	const code = normalizeVoucherCode(rawCode);
	if (!code) return { ok: false, message: 'Masukkan kode voucher.' };
	const [v] = await ex.select().from(vouchers).where(eq(vouchers.code, code)).limit(1);
	if (!v) return { ok: false, message: INVALID };
	const r = await evaluateVoucher(
		ex,
		v,
		userId,
		{ eligibleSubtotal: subtotal, cartSubtotal, shippingCost },
		now
	);
	return r.ok ? { ok: true, voucher: v, discount: r.discount } : { ok: false, message: r.message };
}

/* ---------------------------------------------------------------- pemilihan voucher (otomatis & manual) */

export type Applied = { voucher: Voucher; discount: number; source: 'otomatis' | 'dipilih' };
export type VoucherPlan = {
	/** voucher diskon barang (maks. satu) */
	items: Applied | null;
	/** voucher gratis/potongan ongkir (maks. satu) */
	shipping: Applied | null;
	/** pesan galat kode yang dipilih/diketik pelanggan (bila ada yang tidak valid) */
	error?: string;
};

/** Urutan terbaik: potongan terbesar; seri → voucher pribadi dulu, lalu yang paling cepat berakhir. */
const better = (a: Applied, b: Applied) =>
	b.discount - a.discount ||
	Number(b.voucher.ownerUserId !== null) - Number(a.voucher.ownerUserId !== null) ||
	(a.voucher.endsAt ?? '9999').localeCompare(b.voucher.endsAt ?? '9999') ||
	a.voucher.id - b.voucher.id;

/**
 * Voucher yang ditawarkan di dropdown & boleh dipilihkan OTOMATIS: hanya voucher EVENT (umum) yang aktif dan bertanda
 * "pasang otomatis". Voucher pribadi (klaim / hadiah) TIDAK pernah masuk daftar ini: harus diketik lewat kodenya.
 */
async function candidatePool(ex: Exec): Promise<Voucher[]> {
	return (await ex.select().from(vouchers).where(eq(vouchers.isActive, true))).filter(
		(v) => v.ownerUserId === null && v.autoApply
	);
}

/**
 * Rencana voucher sebuah pesanan: maksimal SATU voucher diskon barang (event ATAU pribadi, tidak keduanya) + SATU
 * voucher ongkir (boleh digabung dengan yang mana pun).
 *  - `codes`: kode yang dipilih/diketik pelanggan (menggantikan pilihan otomatis di kelompoknya).
 *  - `auto`: kelompok yang boleh dipilihkan otomatis (bawaan: keduanya) bila pelanggan tidak memilih.
 * Dipakai SAMA oleh pratinjau checkout dan pembuatan pesanan, jadi angka yang dilihat pelanggan = angka yang ditagih.
 */
export async function planVouchers(
	ex: Exec,
	userId: number,
	ctx: VoucherContext,
	o: { codes?: string[]; auto?: { items?: boolean; shipping?: boolean }; now?: Date } = {}
): Promise<VoucherPlan> {
	const now = o.now ?? new Date();
	const plan: VoucherPlan = { items: null, shipping: null };

	for (const raw of [...new Set((o.codes ?? []).map(normalizeVoucherCode).filter(Boolean))]) {
		const [v] = await ex.select().from(vouchers).where(eq(vouchers.code, raw)).limit(1);
		const r = v ? await evaluateVoucher(ex, v, userId, ctx, now) : null;
		if (!v || !r) {
			plan.error ??= INVALID;
			continue;
		}
		if (!r.ok) {
			plan.error ??= r.message;
			continue;
		}
		const bucket = v.kind === 'shipping' ? 'shipping' : 'items';
		if (plan[bucket]) {
			// voucher pribadi dan voucher event berbagi satu jatah "diskon": tidak bisa dipakai bersamaan
			const mixed =
				bucket === 'items' &&
				(v.ownerUserId !== null) !== (plan.items!.voucher.ownerUserId !== null);
			plan.error ??= mixed
				? PERSONAL_VS_EVENT
				: bucket === 'items'
					? 'Hanya satu voucher diskon per pesanan.'
					: 'Hanya satu voucher ongkir per pesanan.';
			continue;
		}
		plan[bucket] = { voucher: v, discount: r.discount, source: 'dipilih' };
	}

	const auto = { items: o.auto?.items ?? true, shipping: o.auto?.shipping ?? true };
	for (const bucket of ['items', 'shipping'] as const) {
		if (plan[bucket] || !auto[bucket]) continue;
		const kind = bucket === 'shipping' ? 'shipping' : 'discount';
		const found: Applied[] = [];
		for (const v of await candidatePool(ex)) {
			if (v.kind !== kind) continue;
			const r = await evaluateVoucher(ex, v, userId, ctx, now);
			if (r.ok) found.push({ voucher: v, discount: r.discount, source: 'otomatis' });
		}
		plan[bucket] = found.sort(better)[0] ?? null;
	}
	// Total tagihan tidak boleh Rp 0 (gateway menolak gross_amount 0 dan alur bayar butuh nominal): potongan barang
	// dibatasi supaya tersisa minimal Rp 1 setelah ongkir yang ditagihkan.
	if (plan.items) {
		const payableCap = ctx.cartSubtotal + ctx.shippingCost - (plan.shipping?.discount ?? 0) - 1;
		if (plan.items.discount > payableCap) plan.items.discount = Math.max(0, payableCap);
	}
	return plan;
}

export type { VoucherOption };

/** Urutan di dropdown: yang bisa dipakai dulu (hemat terbesar, pribadi dulu, paling cepat berakhir), lalu yang belum memenuhi syarat. */
export const compareOptions = (a: VoucherOption, b: VoucherOption) =>
	Number(b.eligible) - Number(a.eligible) ||
	(b.discount ?? 0) - (a.discount ?? 0) ||
	Number(b.personal) - Number(a.personal) ||
	(a.endsAt ?? '9999').localeCompare(b.endsAt ?? '9999') ||
	a.id - b.id;

/** Bentuk voucher untuk dropdown pilihan (dengan potongan bila memenuhi syarat, atau alasan bila belum). */
export function voucherToOption(v: Voucher, r: VoucherEval): VoucherOption {
	return {
		id: v.id,
		code: v.code,
		kind: v.kind,
		personal: v.ownerUserId !== null,
		type: v.type,
		value: v.value,
		maxDiscount: v.maxDiscount,
		minSubtotal: v.minSubtotal,
		description: v.description,
		endsAt: v.endsAt,
		discount: r.ok ? r.discount : null,
		eligible: r.ok,
		reason: r.ok ? null : r.message
	};
}

/**
 * Voucher yang TERSEDIA untuk pelanggan di keranjang ini (untuk dropdown): yang memenuhi syarat dan yang hanya
 * kurang syarat belanja/item (ditampilkan nonaktif beserta alasannya). Voucher kedaluwarsa, habis kuota, atau
 * sudah dipakai tidak ditawarkan. Urut: bisa dipakai dulu (hemat terbesar), lalu yang belum memenuhi syarat.
 */
export async function listVoucherOptions(
	ex: Exec,
	userId: number,
	ctx: VoucherContext,
	now = new Date()
): Promise<{ items: VoucherOption[]; shipping: VoucherOption[] }> {
	const out = { items: [] as VoucherOption[], shipping: [] as VoucherOption[] };
	for (const v of await candidatePool(ex)) {
		const r = await evaluateVoucher(ex, v, userId, ctx, now);
		if (!r.ok && r.code !== 'min' && r.code !== 'not_eligible' && r.code !== 'no_shipping')
			continue;
		const opt = voucherToOption(v, r);
		out[v.kind === 'shipping' ? 'shipping' : 'items'].push(opt);
	}
	out.items.sort(compareOptions);
	out.shipping.sort(compareOptions);
	return out;
}

/**
 * Catat pemakaian di dalam transaksi pesanan. Baris voucher dikunci (`for update`) lebih dulu, jadi semua pesanan yang
 * memakai voucher yang sama terserialisasi: dua pesanan bersamaan tidak bisa sama-sama mengambil kuota terakhir, dan
 * batas per pelanggan dicek ulang pada data yang sudah pasti terbaru. false = kuota baru saja habis atau batas
 * pemakaian per pelanggan sudah tercapai.
 */
export async function redeemVoucher(
	tx: Tx,
	voucherId: number,
	userId: number,
	orderId: number
): Promise<boolean> {
	// kunci baris voucher: kuota (usedCount) dan jumlah pakai per pelanggan diperiksa & diubah tanpa disela pesanan lain
	const [v] = await tx.select().from(vouchers).where(eq(vouchers.id, voucherId)).for('update');
	if (!v) return false;
	if (v.usageLimit !== null && v.usedCount >= v.usageLimit) return false;
	const [mine] = await tx
		.select({ n: count() })
		.from(voucherRedemptions)
		.where(and(eq(voucherRedemptions.voucherId, voucherId), eq(voucherRedemptions.userId, userId)));
	if ((mine?.n ?? 0) >= v.perUserLimit) return false;
	await tx
		.update(vouchers)
		.set({ usedCount: sql`${vouchers.usedCount} + 1` })
		.where(eq(vouchers.id, voucherId));
	await tx.insert(voucherRedemptions).values({ voucherId, userId, orderId });
	return true;
}

/**
 * Pesanan dibatalkan/kedaluwarsa: kuota SEMUA voucher yang dipakai pesanan itu (diskon + ongkir) dikembalikan.
 * Aman dipanggil untuk pesanan tanpa voucher.
 */
export async function releaseVoucher(tx: Tx, orderId: number): Promise<void> {
	// kunci baris pemakaian (berurutan menurut voucher): pembatalan ganda atas pesanan yang sama tidak mengembalikan kuota dua kali
	const rows = await tx
		.select()
		.from(voucherRedemptions)
		.where(eq(voucherRedemptions.orderId, orderId))
		.orderBy(asc(voucherRedemptions.voucherId))
		.for('update');
	for (const r of rows) {
		await tx.delete(voucherRedemptions).where(eq(voucherRedemptions.id, r.id));
		await tx
			.update(vouchers)
			.set({ usedCount: sql`greatest(${vouchers.usedCount} - 1, 0)` })
			.where(eq(vouchers.id, r.voucherId));
	}
}

/* ---------------------------------------------------------------- tampilan admin */

export type VoucherStatus = 'aktif' | 'nonaktif' | 'belum_mulai' | 'kedaluwarsa' | 'habis';
export const VOUCHER_STATUSES: readonly VoucherStatus[] = [
	'aktif',
	'nonaktif',
	'belum_mulai',
	'kedaluwarsa',
	'habis'
];

/**
 * Status efektif voucher untuk daftar admin. Urutan prioritas: dimatikan admin → kuota habis →
 * kedaluwarsa → belum mulai → aktif (hanya "aktif" yang bisa dipakai pelanggan saat ini).
 */
export function voucherStatus(
	v: Pick<Voucher, 'isActive' | 'startsAt' | 'endsAt' | 'usageLimit' | 'usedCount'>,
	now = new Date()
): VoucherStatus {
	const t = now.toISOString();
	if (!v.isActive) return 'nonaktif';
	if (v.usageLimit !== null && v.usedCount >= v.usageLimit) return 'habis';
	if (v.endsAt && t > v.endsAt) return 'kedaluwarsa';
	if (v.startsAt && t < v.startsAt) return 'belum_mulai';
	return 'aktif';
}

/**
 * Voucher yang ditampilkan sebagai banner di beranda: aktif sekarang, ditandai `showOnHome`, dan belum
 * habis dipakai oleh pelanggan yang sedang melihat (userId null = tamu). Yang paling cepat berakhir lebih dulu.
 */
export async function listHomeVouchers(
	ex: Exec,
	userId: number | null,
	now = new Date(),
	limit = 3
): Promise<PromoVoucher[]> {
	// Banner HANYA untuk voucher event (umum). Voucher pribadi (diklaim / hadiah pencapaian) tidak pernah tampil di
	// banner, kepada siapa pun dan apa pun nilai showOnHome-nya; pemiliknya melihatnya di halaman Voucher saya.
	const rows = await ex
		.select()
		.from(vouchers)
		.where(and(eq(vouchers.showOnHome, true), isNull(vouchers.ownerUserId)));
	const used = new Map<number, number>();
	if (userId !== null) {
		for (const r of await ex
			.select({ id: voucherRedemptions.voucherId, n: count() })
			.from(voucherRedemptions)
			.where(eq(voucherRedemptions.userId, userId))
			.groupBy(voucherRedemptions.voucherId)) {
			used.set(r.id, r.n);
		}
	}
	return rows
		.filter((v) => voucherStatus(v, now) === 'aktif')
		.filter((v) => (used.get(v.id) ?? 0) < v.perUserLimit)
		.sort((a, b) => (a.endsAt ?? '9999').localeCompare(b.endsAt ?? '9999') || b.id - a.id)
		.slice(0, limit)
		.map((v) => ({
			code: v.code,
			description: v.description,
			type: v.type,
			value: v.value,
			minSubtotal: v.minSubtotal,
			maxDiscount: v.maxDiscount,
			endsAt: v.endsAt,
			remaining: v.usageLimit === null ? null : Math.max(0, v.usageLimit - v.usedCount),
			kind: v.kind
		}));
}
