import { z } from 'zod';
import { intField, textField } from './common';

const toggle = z.preprocess((v) => v === 'on' || v === 'true' || v === true, z.boolean());
const optionalInt = (label: string, max: number) =>
	z.preprocess(
		(v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
		intField(label, { min: 1, max }).optional()
	);

/** Aturan penerbitan voucher pribadi (lihat `voucher_rules` & `personal-vouchers.ts`). */
export const voucherRuleSchema = z
	.object({
		name: textField('Nama aturan', 3, 80),
		kind: z.enum(['welcome', 'milestone'], { error: 'Pilih jenis aturan' }),
		thresholdAmount: z.preprocess(
			(v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
			intField('Target total belanja', {
				min: 10_000,
				minMsg: 'Target total belanja minimal Rp 10.000',
				max: 1_000_000_000
			}).optional()
		),
		repeat: toggle,
		type: z.enum(['percent', 'fixed'], { error: 'Pilih jenis potongan' }),
		value: intField('Nilai potongan', { min: 1, max: 100_000_000 }),
		minSubtotal: intField('Minimal belanja', { min: 0, max: 100_000_000 }),
		maxDiscount: optionalInt('Batas potongan', 100_000_000),
		validDays: intField('Masa berlaku', { min: 1, max: 365 }),
		isActive: toggle
	})
	.superRefine((d, ctx) => {
		if (d.kind === 'milestone' && d.thresholdAmount === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['thresholdAmount'],
				message: 'Target total belanja wajib diisi untuk aturan pencapaian'
			});
		}
		if (d.type === 'percent' && d.value > 100) {
			ctx.addIssue({ code: 'custom', path: ['value'], message: 'Persen maksimal 100' });
		}
		if (d.type === 'fixed' && d.maxDiscount !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['maxDiscount'],
				message: 'Batas potongan hanya untuk voucher persen'
			});
		}
	})
	// field yang tidak relevan dibuang agar tersimpan konsisten
	.transform((d) => ({
		...d,
		thresholdAmount: d.kind === 'milestone' ? (d.thresholdAmount ?? null) : null,
		repeat: d.kind === 'milestone' ? d.repeat : false,
		maxDiscount: d.type === 'percent' ? (d.maxDiscount ?? null) : null
	}));

export type VoucherRuleInput = z.infer<typeof voucherRuleSchema>;
