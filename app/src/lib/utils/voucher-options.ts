/** Bentuk voucher untuk dropdown pilihan di checkout (dipakai server `vouchers.ts`, API, dan komponen). */
export type VoucherOption = {
	id: number;
	code: string;
	kind: 'discount' | 'shipping';
	/** voucher pribadi (klaim / hadiah) atau event */
	personal: boolean;
	type: 'percent' | 'fixed';
	value: number;
	maxDiscount: number | null;
	minSubtotal: number;
	description: string | null;
	endsAt: string | null;
	/** potongan (Rp) bila dipakai sekarang; null bila belum memenuhi syarat */
	discount: number | null;
	eligible: boolean;
	/** alasan belum bisa dipakai (hanya bila !eligible) */
	reason: string | null;
};

export type VoucherChoices = {
	items: VoucherOption[];
	shipping: VoucherOption[];
	/** pilihan otomatis yang paling menguntungkan (kode) */
	best: { items: string | null; shipping: string | null };
};

/** Pilihan pelanggan per kelompok: undefined = ikut pilihan otomatis, null = tanpa voucher, string = kode terpilih. */
export type VoucherSelection = { items?: string | null; shipping?: string | null };

/** Voucher yang sedang terpasang di pesanan (untuk ringkasan total). */
export type AppliedVoucher = { code: string; discount: number };
export type AppliedVouchers = { items: AppliedVoucher | null; shipping: AppliedVoucher | null };
