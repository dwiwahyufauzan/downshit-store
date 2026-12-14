/**
 * Migrasi berversi (drizzle-kit generate → berkas SQL di ./drizzle). Dipakai skrip `npm run db:migrate`,
 * deploy.sh, dan tes. Tidak memakai modul `db` aplikasi (tanpa $app/env) supaya bisa jalan di luar SvelteKit.
 * Memakai `drizzle-orm` (dependensi runtime), bukan `drizzle-kit`, karena deploy membuang devDependencies.
 * Hanya migrasi yang belum tercatat di tabel `__drizzle_migrations` yang dijalankan, jadi aman diulang.
 */
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';

/**
 * Skema mengandalkan collation peka huruf besar-kecil & aksen (kode voucher, email, slug dibandingkan persis
 * seperti sebelumnya di SQLite); pencarian teks memakai COLLATE ..._ai_ci secara eksplisit (lihat sql.ts).
 */
export const DB_COLLATION = 'utf8mb4_0900_as_cs';

export async function migrateDatabase(url: string, folder = 'drizzle') {
	// Koneksi tunggal (bukan pool): migrasi berjalan berurutan dan DDL MySQL tidak transaksional
	const conn = await mysql.createConnection({ uri: url, charset: 'utf8mb4' });
	try {
		// Database baru (belum ada tabel) dipaksa memakai collation yang benar sebelum tabel dibuat
		const [rows] = await conn.query<mysql.RowDataPacket[]>(
			'select count(*) as n from information_schema.tables where table_schema = database()'
		);
		if (Number(rows[0].n) === 0)
			await conn.query(`alter database character set utf8mb4 collate ${DB_COLLATION}`);
		await migrate(drizzle(conn), { migrationsFolder: folder });
	} finally {
		await conn.end();
	}
}
