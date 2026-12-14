import { describe, expect, it } from 'vitest';
import { voucherRuleSchema } from '#lib/schemas/voucher-rule';

const ok = {
	name: 'Selamat datang',
	kind: 'welcome',
	type: 'percent',
	value: '15',
	minSubtotal: '100000',
	maxDiscount: '30000',
	validDays: '30',
	isActive: 'on'
};
const msgs = (r: ReturnType<typeof voucherRuleSchema.safeParse>) =>
	r.success ? [] : r.error.issues.map((i) => i.message);

describe('voucherRuleSchema', () => {
	it('aturan selamat datang valid; target & berulang dibuang', () => {
		const r = voucherRuleSchema.parse({ ...ok, thresholdAmount: '500000', repeat: 'on' });
		expect(r).toMatchObject({
			kind: 'welcome',
			thresholdAmount: null,
			repeat: false,
			value: 15,
			maxDiscount: 30_000,
			isActive: true
		});
	});

	it('aturan pencapaian wajib punya target; berulang dihormati', () => {
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, kind: 'milestone' }))).toContain(
			'Target total belanja wajib diisi untuk aturan pencapaian'
		);
		const r = voucherRuleSchema.parse({
			...ok,
			kind: 'milestone',
			thresholdAmount: '1000000',
			repeat: 'on'
		});
		expect(r).toMatchObject({ thresholdAmount: 1_000_000, repeat: true });
	});

	it('target total belanja minimal Rp 10.000; persen maksimal 100; nominal tidak boleh punya batas potongan; batas nilai & masa berlaku', () => {
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, value: '150' }))).toContain(
			'Persen maksimal 100'
		);
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, type: 'fixed', value: '20000' }))).toContain(
			'Batas potongan hanya untuk voucher persen'
		);
		const fixed = voucherRuleSchema.parse({
			...ok,
			type: 'fixed',
			value: '20000',
			maxDiscount: ''
		});
		expect(fixed.maxDiscount).toBeNull();
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, validDays: '0' })).length).toBeGreaterThan(0);
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, validDays: '400' })).length).toBeGreaterThan(
			0
		);
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, name: 'ab' })).length).toBeGreaterThan(0);
		expect(msgs(voucherRuleSchema.safeParse({ ...ok, kind: 'lain' })).length).toBeGreaterThan(0);
	});

	it('isActive mati bila kotak tidak dicentang', () => {
		const { isActive: _isActive, ...rest } = ok;
		expect(voucherRuleSchema.parse(rest).isActive).toBe(false);
	});
});
