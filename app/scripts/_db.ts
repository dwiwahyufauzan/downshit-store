/**
 * Koneksi MySQL bersama untuk skrip CLI (seed, reset password, dll.). Skrip berjalan lewat `tsx` di luar SvelteKit,
 * jadi TIDAK boleh mengimpor src/lib/server/db/index.ts (butuh `$app/env`). Opsi pool disalin dari sana.
 * Setiap skrip WAJIB memanggil `close()` di akhir (juga saat gagal) agar proses bisa berhenti.
 *
 *   const { db, close } = openDb();
 *   try { ... } finally { await close(); }
 *
 * Untuk skrip simulasi besar (seed-demo, seed-riwayat) tersedia `q` (SQL mentah dengan placeholder `?`) dan
 * `tx(fn)` (satu transaksi di satu koneksi; `fn` menerima `Q` yang terikat ke transaksi itu) serta `insertMany`
 * untuk insert batch.
 */
import 'dotenv/config';
import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from '../src/lib/server/db/schema';

/** Sama dengan `poolOptions` di src/lib/server/db/index.ts (dijaga manual agar skrip tak butuh `$app/env`). */
export const poolOptions = {
	waitForConnections: true,
	connectionLimit: 4,
	timezone: 'Z',
	decimalNumbers: true,
	charset: 'utf8mb4'
} satisfies mysql.PoolOptions;

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type RunResult = { affectedRows: number; insertId: number };

/** Pembungkus tipis SQL mentah (placeholder `?`) di atas pool atau satu koneksi/transaksi. */
export interface Q {
	all<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
	get<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
	run(sql: string, params?: unknown[]): Promise<RunResult>;
}

function wrap(target: mysql.Pool | mysql.PoolConnection): Q {
	const run = async (sql: string, params: unknown[] = []) => {
		const [res] = await target.query(sql, params);
		return res;
	};
	return {
		all: async <T = Row>(sql: string, params?: unknown[]) =>
			(await run(sql, params)) as unknown as T[],
		get: async <T = Row>(sql: string, params?: unknown[]) =>
			((await run(sql, params)) as unknown as T[])[0],
		run: async (sql, params) => {
			const res = (await run(sql, params)) as mysql.ResultSetHeader;
			return { affectedRows: res.affectedRows, insertId: res.insertId };
		}
	};
}

/**
 * Insert banyak baris sekaligus (satu statement per `chunk` baris). `ignore` = INSERT IGNORE.
 * Mengembalikan jumlah baris yang benar-benar masuk.
 */
export async function insertMany(
	q: Q,
	table: string,
	columns: string[],
	rows: unknown[][],
	opts: { chunk?: number; ignore?: boolean } = {}
): Promise<number> {
	const chunk = opts.chunk ?? 500;
	const cols = columns.map((c) => `\`${c}\``).join(', ');
	let n = 0;
	for (let i = 0; i < rows.length; i += chunk) {
		const res = await q.run(
			`INSERT ${opts.ignore ? 'IGNORE ' : ''}INTO \`${table}\` (${cols}) VALUES ?`,
			[rows.slice(i, i + chunk)]
		);
		n += res.affectedRows;
	}
	return n;
}

/** Buka pool MySQL dari `url` (bawaan: DATABASE_URL). */
export function openDb(url = process.env.DATABASE_URL) {
	if (!url?.startsWith('mysql://'))
		throw new Error('DATABASE_URL harus berbentuk mysql://user:password@host:3306/nama_db');
	const pool = mysql.createPool({ uri: url, ...poolOptions });
	// Sesi dipaksa UTC supaya UTC_TIMESTAMP()/DEFAULT di DDL sama dengan nilai yang ditulis skrip
	pool.pool.on('connection', (conn) => {
		conn.query("SET time_zone = '+00:00'");
	});
	const db = drizzle(pool, { schema, mode: 'default' });

	/** Jalankan `fn` dalam satu transaksi (commit bila selesai, rollback bila melempar galat). */
	async function tx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
		const conn = await pool.getConnection();
		try {
			await conn.beginTransaction();
			const out = await fn(wrap(conn));
			await conn.commit();
			return out;
		} catch (e) {
			await conn.rollback().catch(() => {});
			throw e;
		} finally {
			conn.release();
		}
	}

	return { db, pool, q: wrap(pool), tx, close: () => pool.end() };
}

export type ScriptDb = ReturnType<typeof openDb>['db'];
