/**
 * SRS-NF-003 (basis data terstruktur) + jalur instal produksi (MySQL):
 *  - skema hasil MIGRASI berversi (./drizzle, dipakai deploy.sh & `npm run db:migrate`) HARUS identik dengan
 *    skema hasil `drizzle-kit push` dari schema.ts: tabel, kolom, tipe, default, kolasi, indeks, FK.
 *  - migrasi di database kosong (default server: utf8mb4_0900_ai_ci) memaksa kolasi aplikasi (as_cs) & aman diulang.
 *  - database yang dibuat lewat `push` (tanpa tabel pencatat migrasi) ditolak dengan galat jelas, tabelnya utuh.
 *  - 33 tabel aplikasi, FK konsisten.
 * Tidak memakai modul db aplikasi; memakai template hasil migrasi dari tests/setup/global-setup.ts dan database
 * sementara (`downshit_t_<pid>_sch_*`) buatan berkas ini, yang dihapus lagi di akhir.
 */
import { execFileSync } from 'node:child_process';
import mysql from 'mysql2/promise';
import { afterAll, describe, expect, it } from 'vitest';
import { TEST_DB_PREFIX, connect, createDbFromDdl, dbUrl, dropDatabases } from '../../setup/mysql';
import { DB_COLLATION } from '#lib/server/db/migrator';

const owner = process.env.TEST_DB_OWNER;
const template = owner ? `${TEST_DB_PREFIX}${owner}_tpl` : undefined;
const suffix = Math.random().toString(36).slice(2, 8);
const tmpName = (kind: string) => {
	if (!owner) throw new Error('TEST_DB_OWNER tidak ada (tests/setup/global-setup.ts belum jalan)');
	return `${TEST_DB_PREFIX}${owner}_sch_${kind}_${suffix}`;
};

const APP_TABLES = [
	'activity_logs',
	'bundle_items',
	'bundles',
	'cart_items',
	'carts',
	'categories',
	'login_attempts',
	'order_item_components',
	'order_items',
	'orders',
	'password_resets',
	'payment_simulations',
	'payments',
	'product_images',
	'product_promos',
	'product_sales',
	'product_sizes',
	'products',
	'purchase_items',
	'purchases',
	'rate_hits',
	'review_images',
	'reviews',
	'sessions',
	'settings',
	'shipments',
	'stock_movements',
	'stock_subscriptions',
	'users',
	'voucher_redemptions',
	'voucher_rules',
	'vouchers',
	'wishlists'
];

type Row = Record<string, unknown>;

async function describeDb(database: string) {
	const conn = await connect();
	try {
		const all = async (sql: string) => {
			const [rows] = await conn.query<mysql.RowDataPacket[]>(sql, [database]);
			return rows as Row[];
		};
		const tables = await all(
			`select table_name as name, table_collation as collation, engine as engine from information_schema.tables
			 where table_schema = ? and table_type = 'BASE TABLE' and table_name <> '__drizzle_migrations'
			 order by table_name`
		);
		const columns = await all(
			`select table_name as t, column_name as name, column_type as type, is_nullable as nullable,
			        column_default as dflt, extra as extra, character_set_name as charset, collation_name as collation
			 from information_schema.columns where table_schema = ? and table_name <> '__drizzle_migrations'
			 order by table_name, column_name`
		);
		const indexes = await all(
			`select table_name as t, index_name as name, non_unique as nonUnique, seq_in_index as seq,
			        column_name as col, sub_part as subPart
			 from information_schema.statistics where table_schema = ? and table_name <> '__drizzle_migrations'
			 order by table_name, index_name, seq_in_index`
		);
		const fks = await all(
			`select k.table_name as t, k.constraint_name as name, k.column_name as col, k.ordinal_position as pos,
			        k.referenced_table_name as refTable, k.referenced_column_name as refCol,
			        r.delete_rule as onDelete, r.update_rule as onUpdate
			 from information_schema.key_column_usage k
			 join information_schema.referential_constraints r
			   on r.constraint_schema = k.table_schema and r.constraint_name = k.constraint_name and r.table_name = k.table_name
			 where k.table_schema = ? and k.table_name <> '__drizzle_migrations'
			 order by k.table_name, k.constraint_name, k.ordinal_position`
		);
		// urutan kolom tidak berarti; dikelompokkan per tabel agar selisih mudah dibaca
		const byTable = (rows: Row[]) => {
			const out: Record<string, Row[]> = {};
			for (const { t, ...rest } of rows) (out[t as string] ??= []).push(rest);
			return out;
		};
		return {
			tables: tables.map((t) => t.name as string),
			detail: {
				tables,
				columns: byTable(columns),
				indexes: byTable(indexes),
				fks: byTable(fks)
			}
		};
	} finally {
		await conn.end();
	}
}

