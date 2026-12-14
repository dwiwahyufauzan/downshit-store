import { createHash } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { and, count, eq, gt, lt } from 'drizzle-orm';
import { db } from './db';
import { loginAttempts, rateHits } from './db/schema';

const WINDOW_MIN = 15;
const MAX_ATTEMPTS = 5;

export async function tooManyAttempts(identifier: string, max = MAX_ATTEMPTS): Promise<boolean> {
	const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
	const [r] = await db
		.select({ n: count() })
		.from(loginAttempts)
		.where(and(eq(loginAttempts.identifier, identifier), gt(loginAttempts.createdAt, since)));

	return (r?.n ?? 0) >= max;
}

export async function recordFailure(identifier: string) {
	await db.insert(loginAttempts).values({ identifier });
}

export async function clearFailures(identifier: string) {
	await db.delete(loginAttempts).where(eq(loginAttempts.identifier, identifier));
}

export async function purgeOldAttempts(): Promise<number> {
	const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
	const [res] = await db.delete(loginAttempts).where(lt(loginAttempts.createdAt, cutoff));
	return res.affectedRows;
}

export const purgeOld = purgeOldAttempts;

/* ---------- Rate limit jendela geser, disimpan di database (dibagi antar-proses) ---------- */

let sincePurge = 0;

/** Lama maksimum menunggu giliran kunci (detik); lewat dari ini permintaan dianggap diblokir. */
const LOCK_WAIT_S = 5;

/**
 * Mengembalikan `true` bila DIBLOKIR (sudah `max` permintaan dalam `windowMs`).
 * Hitungan ada di tabel `rate_hits` sehingga dibagi antar-proses/instance yang memakai database yang sama
 * dan tidak hilang saat restart. Hitung-lalu-tambah dibuat atomik per kunci dengan kunci bernama MySQL
 * (`GET_LOCK`, berlaku lintas koneksi dan proses): dua permintaan bersamaan tidak bisa sama-sama lolos di
 * batas. Permintaan yang diblokir tidak menambah hitungan.
 */
export async function rateLimit(key: string, max: number, windowMs: number): Promise<boolean> {
	// Tabel ini tidak punya baris yang bisa dikunci untuk kunci baru (READ COMMITTED tanpa gap lock),
	// jadi urutan hitung→tambah diserialisasi lewat kunci bernama per `key` pada satu koneksi khusus (autocommit).
	const lockName = `rl:${createHash('sha1').update(key).digest('hex')}`; // GET_LOCK maks. 64 karakter
	const conn = await db.$client.getConnection();
	let blocked: boolean;
	try {
		const [got] = await conn.query<RowDataPacket[]>('select get_lock(?, ?) as ok', [
			lockName,
			LOCK_WAIT_S
		]);
		if (!got[0]?.ok) return true; // gagal mendapat giliran (beban sangat tinggi): tolak, bukan loloskan
		try {
			const now = Date.now();
			await conn.query('delete from rate_hits where `key` = ? and `at` < ?', [key, now - windowMs]);
			const [hit] = await conn.query<RowDataPacket[]>(
				'select count(*) as n from rate_hits where `key` = ?',
				[key]
			);
			blocked = Number(hit[0]?.n ?? 0) >= max;
			if (!blocked)
				await conn.query('insert into rate_hits (`key`, `at`) values (?, ?)', [key, now]);
		} finally {
			await conn.query('select release_lock(?)', [lockName]);
		}
	} finally {
		conn.release();
	}

	// kunci yang tidak pernah dipakai lagi tidak terhapus oleh pembersihan per kunci di atas
	if (++sincePurge >= 500) {
		sincePurge = 0;
		await purgeRateHits();
	}
	return blocked;
}

/** Hapus catatan lebih dari 1 hari (batas jendela terpanjang yang dipakai aplikasi jauh di bawah ini). */
export async function purgeRateHits(): Promise<number> {
	const [res] = await db.delete(rateHits).where(lt(rateHits.at, Date.now() - 24 * 3600_000));
	return res.affectedRows;
}

/** Hanya untuk tes: kosongkan penghitung. */
export async function resetRateLimits() {
	await db.delete(rateHits);
}

let warnedClientAddress = false;

/**
 * IP klien untuk kunci rate limit. `getClientAddress()` melempar error bila `ADDRESS_HEADER`
 * diset tetapi header-nya tidak ada (mis. akses langsung tanpa proxy): jangan sampai itu
 * membuat login/registrasi 500. Cadangan: kunci bersama "unknown" (lebih ketat, bukan lebih longgar).
 */
export function clientIp(getClientAddress: () => string): string {
	try {
		return getClientAddress();
	} catch (e) {
		if (!warnedClientAddress) {
			warnedClientAddress = true;
			console.warn(
				'[rate-limit] getClientAddress() gagal; periksa ADDRESS_HEADER/XFF_DEPTH dan proxy.',
				e instanceof Error ? e.message : e
			);
		}
		return 'unknown';
	}
}
