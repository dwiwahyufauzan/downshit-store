/**
 * Terapkan migrasi berversi ke database MySQL (./drizzle). Aman dijalankan berulang: hanya migrasi yang
 * belum tercatat yang dijalankan. Database harus sudah ada (CREATE DATABASE ... utf8mb4).
 *   npm run db:migrate
 * Membuat migrasi baru setelah mengubah schema.ts:  npm run db:generate  (lalu commit folder drizzle/)
 */
import 'dotenv/config';
import { migrateDatabase } from '../src/lib/server/db/migrator';

const url = process.env.DATABASE_URL;
if (!url?.startsWith('mysql://')) {
	console.error('✗ DATABASE_URL harus berbentuk mysql://user:password@host:3306/nama_db');
	process.exit(1);
}

try {
	await migrateDatabase(url);
} catch (e) {
	console.error(`✗ Migrasi gagal: ${e instanceof Error ? (e.cause ?? e) : e}`);
	console.error(
		'  Bila pesannya "already exists": database ini dibuat dengan `db:push` dari skema yang lebih baru\n' +
			'  daripada folder drizzle/. Database pengembangan: kosongkan lalu jalankan lagi.\n' +
			'  Database berisi data penting: JANGAN dipaksa, cadangkan dulu dan periksa tabel yang bentrok.'
	);
	process.exit(1);
}
console.log(`✓ ${new URL(url).pathname.slice(1)} sudah di versi migrasi terbaru.`);
