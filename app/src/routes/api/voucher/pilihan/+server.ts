import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { requireRole } from '#lib/server/guards';
import { db } from '#lib/server/db';
import { vouchers } from '#lib/server/db/schema';
import { getCartDetails } from '#lib/server/cart';
import {
	compareOptions,
	evaluateVoucher,
	listVoucherOptions,
	normalizeVoucherCode,
	planVouchers,
	voucherToOption,
	type VoucherOption
} from '#lib/server/vouchers';
import { rateLimit } from '#lib/server/rate-limit';
import type { RequestHandler } from './$types';

const MAX_SHIP = 10_000_000;

/**
 * Pilihan voucher untuk dropdown checkout (item keranjang yang dicentang):
 *   GET /api/voucher/pilihan?ship=15000&code=KODE&keep=KODE1,KODE2
 *   → { items: Option[], shipping: Option[], best: { items, shipping }, personal: Option | null, manual?: { ok, option? | message? } }
 *  - `items`/`shipping`: hanya voucher EVENT; voucher pribadi tidak pernah masuk daftar (harus diketik lewat kodenya)
 *  - `ship`: ongkos kirim yang sedang dipilih (voucher ongkir dinilai terhadap angka ini)
 *  - `code`: kode yang baru diketik pelanggan (divalidasi; bila sah ikut masuk daftar)
 *  - `keep`: kode pilihan yang bukan voucher otomatis (mis. diketik sebelumnya) agar tetap ada di daftar
 * `best` = pilihan otomatis yang paling menguntungkan. Hanya tampilan: pesanan menghitung ulang dengan fungsi yang sama.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
	const user = requireRole(locals, 'konsumen');
	if (await rateLimit(`voucher-pilihan|${user.id}`, 90, 60_000))
		throw error(429, 'Terlalu banyak permintaan');

	const shipRaw = Number.parseInt(url.searchParams.get('ship') ?? '0', 10);
	const ship = Number.isFinite(shipRaw) ? Math.min(Math.max(shipRaw, 0), MAX_SHIP) : 0;
	const code = normalizeVoucherCode(url.searchParams.get('code') ?? '');
	const keep = (url.searchParams.get('keep') ?? '')
		.split(',')
		.map(normalizeVoucherCode)
		.filter(Boolean)
		.slice(0, 4);

	const cart = await getCartDetails(user.id);
	const ctx = {
		eligibleSubtotal: cart.voucherSubtotal,
		cartSubtotal: cart.subtotal,
		shippingCost: ship
	};
	const lists = await listVoucherOptions(db, user.id, ctx);

	// tambahkan voucher EVENT bukan-otomatis (diketik / dipilih sebelumnya) bila sah atau hanya kurang syarat
	const add = (opt: VoucherOption) => {
		const list = opt.kind === 'shipping' ? lists.shipping : lists.items;
		if (!list.some((o) => o.id === opt.id)) {
			list.push(opt);
			list.sort(compareOptions);
		}
	};
	const lookup = async (c: string) => {
		const [v] = await db.select().from(vouchers).where(eq(vouchers.code, c)).limit(1);
		return v ? { v, r: await evaluateVoucher(db, v, user.id, ctx) } : null;
	};
	const keepable = (r: Awaited<ReturnType<typeof evaluateVoucher>>) =>
		r.ok || ['min', 'not_eligible', 'no_shipping'].includes(r.code);

	// Voucher PRIBADI tidak pernah masuk dropdown; hanya dikembalikan terpisah (`personal`) bila kodenya diketik/dipilih
	let personal: VoucherOption | null = null;
	let manual: { ok: true; option: VoucherOption } | { ok: false; message: string } | undefined;
	if (code) {
		const hit = await lookup(code);
		if (!hit) manual = { ok: false, message: 'Kode voucher tidak valid atau sudah tidak berlaku.' };
		else if (!hit.r.ok) manual = { ok: false, message: hit.r.message };
		else {
			const option = voucherToOption(hit.v, hit.r);
			manual = { ok: true, option };
			if (option.personal) personal = option;
			else add(option);
		}
	}
	for (const c of keep) {
		const hit = await lookup(c);
		if (!hit || !keepable(hit.r)) continue;
		const option = voucherToOption(hit.v, hit.r);
		if (option.personal) {
			if (!personal && option.eligible) personal = option;
		} else add(option);
	}

	// pilihan otomatis = voucher EVENT terbaik per kelompok (voucher pribadi tidak pernah dipilihkan otomatis)
	const plan = await planVouchers(db, user.id, ctx);
	return json(
		{
			items: lists.items,
			shipping: lists.shipping,
			best: {
				items: plan.items?.voucher.code ?? null,
				shipping: plan.shipping?.voucher.code ?? null
			},
			personal,
			manual
		},
		{ headers: { 'cache-control': 'private, no-store' } }
	);
};