/** `npm run db:migrate` (scripts/migrate.ts) terhadap database tertentu; mengembalikan status + keluaran. */
function migrate(database: string) {
	try {
		const out = execFileSync('npx', ['tsx', 'scripts/migrate.ts'], {
			env: { ...process.env, DATABASE_URL: dbUrl(database) },
			encoding: 'utf8',
			stdio: 'pipe'
		});
		return { status: 0, out };
	} catch (e) {
		const err = e as { status: number; stdout: string; stderr: string };
		return { status: err.status, out: err.stdout + err.stderr };
	}
}

/** `drizzle-kit push` dari schema.ts ke database tertentu (URL lewat env: drizzle.config.ts membacanya). */
function push(database: string) {
	execFileSync('npx', ['drizzle-kit', 'push', '--force'], {
		env: { ...process.env, DATABASE_URL: dbUrl(database) },
		stdio: 'pipe'
	});
}

async function migrationCount(database: string) {
	const conn = await connect(database);
	try {
		const [rows] = await conn.query<mysql.RowDataPacket[]>(
			'select count(*) as n from __drizzle_migrations'
		);
		return Number(rows[0].n);
	} finally {
		await conn.end();
	}
}

afterAll(async () => {
	if (owner) await dropDatabases(`${TEST_DB_PREFIX}${owner}\\_sch\\_%\\_${suffix}`);
});

describe('skema database (NF-03)', () => {
	it('template (hasil migrasi) tersedia', () => {
		expect(owner, 'tests/setup/global-setup.ts harus menyetel TEST_DB_OWNER').toBeTruthy();
	});

	it('berisi tepat 33 tabel aplikasi, semuanya InnoDB berkolasi aplikasi', async () => {
		const { tables, detail } = await describeDb(template!);
		expect(tables).toEqual(APP_TABLES);
		for (const t of detail.tables) {
			expect(t.engine, String(t.name)).toBe('InnoDB');
			expect(t.collation, String(t.name)).toBe(DB_COLLATION);
		}
	});

	it('migrasi berversi pada DB kosong (instal pertama produksi) == skema hasil `push`', async () => {
		// instal pertama: database baru dengan kolasi bawaan server; migrator HARUS memaksa kolasi aplikasi
		const fresh = tmpName('fresh');
		const pushed = tmpName('push');
		const conn = await connect();
		try {
			await conn.query(`drop database if exists \`${fresh}\``);
			await conn.query(`create database \`${fresh}\` character set utf8mb4`);
		} finally {
			await conn.end();
		}
		await createDbFromDdl(pushed, []);

		const m = migrate(fresh);
		expect(m.status, m.out).toBe(0);
		push(pushed);

		expect(await describeDb(fresh)).toEqual(await describeDb(pushed));
		expect(await migrationCount(fresh)).toBeGreaterThan(0);
	}, 120_000);

	it('menjalankan migrasi dua kali aman (tidak ada yang diterapkan ulang)', async () => {
		const name = tmpName('twice');
		await createDbFromDdl(name, []);
		expect(migrate(name).status).toBe(0);
		const n1 = await migrationCount(name);
		expect(n1).toBeGreaterThan(0);
		const before = await describeDb(name);
		const again = migrate(name);
		expect(again.status, again.out).toBe(0);
		expect(await migrationCount(name)).toBe(n1);
		expect(await describeDb(name)).toEqual(before);
	}, 60_000);

	it('database hasil `push` (tanpa tabel pencatat migrasi) ditolak migrasi dengan galat jelas; tabel tidak rusak', async () => {
		const name = tmpName('nopush');
		await createDbFromDdl(name, []);
		push(name);
		const before = await describeDb(name);
		const r = migrate(name);
		expect(r.status).not.toBe(0);
		expect(r.out).toMatch(/Migrasi gagal/);
		expect(r.out).toMatch(/already exists/i);
		expect(await describeDb(name)).toEqual(before);
	}, 120_000);

	it('semua kunci asing merujuk tabel & kolom yang ada, dengan aturan hapus eksplisit', async () => {
		const { tables, detail } = await describeDb(template!);
		const cols = detail.columns;
		let n = 0;
		for (const [t, fks] of Object.entries(detail.fks)) {
			for (const fk of fks) {
				n++;
				expect(tables, `${t}.${fk.col} -> ${fk.refTable}`).toContain(fk.refTable);
				expect((cols[fk.refTable as string] ?? []).map((c) => c.name)).toContain(fk.refCol);
				expect(['CASCADE', 'RESTRICT', 'SET NULL'], `${t}.${fk.col}`).toContain(fk.onDelete);
			}
		}
		expect(n).toBeGreaterThan(20);
	});

	it('indeks yang dipakai laporan owner ada (idx_orders_created, idx_orders_status, idx_oi_order)', async () => {
		const { detail } = await describeDb(template!);
		const idx = Object.values(detail.indexes)
			.flat()
			.map((i) => i.name);
		expect(idx).toEqual(
			expect.arrayContaining([
				'idx_orders_created',
				'idx_orders_status',
				'idx_oi_order',
				'idx_oic_item',
				'idx_al_created',
				'idx_pay_status'
			])
		);
	});
});
