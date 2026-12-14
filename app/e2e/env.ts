import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));

export const APP_DIR = path.resolve(here, '..');
/** Folder kerja sementara (build, unggahan, log server). Ada di .gitignore. */
export const WORK_DIR = path.join(APP_DIR, '.e2e');
export const PORT = Number(process.env.E2E_PORT ?? 4173);
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const UPLOAD_DIR = path.join(WORK_DIR, 'data', 'uploads');
export const SERVER_LOG = path.join(WORK_DIR, 'server.log');
export const PID_FILE = path.join(WORK_DIR, 'server.pid');
export const BUILD_DIR = path.join(WORK_DIR, 'build');

/**
 * URL server MySQL (tanpa nama database) untuk membuat/menghapus database E2E: E2E_MYSQL_URL, atau diturunkan
 * dari TEST_MYSQL_URL / DATABASE_URL (.env). Akunnya harus boleh CREATE/DROP database berawalan `downshit_e2e_`.
 */
export function mysqlServerUrl(): string {
	if (!process.env.E2E_MYSQL_URL && !process.env.TEST_MYSQL_URL)
		config({ path: path.join(APP_DIR, '.env'), quiet: true });
	const raw = process.env.E2E_MYSQL_URL ?? process.env.TEST_MYSQL_URL ?? process.env.DATABASE_URL;
	if (!raw?.startsWith('mysql://'))
		throw new Error(
			'Set E2E_MYSQL_URL atau DATABASE_URL (mysql://user:password@host:3306/...) untuk menjalankan E2E'
		);
	const u = new URL(raw);
	u.pathname = '/';
	return u.toString();
}

/**
 * Database sementara `downshit_e2e_<pid>`. Nama disimpan di process.env supaya proses worker Playwright
 * (yang memuat ulang berkas ini) memakai nama yang sama dengan global-setup/teardown di proses utama.
 */
export const DB_NAME = (process.env.E2E_DB_NAME ??= `downshit_e2e_${process.pid}`);
export const dbUrl = (name = DB_NAME) => {
	const u = new URL(mysqlServerUrl());
	u.pathname = `/${name}`;
	return u.toString();
};

export const PASSWORD = 'Rahasia-E2E-123';
export const ADMIN = { email: 'admin@downshit.local', password: PASSWORD };
export const CRON_SECRET = 'e2e-secret-'.padEnd(40, 'x');

/** Variabel lingkungan server (meniru produksi, dengan simulator pembayaran & email ke log). */
export const serverEnv = {
	NODE_ENV: 'production',
	HOST: '127.0.0.1',
	PORT: String(PORT),
	ORIGIN,
	DATABASE_URL: dbUrl(),
	UPLOAD_DIR,
	BODY_SIZE_LIMIT: '3M',
	CRON_SECRET,
	PAYMENT_SIMULATOR: 'true',
	PAYMENT_SIMULATOR_ALLOW_PROD: 'true',
	MAIL_PROVIDER: 'log',
	MAIL_FROM: 'Downshit E2E <e2e@example.com>',
	SEED_DEFAULT_PASSWORD: PASSWORD,
	LOG_FORMAT: 'pretty'
};
