import { existsSync, readFileSync, rmSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { DB_NAME, PID_FILE, mysqlServerUrl } from './env';

/** Hapus database sementara E2E (E2E_KEEP_DB=1 mempertahankannya untuk diperiksa). */
export async function dropE2eDatabase() {
	if (process.env.E2E_KEEP_DB === '1') {
		console.log(`[e2e] database ${DB_NAME} dipertahankan (E2E_KEEP_DB=1)`);
		return;
	}
	const conn = await mysql.createConnection({ uri: mysqlServerUrl(), charset: 'utf8mb4' });
	try {
		await conn.query(`drop database if exists \`${DB_NAME}\``);
	} finally {
		await conn.end();
	}
}

/** SIGTERM, lalu SIGKILL bila server belum berhenti dalam 5 dtk (pool MySQL yang terbuka menahan proses hidup). */
export async function stopServer() {
	if (!existsSync(PID_FILE)) return;
	const pid = Number(readFileSync(PID_FILE, 'utf8'));
	rmSync(PID_FILE, { force: true });
	try {
		process.kill(pid, 'SIGTERM');
		for (let i = 0; i < 25; i++) {
			await new Promise((r) => setTimeout(r, 200));
			process.kill(pid, 0); // melempar galat bila proses sudah tidak ada
		}
		process.kill(pid, 'SIGKILL');
	} catch {
		/* sudah berhenti */
	}
}

export default async function globalTeardown() {
	await stopServer();
	// server sudah dihentikan (koneksinya putus) sebelum database dihapus; log tetap ada untuk pemeriksaan
	await dropE2eDatabase();
}
