import { fail } from '@sveltejs/kit';
import { db, transact } from '#lib/server/db';
import { requireRole } from '#lib/server/guards';
import {
	claimWelcomeVoucher,
	claimableWelcomeRules,
	listPersonalVouchers,
	milestoneProgress
} from '#lib/server/personal-vouchers';
import { idParam } from '#lib/server/sql';
import { rateLimit } from '#lib/server/rate-limit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireRole(locals, 'konsumen');

	// field dipilih satu per satu: tidak ada kolom internal (id aturan, pemilik, dst.) yang ikut ke peramban
	const vouchers = (await listPersonalVouchers(db, user.id)).map((v) => ({
		id: v.id,
		code: v.code,
		description: v.description,
		type: v.type,
		value: v.value,
		minSubtotal: v.minSubtotal,
		maxDiscount: v.maxDiscount,
		endsAt: v.endsAt,
		createdAt: v.createdAt,
		state: v.state
	}));

	return {
		vouchers,
		// voucher selamat datang yang belum diklaim (hanya untuk pengguna baru yang belum pernah berbelanja)
		claimable: (await claimableWelcomeRules(db, user.id)).map((r) => ({
			ruleId: r.id,
			name: r.name,
			type: r.type,
			value: r.value,
			minSubtotal: r.minSubtotal,
			maxDiscount: r.maxDiscount,
			validDays: r.validDays
		})),
		progress: await milestoneProgress(db, user.id),
		justRegistered: url.searchParams.get('baru') === '1'
	};
};

const REASON = {
	tidak_tersedia: 'Voucher ini sudah tidak tersedia.',
	sudah_diklaim: 'Voucher ini sudah pernah kamu klaim.',
	bukan_pengguna_baru: 'Voucher selamat datang hanya untuk pengguna yang belum pernah berbelanja.'
} as const;

export const actions: Actions = {
	klaim: async ({ request, locals }) => {
		const user = requireRole(locals, 'konsumen');
		if (await rateLimit(`klaim|${user.id}`, 10, 60_000)) {
			return fail(429, { message: 'Terlalu sering. Coba lagi sebentar.' });
		}
		const ruleId = idParam((await request.formData()).get('ruleId')?.toString());
		if (!ruleId) return fail(400, { message: 'Voucher tidak valid.' });

		const r = await transact(async (tx) => claimWelcomeVoucher(tx, user.id, ruleId));
		if (!r.ok) return fail(400, { message: REASON[r.reason] });
		return {
			success: true,
			message: `Voucher ${r.voucher.code} berhasil diklaim. Pakai dengan mengetik kodenya di checkout.`
		};
	}
};
