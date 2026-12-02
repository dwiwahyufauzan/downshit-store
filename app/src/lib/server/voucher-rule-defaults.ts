/**
 * Aturan voucher pribadi bawaan (contoh yang masuk akal untuk toko streetwear kecil). Murni data tanpa impor
 * aplikasi, sehingga dipakai bersama oleh `scripts/seed.ts` dan tombol "Pasang aturan bawaan" di admin.
 */
export type RuleDefault = {
	name: string;
	kind: 'welcome' | 'milestone';
	/** hanya milestone: target total belanja (Rp) */
	thresholdAmount: number | null;
	repeat: boolean;
	type: 'percent' | 'fixed';
	value: number;
	minSubtotal: number;
	maxDiscount: number | null;
	validDays: number;
};

export const DEFAULT_VOUCHER_RULES: readonly RuleDefault[] = [
	{
		name: 'Selamat datang pengguna baru',
		kind: 'welcome',
		thresholdAmount: null,
		repeat: false,
		type: 'percent',
		value: 15,
		minSubtotal: 100_000,
		maxDiscount: 30_000,
		validDays: 30
	},
	{
		name: 'Pelanggan setia: belanja Rp 500.000',
		kind: 'milestone',
		thresholdAmount: 500_000,
		repeat: false,
		type: 'percent',
		value: 10,
		minSubtotal: 150_000,
		maxDiscount: 25_000,
		validDays: 30
	},
	{
		name: 'Pelanggan setia: belanja Rp 1.500.000',
		kind: 'milestone',
		thresholdAmount: 1_500_000,
		repeat: false,
		type: 'fixed',
		value: 50_000,
		minSubtotal: 250_000,
		maxDiscount: null,
		validDays: 45
	}
];
