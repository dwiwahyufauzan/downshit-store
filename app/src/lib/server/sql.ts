import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

/**
 * `kolom LIKE '%q%'` yang benar-benar literal: `\` adalah escape bawaan LIKE di MySQL, jadi "50%" atau "a_b"
 * tidak dianggap wildcard. Kolom berkolasi `_as_cs` (peka huruf besar-kecil), jadi pencarian dipaksa
 * `_ai_ci` agar "kaos" menemukan "Kaos Polos" dan "cafe" menemukan "Café".
 */
export const contains = (col: AnyColumn, q: string): SQL =>
	sql`${col} COLLATE utf8mb4_0900_ai_ci LIKE ${`%${escapeLike(q)}%`}`;

/** ?page=… → bilangan bulat 1…100000 */
export const pageParam = (url: URL) =>
	Math.min(100_000, Math.max(1, Math.floor(Number(url.searchParams.get('page'))) || 1));

/** Batas atas filter harga (Rp): menolak angka mustahil yang bisa meluap/merusak query */
export const MAX_PRICE_FILTER = 1_000_000_000;

/** ?min=… / ?max=… → rupiah bulat 0…MAX_PRICE_FILTER, atau null bila kosong/tidak valid */
export const priceParam = (url: URL, name: string): number | null => {
	const raw = url.searchParams.get(name)?.trim();
	if (!raw || !/^\d{1,10}$/.test(raw)) return null;
	const n = Number(raw);
	return n <= MAX_PRICE_FILTER ? n : null;
};

/** :id dari URL → bilangan bulat positif atau null */
export const idParam = (v: string | undefined): number | null => {
	const n = Number(v);
	return Number.isInteger(n) && n > 0 ? n : null;
};
