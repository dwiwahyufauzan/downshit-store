/**
 * Bantuan database MySQL untuk tes: setiap berkas tes integrasi memakai database sementara miliknya sendiri
 * (`downshit_t_<pid>_<acak>`), dibuat dari DDL salinan skema yang dibangun sekali oleh tests/setup/global-setup.ts.
 * Akun MySQL tes harus boleh CREATE/DROP database berawalan `downshit_t_` (lihat docs/PANDUAN-MYSQL.md).
 */
import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { config } from 'dotenv';
import { DB_COLLATION } from '#lib/server/db/migrator';

export const TEST_DB_PREFIX = 'downshit_t_';

/** URL server MySQL tanpa nama database: TEST_MYSQL_URL, atau diturunkan dari DATABASE_URL di .env */
export function serverUrl(): string {
	if (!process.env.TEST_MYSQL_URL) config({ quiet: true });
	const raw = process.env.TEST_MYSQL_URL ?? process.env.DATABASE_URL;
	if (!raw?.startsWith('mysql://'))
		throw new Error(
			'Set TEST_MYSQL_URL atau DATABASE_URL (mysql://user:password@host:3306/...) untuk menjalankan tes'
		);
	const u = new URL(raw);
	u.pathname = '/';
	return u.toString();
}

export const dbUrl = (name: string) => {
	const u = new URL(serverUrl());
	u.pathname = `/${name}`;
	return u.toString();
};

export const connect = (database?: string) =>
	mysql.createConnection({ uri: database ? dbUrl(database) : serverUrl(), charset: 'utf8mb4' });

export async function createDbFromDdl(name: string, ddl: string[]) {
	const conn = await connect();
	try {
		await conn.query(`drop database if exists \`${name}\``);
		await conn.query(`create database \`${name}\` character set utf8mb4 collate ${DB_COLLATION}`);
		await conn.query(`use \`${name}\``);
		await conn.query('set foreign_key_checks = 0');
		for (const stmt of ddl) await conn.query(stmt);
	} finally {
		await conn.end();
	}
}

/** Buat database tes terisolasi (skema kosong) dan kembalikan URL-nya untuk di-mock sebagai DATABASE_URL. */
export async function cloneTestDb(): Promise<string> {
	const file = process.env.TEST_DB_DDL;
	if (!file) throw new Error('TEST_DB_DDL tidak ada (tests/setup/global-setup.ts belum jalan)');
	// PID proses vitest UTAMA (bukan worker) agar teardown/pembersihan sisa tes menemukan database ini
	const owner = process.env.TEST_DB_OWNER ?? process.pid;
	const name = `${TEST_DB_PREFIX}${owner}_${Math.random().toString(36).slice(2, 8)}`;
	await createDbFromDdl(name, JSON.parse(readFileSync(file, 'utf8')) as string[]);
	return dbUrl(name);
}

export async function dropDatabases(like: string) {
	const conn = await connect();
	try {
		const [rows] = await conn.query<mysql.RowDataPacket[]>(
			'select schema_name as n from information_schema.schemata where schema_name like ?',
			[like]
		);
		for (const r of rows) await conn.query(`drop database if exists \`${r.n}\``);
	} finally {
		await conn.end();
	}
}
