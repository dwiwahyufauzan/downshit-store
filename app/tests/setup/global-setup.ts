import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { migrateDatabase } from '#lib/server/db/migrator';
import { TEST_DB_PREFIX, connect, createDbFromDdl, dbUrl, dropDatabases } from './mysql';

/**
 * Menyiapkan database MySQL tes sebelum tes dijalankan:
 * - template `downshit_t_<pid>_tpl`: skema dari migrasi (./drizzle), tidak pernah ditulis. DDL-nya (SHOW CREATE TABLE)
 *   disimpan di berkas JSON (TEST_DB_DDL) agar berkas tes yang butuh DB terisolasi bisa membuatnya lewat `cloneTestDb()`.
 * - TEST_DB_URL: DB bersama untuk tes integrasi lama (satu database per proses vitest).
 * Semua database `downshit_t_<pid>_*` dihapus di akhir; sisa proses yang sudah mati dibersihkan di awal.
 */
export default async function setup() {
	const pid = process.pid;
	const ddlFile = path.resolve(`tests/.tmp-ddl-${pid}.json`);
	// Dengan beberapa project, globalSetup dipanggil lebih dari sekali: jangan bangun ulang.
	if (process.env.TEST_DB_DDL === ddlFile && existsSync(ddlFile)) return teardown(pid, ddlFile);

	await dropStale();
	const template = `${TEST_DB_PREFIX}${pid}_tpl`;
	await createDbFromDdl(template, []);
	await migrateDatabase(dbUrl(template));

	const conn = await connect(template);
	let ddl: string[];
	try {
		const [tables] = await conn.query<mysql.RowDataPacket[]>(
			'show full tables where table_type = "BASE TABLE"'
		);
		const names = tables.map((r) => Object.values(r)[0] as string);
		ddl = [];
		for (const t of names) {
			const [r] = await conn.query<mysql.RowDataPacket[]>(`show create table \`${t}\``);
			ddl.push(r[0]['Create Table'] as string);
		}
	} finally {
		await conn.end();
	}
	writeFileSync(ddlFile, JSON.stringify(ddl));
	process.env.TEST_DB_DDL = ddlFile;
	process.env.TEST_DB_OWNER = String(pid);

	const shared = `${TEST_DB_PREFIX}${pid}_shared`;
	await createDbFromDdl(shared, ddl);
	process.env.TEST_DB_URL = dbUrl(shared);
	return teardown(pid, ddlFile);
}

function teardown(pid: number, ddlFile: string) {
	return async () => {
		rmSync(ddlFile, { force: true });
		await dropDatabases(`${TEST_DB_PREFIX}${pid}\\_%`);
	};
}

/** Hapus database sisa proses tes yang sudah tidak berjalan (mis. tes dihentikan paksa). */
async function dropStale() {
	const conn = await connect();
	try {
		const [rows] = await conn.query<mysql.RowDataPacket[]>(
			'select schema_name as n from information_schema.schemata where schema_name like ?',
			[`${TEST_DB_PREFIX}%`]
		);
		for (const { n } of rows as { n: string }[]) {
			const owner = Number(n.slice(TEST_DB_PREFIX.length).split('_')[0]);
			if (!Number.isInteger(owner) || owner === process.pid) continue;
			try {
				process.kill(owner, 0); // masih hidup
			} catch {
				await conn.query(`drop database if exists \`${n}\``);
			}
		}
	} finally {
		await conn.end();
	}
}
