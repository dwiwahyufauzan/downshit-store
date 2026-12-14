import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema';
import { DATABASE_URL } from '$app/env/private';
import { withRetry } from './retry';

/** Opsi pool bersama aplikasi, skrip, dan tes (satu sumber kebenaran). */
export const poolOptions = {
	waitForConnections: true,
	connectionLimit: Number(process.env.DB_POOL_SIZE) || 10,
	// Waktu disimpan sebagai teks ISO-UTC; `Z` agar kolom DATETIME (bila ada) juga dibaca sebagai UTC
	timezone: 'Z',
	// SUM()/AVG() di MySQL bertipe DECIMAL: tanpa ini mysql2 mengembalikannya sebagai string ("120000")
	decimalNumbers: true,
	charset: 'utf8mb4'
} satisfies mysql.PoolOptions;

if (!DATABASE_URL)
	throw new Error('DATABASE_URL belum diatur (mysql://user:password@host:3306/nama_db)');

const pool = mysql.createPool({ uri: DATABASE_URL, ...poolOptions });
// Sesi MySQL dipaksa UTC supaya UTC_TIMESTAMP()/DEFAULT di DDL sama dengan nilai yang ditulis aplikasi
pool.pool.on('connection', (conn) => {
	conn.query("SET time_zone = '+00:00'");
});

export const db = drizzle(pool, { schema, mode: 'default' });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];

/** Tutup pool (skrip CLI dan tes harus memanggilnya agar proses bisa berhenti). */
export const closeDb = () => pool.end();

// adapter-node memancarkan `sveltekit:shutdown` saat SIGTERM/SIGINT setelah berhenti menerima permintaan baru.
// Tanpa menutup pool, koneksi MySQL yang terbuka membuat proses tidak pernah keluar sendiri (systemd/pm2 harus
// menunggu timeout lalu SIGKILL). Hanya di build produksi: tes mengimpor modul ini berulang kali.
if (import.meta.env.PROD) process.on('sveltekit:shutdown', () => closeDb());

// Pekerjaan yang baru boleh jalan SETELAH transaksi benar-benar commit (mis. kirim email).
const commitQueues = new WeakMap<object, (() => void | Promise<void>)[]>();

/**
 * Jadwalkan `fn` setelah transaksi `tx` commit. Bila transaksi di-rollback, `fn` dibuang.
 * Di luar transaksi (executor = `db`) langsung dijalankan. `fn` boleh async; galatnya hanya dicatat.
 */
export function afterCommit(exec: typeof db | Tx, fn: () => void | Promise<void>) {
	const q = commitQueues.get(exec);
	if (q) q.push(fn);
	else void run(fn);
}

async function run(fn: () => void | Promise<void>) {
	try {
		await fn();
	} catch (e) {
		console.error('[afterCommit]', e instanceof Error ? e.message : e);
	}
}

/**
 * Transaksi atomik (InnoDB, isolasi READ COMMITTED: pembacaan biasa selalu melihat data commit terbaru dan
 * tidak memakai gap lock). Callback `async`: semua query di dalamnya WAJIB di-`await` dan memakai `tx`
 * (bukan `db`). Pembacaan yang akan dilanjutkan dengan penulisan (cek stok lalu kurangi stok, cek kuota voucher
 * lalu naikkan) HARUS memakai `.for('update')` agar baris terkunci sampai commit (kunci berurutan menurut id
 * untuk menekan deadlock); bila tidak, dua pesanan serentak bisa sama-sama lolos pengecekan. Melempar error di
 * dalam callback otomatis me-rollback. Deadlock (1213) / lock wait timeout (1205) diulang otomatis maks. 3
 * kali, jadi callback harus aman dijalankan ulang. Pekerjaan `afterCommit` berjalan setelah commit.
 */
export async function transact<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
	let queue: (() => void | Promise<void>)[] = [];
	const result = await withRetry(() =>
		db.transaction(
			async (tx) => {
				queue = []; // percobaan ulang (deadlock/lock wait) mulai dari antrean kosong
				commitQueues.set(tx, queue);
				return fn(tx);
			},
			{ isolationLevel: 'read committed' }
		)
	);
	for (const job of queue) void run(job);
	return result;
}
