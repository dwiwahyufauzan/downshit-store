/** Rumus harga promo produk (murni, aman dipakai klien untuk pratinjau; server memakai fungsi yang sama). */
export const MAX_PROMO_PERCENT = 90;
export const MIN_PROMO_PRICE = 1000;

export type PromoRule = { type: 'percent' | 'fixed'; value: number };

/** Potongan (Rp) dari harga normal, sebelum dibatasi harga minimal. */
export const rawPromoDiscount = (price: number, p: PromoRule) =>
	p.type === 'percent' ? Math.floor((price * p.value) / 100) : p.value;

/** Harga setelah promo, atau null bila promo tidak menurunkan harga (potongan 0 / harga sudah minimal). */
export function promoPriceOf(price: number, p: PromoRule): number | null {
	const final = Math.max(MIN_PROMO_PRICE, price - rawPromoDiscount(price, p));
	return final < price ? final : null;
}
