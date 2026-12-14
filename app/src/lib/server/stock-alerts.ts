import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { db } from './db';
import { products, stockSubscriptions, users } from './db/schema';
import { getSizes } from './sizes';
import { mailEnabled, sendMail, textToHtml } from './mail';
import { envVar } from './config';
import { getSettings } from './settings';
import { normalizeSize } from '#lib/utils/sizes';

/** Batas permintaan menunggu per pengguna (mencegah tabel membengkak oleh skrip). */
export const MAX_PENDING_ALERTS = 50;

type Result = { ok: true } | { ok: false; message: string };

/** Stok yang bisa dibeli untuk satu varian (ukuran '' = produk tanpa ukuran). */
async function variantStock(productId: number, size: string): Promise<number> {
	const [p] = await db
		.select({ stock: products.stock, active: products.isActive, deletedAt: products.deletedAt })
		.from(products)
		.where(eq(products.id, productId))
		.limit(1);
	if (!p || !p.active || p.deletedAt) return 0;
	const sizes = await getSizes(db, productId);
	if (sizes.length === 0) return size === '' ? p.stock : 0;
	if (size === '') return p.stock; // "salah satu ukuran" = total stok
	return sizes.find((s) => s.label === size)?.stock ?? 0;
}

/**
 * Minta dikabari saat varian ini tersedia lagi. Hanya varian yang SEKARANG habis yang bisa didaftarkan
 * (produk nonaktif/terhapus ditolak). Mendaftar ulang setelah pernah dikabari mengaktifkannya kembali.
 */
export async function subscribeStockAlert(
	userId: number,
	productId: number,
	rawSize: string
): Promise<Result> {
	const [prod] = await db
		.select({ id: products.id, active: products.isActive, deletedAt: products.deletedAt })
		.from(products)
		.where(eq(products.id, productId))
		.limit(1);
	if (!prod || !prod.active || prod.deletedAt)
		return { ok: false, message: 'Produk tidak ditemukan.' };

	const sizes = await getSizes(db, productId);
	let size = '';
	if (sizes.length > 0) {
		size = normalizeSize(rawSize);
		if (!sizes.some((s) => s.label === size)) {
			return { ok: false, message: 'Pilih ukuran yang stoknya habis.' };
		}
	}
	if ((await variantStock(productId, size)) > 0) {
		return { ok: false, message: 'Stok masih tersedia, silakan langsung beli.' };
	}

	const [pendingRow] = await db
		.select({ n: count() })
		.from(stockSubscriptions)
		.where(and(eq(stockSubscriptions.userId, userId), isNull(stockSubscriptions.notifiedAt)));
	const pending = pendingRow?.n ?? 0;
	const [existing] = await db
		.select({ id: stockSubscriptions.id })
		.from(stockSubscriptions)
		.where(
			and(
				eq(stockSubscriptions.userId, userId),
				eq(stockSubscriptions.productId, productId),
				eq(stockSubscriptions.size, size)
			)
		)
		.limit(1);
	if (!existing && pending >= MAX_PENDING_ALERTS) {
		return { ok: false, message: `Maksimal ${MAX_PENDING_ALERTS} pengingat stok.` };
	}

	// Upsert atomik lewat indeks unik (user, produk, ukuran): pendaftaran ganda serentak tidak menghasilkan duplikat
	await db
		.insert(stockSubscriptions)
		.values({ userId, productId, size })
		.onDuplicateKeyUpdate({ set: { notifiedAt: null } });
	return { ok: true };
}

export async function unsubscribeStockAlert(userId: number, productId: number, size: string) {
	await db
		.delete(stockSubscriptions)
		.where(
			and(
				eq(stockSubscriptions.userId, userId),
				eq(stockSubscriptions.productId, productId),
				eq(stockSubscriptions.size, normalizeSize(size))
			)
		);
}

/** Varian produk ini yang sedang ditunggu pengguna (size '' = produk tanpa ukuran). */
export async function pendingAlertSizes(userId: number, productId: number): Promise<string[]> {
	const rows = await db
		.select({ size: stockSubscriptions.size })
		.from(stockSubscriptions)
		.where(
			and(
				eq(stockSubscriptions.userId, userId),
				eq(stockSubscriptions.productId, productId),
				isNull(stockSubscriptions.notifiedAt)
			)
		);
	return rows.map((r) => r.size);
}

/**
 * Kirim email untuk permintaan yang variannya sudah tersedia lagi, lalu tandai terkirim (tiap permintaan
 * hanya sekali). Dipanggil job pemeliharaan, jadi tidak perlu dikaitkan ke setiap jalur penambah stok.
 * Tanpa email terkonfigurasi: tidak melakukan apa pun (permintaan tetap menunggu). Mengembalikan jumlah email.
 */
export async function notifyRestocked(): Promise<number> {
	if (!mailEnabled()) return 0;

	const candidates = await db
		.select({
			id: stockSubscriptions.id,
			userId: stockSubscriptions.userId,
			productId: stockSubscriptions.productId,
			size: stockSubscriptions.size,
			email: users.email,
			userName: users.name,
			productName: products.name,
			slug: products.slug
		})
		.from(stockSubscriptions)
		.innerJoin(users, eq(users.id, stockSubscriptions.userId))
		.innerJoin(products, eq(products.id, stockSubscriptions.productId))
		.where(and(isNull(stockSubscriptions.notifiedAt), eq(users.isActive, true)))
		// urutan pendaftaran: tanpa ORDER BY, MySQL bebas memilih urutan (daftar ukuran di email jadi acak)
		.orderBy(asc(stockSubscriptions.id));
	const pending: typeof candidates = [];
	for (const s of candidates) {
		if ((await variantStock(s.productId, s.size)) > 0) pending.push(s);
	}
	if (pending.length === 0) return 0;

	// satu email per pengguna per produk (beberapa ukuran digabung)
	const groups = new Map<string, typeof pending>();
	for (const s of pending) {
		const k = `${s.userId}:${s.productId}`;
		groups.set(k, [...(groups.get(k) ?? []), s]);
	}

	const cfg = await getSettings();
	const origin = (envVar('ORIGIN') ?? '').replace(/\/$/, '');
	let sent = 0;
	for (const list of groups.values()) {
		const s = list[0];
		const sizes = list.map((x) => x.size).filter(Boolean);
		const what = `${s.productName}${sizes.length ? ` (ukuran ${sizes.join(', ')})` : ''}`;
		const text = [
			`Halo ${s.userName},`,
			`Kabar baik: ${what} sudah tersedia lagi di ${cfg.storeName}. Stok terbatas, buruan sebelum habis lagi.`,
			`${origin}/produk/${s.slug}`
		].join('\n\n');
		const ok = await sendMail({
			to: s.email,
			subject: `[${cfg.storeName}] ${s.productName} tersedia lagi`,
			text,
			html: textToHtml(text)
		});
		if (!ok) continue; // coba lagi pada putaran berikutnya
		const now = new Date().toISOString();
		for (const x of list) {
			await db
				.update(stockSubscriptions)
				.set({ notifiedAt: now })
				.where(eq(stockSubscriptions.id, x.id));
		}
		sent++;
	}
	return sent;
}
