import { like, count } from 'drizzle-orm';
import { purchases } from './db/schema';
import type { Tx } from './db';
import { todayWib } from './time';
import { randomBytes } from 'node:crypto';

/**
 * Kode berikutnya = jumlah pembelian hari ini + 1. Dua transaksi serentak bisa menghitung kode yang sama;
 * indeks unik `purchases.code` menolak yang kedua (1062) dan pemanggil (`createPurchase`) mengulang.
 */
export async function nextPurchaseCode(tx: Tx): Promise<string> {
	const ymd = todayWib().replaceAll('-', '').slice(2);
	const [r] = await tx
		.select({ n: count() })
		.from(purchases)
		.where(like(purchases.code, `PBL-${ymd}-%`));

	return `PBL-${ymd}-${String((r?.n ?? 0) + 1).padStart(3, '0')}`;
}

export function generateOrderCode(): string {
	const ymd = todayWib().replaceAll('-', '').slice(2);
	const rand = randomBytes(3).toString('hex').toUpperCase();
	return `DWN-${ymd}-${rand}`;
}
