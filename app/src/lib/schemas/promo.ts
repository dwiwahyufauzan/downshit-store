import { z } from 'zod';
import { intField } from './common';
import { MAX_PROMO_PERCENT } from '#lib/utils/promo-price';

const toggle = z.preprocess((v) => v === 'on' || v === 'true' || v === true, z.boolean());
const optionalDate = z.preprocess(
	(v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
	z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, 'Format tanggal tidak valid')
		.refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00+07:00`)), 'Tanggal tidak valid')
		.optional()
);

/** Promo produk: jenis potongan, nilai, periode (tanggal WIB, opsional), dan status. */
export const productPromoSchema = z
	.object({
		type: z.enum(['percent', 'fixed'], { error: 'Pilih jenis potongan' }),
		value: intField('Nilai potongan', { min: 1, max: 100_000_000 }),
		startsOn: optionalDate,
		endsOn: optionalDate,
		isActive: toggle
	})
	.superRefine((d, ctx) => {
		if (d.type === 'percent' && d.value > MAX_PROMO_PERCENT) {
			ctx.addIssue({
				code: 'custom',
				path: ['value'],
				message: `Persen promo maksimal ${MAX_PROMO_PERCENT}`
			});
		}
		if (d.startsOn && d.endsOn && d.endsOn < d.startsOn) {
			ctx.addIssue({
				code: 'custom',
				path: ['endsOn'],
				message: 'Tanggal berakhir tidak boleh sebelum tanggal mulai'
			});
		}
	});

export type ProductPromoInput = z.infer<typeof productPromoSchema>;
