/**
 * Uji skrip deploy (MySQL): backup.sh (+ offsite.sh dengan rclone/curl PALSU, tanpa jaringan), restore.sh, restore-test.sh.
 * Memakai MySQL asli: setiap tes membuat database sementara `downshit_t_<pid>_*` (tests/setup/mysql.ts), mengisinya,
 * mencadangkan dengan mysqldump, lalu memulihkan ke database sementara LAIN dan membandingkan isinya. Database
 * aplikasi (`downshit`) tidak pernah disentuh: DATABASE_URL skrip selalu menunjuk database sementara.
 * Dilewati bila mysql/mysqldump tidak ada (PATH atau MYSQL_BIN_DIR) atau server MySQL tidak terjangkau.
 */
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	truncateSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type mysql from 'mysql2/promise';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DB_PREFIX, cloneTestDb, connect, createDbFromDdl, dbUrl } from '../../setup/mysql';

// Tiap tes menjalankan beberapa proses mysql/mysqldump (spawnSync): lebih lama dari batas bawaan 5 dtk
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SCRIPTS = path.resolve('deploy/scripts');
const BIN_DIR = process.env.MYSQL_BIN_DIR ?? '';
const hasBin = (name: string) =>
	spawnSync(BIN_DIR ? path.join(BIN_DIR, name) : name, ['--version']).status === 0;
const owner = process.env.TEST_DB_OWNER;

async function serverUp() {
	try {
		await (await connect()).end();
		return true;
	} catch {
		return false;
	}
}
const canRun = hasBin('mysql') && hasBin('mysqldump') && Boolean(owner) && (await serverUp());

const FAKE_RCLONE = `#!/usr/bin/env bash
cmd=$1; shift
echo "rclone $cmd $*" >> "$FAKE_LOG"
size() { stat -c%s "$1" 2>/dev/null || stat -f%z "$1"; }
dest() { echo "$FAKE_REMOTE/\${1#fake:}"; }
case $cmd in
  copyto)
    [ -n "\${FAKE_FAIL_UPLOAD:-}" ] && { echo "boom" >&2; exit 1; }
    mkdir -p "$(dirname "$(dest "$2")")"
    cp "$1" "$(dest "$2")"
    [ -n "\${FAKE_TRUNCATE:-}" ] && head -c 10 "$1" > "$(dest "$2")"
    ;;
  lsf)
    p=$(dest "\${@: -1}")
    [ -f "$p" ] && echo "$(basename "$p");$(size "$p")"
    ;;
  delete) ;;
esac
exit 0
`;
const FAKE_CURL = `#!/usr/bin/env bash
echo "curl $*" >> "$FAKE_LOG"
exit 0
`;

let dir: string;
let env: Record<string, string>;
let srcUrl: string;
let srcDb: string;
const made: string[] = []; // database sementara buatan tes ini (dihapus di afterEach)

const dbNameOf = (url: string) => new URL(url).pathname.slice(1);

/** Jalankan SQL pada database tes (koneksi sekali pakai). */
async function sql<T = mysql.RowDataPacket>(db: string, q: string, params: unknown[] = []) {
	const conn = await connect(db);
	try {
		return (await conn.query(q, params))[0] as T[];
	} finally {
		await conn.end();
	}
}

/** Database tes baru (skema aplikasi kosong, atau tanpa tabel sama sekali bila `empty`). */
async function newDb(empty = false) {
	if (empty) {
		const name = `${TEST_DB_PREFIX}${owner}_bk${Math.random().toString(36).slice(2, 8)}`;
		await createDbFromDdl(name, []);
		made.push(name);
		return dbUrl(name);
	}
	const url = await cloneTestDb();
	made.push(dbNameOf(url));
	return url;
}

/** Isi database sumber dengan data yang mencakup UTF-8 (aksen, emoji) dan relasi FK. */
async function seed(db: string) {
	const conn = await connect(db);
	try {
		await conn.query(
			`insert into users (name, email, password_hash, role) values
			 ('Budi Santoso', 'budi@uji.local', 'x', 'konsumen'), ('Owner Uji', 'owner@uji.local', 'x', 'owner')`
		);
		await conn.query(
			`insert into products (name, slug, price, stock) values
			 ('Kaos Café Hitam ☕', 'kaos-cafe', 100000, 10), ('Topi 日本語 😀', 'topi-jp', 50000, 5), ('Hoodie', 'hoodie', 250000, 1)`
		);
		const [[u]] = (await conn.query('select id from users order by id limit 1')) as unknown as [
			{ id: number }[]
		];
		const rows: unknown[][] = [];
		for (let i = 0; i < 400; i++)
			rows.push([
				`DWN-${i}`,
				u.id,
				'selesai',
				1000 + i,
				15000,
				16000 + i,
				'Penerima Ünïcode',
				'0812',
				Math.random().toString(36).repeat(6)
			]);
		await conn.query(
			`insert into orders (code, user_id, status, subtotal, shipping_cost, total, recipient_name, recipient_phone, shipping_address) values ?`,
			[rows]
		);
		await conn.query(`insert into settings (\`key\`, value) values ('toko.nama', 'Downshit ✔')`);
		await conn.query(
			`insert into activity_logs (action, description) values ('uji', 'baris log "berkutip" \\ dan \`backtick\`')`
		);
	} finally {
		await conn.end();
	}
}

/** Seluruh isi (tiap tabel terurut) + DDL, untuk membandingkan dua database. */
async function snapshot(db: string) {
	const tables = (
		await sql<{ n: string }>(
			db,
			`select table_name as n from information_schema.tables where table_schema = ? and table_type = 'BASE TABLE' order by 1`,
			[db]
		)
	).map((r) => r.n);
	const out: Record<string, { ddl: string; rows: unknown[] }> = {};
	for (const t of tables) {
		const cols = (
			await sql<{ c: string }>(
				db,
				`select column_name as c from information_schema.columns where table_schema = ? and table_name = ? order by ordinal_position`,
				[db, t]
			)
		).map((r) => `\`${r.c}\``);
		const [ddl] = await sql<{ 'Create Table': string }>(db, `show create table \`${t}\``);
		out[t] = {
			ddl: ddl['Create Table'],
			rows: await sql(db, `select * from \`${t}\` order by ${cols.join(', ')}`)
		};
	}
	return out;
}

const dbExists = async (name: string) =>
	(
		await sql<{ n: number }>(
			'',
			'select count(*) as n from information_schema.schemata where schema_name = ?',
			[name]
		)
	)[0].n === 1;

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'dws-backup-'));
	for (const d of ['bin', 'uploads/products', 'backups', 'remote'])
		mkdirSync(path.join(dir, d), { recursive: true });
	for (const [n, body] of [
		['rclone', FAKE_RCLONE],
		['curl', FAKE_CURL]
	]) {
		writeFileSync(path.join(dir, 'bin', n), body);
		chmodSync(path.join(dir, 'bin', n), 0o755);
	}
	writeFileSync(path.join(dir, 'uploads/products/a.webp'), 'gambar');
	writeFileSync(path.join(dir, 'log.txt'), '');

	if (canRun) {
		srcUrl = await newDb();
		srcDb = dbNameOf(srcUrl);
		await seed(srcDb);
	}
	env = {
		PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
		...(BIN_DIR ? { MYSQL_BIN_DIR: BIN_DIR } : {}),
		DOWNSHIT_BASE: dir,
		ENV_FILE: path.join(dir, 'tidak-ada.env'),
		DATABASE_URL: srcUrl,
		UPLOAD_DIR: path.join(dir, 'uploads'),
		BACKUP_DIR: path.join(dir, 'backups'),
		FAKE_LOG: path.join(dir, 'log.txt'),
		FAKE_REMOTE: path.join(dir, 'remote')
	};
});

afterEach(async () => {
	rmSync(dir, { recursive: true, force: true });
	// hanya database sementara buatan tes ini (awalan downshit_t_<pid>_), tidak pernah database aplikasi
	for (const name of made.splice(0)) {
		if (!name.startsWith(`${TEST_DB_PREFIX}${owner}_`)) throw new Error(`MENOLAK drop ${name}`);
		await sql('', `drop database if exists \`${name}\``);
	}
});

const script = (name: string, args: string[] = [], extra: Record<string, string> = {}) =>
	spawnSync('bash', [path.join(SCRIPTS, name), ...args], {
		env: { ...env, ...extra },
		encoding: 'utf8'
	});
const run = (extra: Record<string, string> = {}) => script('backup.sh', [], extra);
const log = () => readFileSync(path.join(dir, 'log.txt'), 'utf8');
const local = () => readdirSync(path.join(dir, 'backups')).sort();
const remote = () =>
	existsSync(path.join(dir, 'remote')) ? readdirSync(path.join(dir, 'remote')).sort() : [];
const backupDir = () => path.join(dir, 'backups');
const latest = (re: RegExp) => path.join(backupDir(), local().filter((f) => re.test(f))[0]);

describe.skipIf(!canRun)('backup.sh + offsite.sh (MySQL)', () => {
	it('tanpa OFFSITE_RCLONE_REMOTE: backup lokal dibuat (dump utuh, hak 600) dan ada peringatan "hanya di server ini"', () => {
		const r = run();
		expect(r.status, r.stderr + r.stdout).toBe(0);
		const dbs = local().filter((f) => /^db-.*\.sql\.gz$/.test(f));
		expect(dbs).toHaveLength(1);
		expect(local().filter((f) => /^uploads-.*\.tar\.gz$/.test(f))).toHaveLength(1);
		expect(local().filter((f) => f.startsWith('.'))).toEqual([]); // berkas sementara dibersihkan
		expect(r.stdout).toMatch(/HANYA ada di server ini/);
		expect(log()).not.toMatch(/rclone/);
		expect(statSync(path.join(backupDir(), dbs[0])).mode & 0o777).toBe(0o600);

		// isi arsip: DDL + data (termasuk UTF-8) dan penutup dump
		const dump = spawnSync('gzip', ['-dc', path.join(backupDir(), dbs[0])], {
			encoding: 'utf8',
			maxBuffer: 64 << 20
		}).stdout;
		expect(dump).toContain('CREATE TABLE `orders`');
		expect(dump).toContain('Kaos Café Hitam ☕');
		expect(dump).toContain('Topi 日本語 😀');
		expect(dump).toMatch(/-- Dump completed/);
		// kredensial tidak ikut tertulis di arsip maupun keluaran skrip
		const pw = new URL(srcUrl).password;
		if (pw) {
			expect(dump).not.toContain(pw);
			expect(r.stdout + r.stderr).not.toContain(pw);
		}
	});

	it('dengan offsite: kedua arsip terunggah & terverifikasi ukurannya; retensi remote dipanggil; heartbeat terkirim', () => {
		const r = run({
			OFFSITE_RCLONE_REMOTE: 'fake:bucket/downshit',
			OFFSITE_KEEP_DAYS: '30',
			BACKUP_HEARTBEAT_URL: 'https://hc.example/ping/abc'
		});
		expect(r.status, r.stderr + r.stdout).toBe(0);
		expect(remote()).toEqual(['bucket']); // tujuan palsu: FAKE_REMOTE/bucket/downshit/...
		const uploaded = readdirSync(path.join(dir, 'remote/bucket/downshit')).sort();
		expect(uploaded).toEqual(local());
		expect(r.stdout).toMatch(/offsite OK\s+db-.*\.sql\.gz/);
		expect(r.stdout).toMatch(/offsite OK\s+uploads-/);
		expect(log()).toMatch(
			/rclone delete fake:bucket\/downshit --min-age 30d --include db-\*\.sql\.gz --include db-\*\.sqlite\.gz --include uploads-\*\.tar\.gz/
		);
		expect(log()).toMatch(/curl .*https:\/\/hc\.example\/ping\/abc/);
	});

	it('unggahan gagal: skrip gagal (non-nol), backup lokal TETAP ada, heartbeat TIDAK dikirim', () => {
		const r = run({
			OFFSITE_RCLONE_REMOTE: 'fake:bucket',
			FAKE_FAIL_UPLOAD: '1',
			BACKUP_HEARTBEAT_URL: 'https://hc.example/ping/abc'
		});
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/gagal mengunggah/);
		expect(local().length).toBeGreaterThanOrEqual(2);
		expect(log()).not.toMatch(/curl/);
	});

	it('berkas di tujuan terpotong (ukuran beda) → verifikasi GAGAL, non-nol, tanpa heartbeat', () => {
		const r = run({
			OFFSITE_RCLONE_REMOTE: 'fake:bucket',
			FAKE_TRUNCATE: '1',
			BACKUP_HEARTBEAT_URL: 'https://hc.example/ping/abc'
		});
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/verifikasi GAGAL/);
		expect(local().length).toBeGreaterThanOrEqual(2);
		expect(log()).not.toMatch(/curl/);
	});

	it('database tidak ada / kredensial salah: gagal, tanpa arsip setengah jadi, tanpa berkas opsi sementara', () => {
		const url = new URL(srcUrl);
		url.pathname = `/${TEST_DB_PREFIX}${owner}_tidak_ada`;
		const r = run({ DATABASE_URL: url.toString() });
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/tidak ditemukan|BACKUP GAGAL/);
		expect(local()).toEqual([]);

		const bad = new URL(srcUrl);
		bad.password = 'salah-total';
		const r2 = run({ DATABASE_URL: bad.toString() });
		expect(r2.status).not.toBe(0);
		expect(local()).toEqual([]);
	});

	it('retensi: arsip db/uploads/pre-restore lebih tua dari KEEP_DAYS dihapus, yang baru tetap', () => {
		const old = [
			'db-20200101-000000.sql.gz',
			'uploads-20200101-000000.tar.gz',
			'pre-restore-20200101-000000.sql.gz'
		];
		for (const f of old) {
			writeFileSync(path.join(backupDir(), f), 'x');
			utimesSync(path.join(backupDir(), f), new Date('2020-01-01'), new Date('2020-01-01'));
		}
		const r = run({ KEEP_DAYS: '14' });
		expect(r.status, r.stderr + r.stdout).toBe(0);
		expect(local().filter((f) => old.includes(f))).toEqual([]);
		expect(local()).toHaveLength(2);
	});
});

describe('offsite.sh', () => {
	it('menolak dijalankan tanpa tujuan atau tanpa arsip; sintaks bash valid', () => {
		const a = spawnSync('bash', [path.join(SCRIPTS, 'offsite.sh'), 'x'], {
			env: { ...process.env, ENV_FILE: '/tidak/ada', OFFSITE_RCLONE_REMOTE: '' },
			encoding: 'utf8'
		});
		expect(a.status).not.toBe(0);
		expect(a.stderr).toMatch(/OFFSITE_RCLONE_REMOTE kosong/);
		const b = spawnSync('bash', [path.join(SCRIPTS, 'offsite.sh')], {
			env: { ...process.env, ENV_FILE: '/tidak/ada', OFFSITE_RCLONE_REMOTE: 'fake:x' },
			encoding: 'utf8'
		});
		expect(b.status).not.toBe(0);
		expect(b.stderr).toMatch(/pemakaian/);
		for (const f of ['offsite', 'backup', 'restore', 'restore-test', '_common'])
			expect(spawnSync('bash', ['-n', path.join(SCRIPTS, `${f}.sh`)]).status, f).toBe(0);
	});
});

describe.skipIf(!canRun)('restore.sh (MySQL)', () => {
	it('backup → restore ke database BARU (kosong, tanpa tabel): isi, DDL, kolasi & uploads identik', async () => {
		expect(run().status).toBe(0);
		const target = await newDb(true);
		const tgtDb = dbNameOf(target);

		rmSync(path.join(dir, 'uploads'), { recursive: true });
		const r = script('restore.sh', [latest(/^db-/), latest(/^uploads-/), '--yes'], {
			DATABASE_URL: target
		});
		expect(r.status, r.stderr + r.stdout).toBe(0);
		expect(r.stdout).toMatch(/RESTORE SELESAI/);
		expect(r.stdout).toMatch(/^orders\s+400$/m);
		expect(readFileSync(path.join(dir, 'uploads/products/a.webp'), 'utf8')).toBe('gambar');

		expect(await snapshot(tgtDb)).toEqual(await snapshot(srcDb));
		// semua tabel berkolasi aplikasi
		const bad = await sql<{ n: number }>(
			'',
			`select count(*) n from information_schema.tables where table_schema = ? and table_collation <> 'utf8mb4_0900_as_cs'`,
			[tgtDb]
		);
		expect(bad[0].n).toBe(0);
		// FK ikut pulih: pesanan tidak boleh menunjuk user yang tidak ada
		await expect(sql(tgtDb, 'delete from users')).rejects.toThrow(/foreign key/i);
	});

	it('restore menimpa database BERISI: data lama hilang, kondisi lama diamankan di pre-restore-*.sql.gz', async () => {
		expect(run().status).toBe(0);
		const target = await newDb(); // skema penuh + data berbeda
		const tgtDb = dbNameOf(target);
		await sql(
			tgtDb,
			`insert into users (name, email, password_hash) values ('Lama', 'lama@uji.local', 'x')`
		);
		await sql(tgtDb, `insert into settings (\`key\`, value) values ('hanya.di.lama', '1')`);

		const r = script('restore.sh', [latest(/^db-/), '--yes'], { DATABASE_URL: target });
		expect(r.status, r.stderr + r.stdout).toBe(0);
		expect(await snapshot(tgtDb)).toEqual(await snapshot(srcDb));
		expect(await sql(tgtDb, `select 1 from users where email = 'lama@uji.local'`)).toEqual([]);

		const pre = local().filter((f) => /^pre-restore-.*\.sql\.gz$/.test(f));
		expect(pre).toHaveLength(1);
		const dump = spawnSync('gzip', ['-dc', path.join(backupDir(), pre[0])], {
			encoding: 'utf8',
			maxBuffer: 64 << 20
		}).stdout;
		expect(dump).toContain('lama@uji.local'); // kondisi sebelum restore tersimpan
		expect(dump).toContain('hanya.di.lama');
	});

	it('tanpa --yes: menolak dan database tujuan tidak berubah', async () => {
		expect(run().status).toBe(0);
		const target = await newDb();
		const tgtDb = dbNameOf(target);
		await sql(tgtDb, `insert into settings (\`key\`, value) values ('aman', '1')`);
		const r = script('restore.sh', [latest(/^db-/)], { DATABASE_URL: target });
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/--yes/);
		expect(await sql(tgtDb, `select value from settings where \`key\` = 'aman'`)).toHaveLength(1);
	});

	it('arsip rusak/terpotong/bukan dump Downshit: ditolak SEBELUM menyentuh database tujuan', async () => {
		expect(run().status).toBe(0);
		const good = latest(/^db-/);
		const target = await newDb();
		const tgtDb = dbNameOf(target);
		await sql(tgtDb, `insert into settings (\`key\`, value) values ('aman', '1')`);

		const truncated = path.join(dir, 'terpotong.sql.gz');
		writeFileSync(truncated, readFileSync(good));
		truncateSync(truncated, Math.floor(statSync(good).size / 2));
		const notDump = path.join(dir, 'bukan-dump.sql.gz');
		spawnSync('bash', ['-c', `echo "select 1;" | gzip > "${notDump}"`]);
		for (const f of [truncated, notDump, path.join(dir, 'tidak-ada.sql.gz')]) {
			const r = script('restore.sh', [f, '--yes'], { DATABASE_URL: target });
			expect(r.status, f).not.toBe(0);
		}
		expect(await sql(tgtDb, `select value from settings where \`key\` = 'aman'`)).toHaveLength(1);
		expect(local().filter((f) => f.startsWith('pre-restore'))).toEqual([]);
	});
});

describe.skipIf(!canRun)('restore-test.sh (MySQL)', () => {
	it('memulihkan backup terbaru ke database sementara, membandingkan jumlah baris, lalu menghapusnya', async () => {
		expect(run().status).toBe(0);
		const before = await sql<{ schema_name: string }>(
			'',
			'select schema_name from information_schema.schemata where schema_name like ?',
			[`${srcDb}\\_t\\_restore\\_%`]
		);
		expect(before).toEqual([]);

		const r = script('restore-test.sh');
		expect(r.status, r.stderr + r.stdout).toBe(0);
		expect(r.stdout).toMatch(/UJI RESTORE LULUS/);
		expect(r.stdout).toMatch(/^orders\s+400\s+400\s+OK$/m);
		expect(r.stdout).toMatch(/^users\s+2\s+2\s+OK$/m);
		expect(r.stdout).toMatch(/tabel bukan utf8mb4_0900_as_cs: 0/);
		expect(r.stdout).toContain('Kaos Café Hitam ☕'); // sampel UTF-8 terbaca utuh
		expect(r.stdout).toMatch(/arsip uploads terbuka/);

		// database sementara dihapus, database sumber utuh
		const after = await sql<{ schema_name: string }>(
			'',
			'select schema_name from information_schema.schemata where schema_name like ?',
			[`${srcDb}\\_t\\_restore\\_%`]
		);
		expect(after).toEqual([]);
		expect(await dbExists(srcDb)).toBe(true);
		expect((await sql<{ n: number }>(srcDb, 'select count(*) n from orders'))[0].n).toBe(400);
	});

	it('data berubah sejak backup → GAGAL (BEDA); ALLOW_DIFF=1 meloloskan', async () => {
		expect(run().status).toBe(0);
		await sql(srcDb, `insert into settings (\`key\`, value) values ('baru', '1')`);
		await sql(srcDb, `delete from orders limit 5`);
		const r = script('restore-test.sh');
		expect(r.status).not.toBe(0);
		expect(r.stdout).toMatch(/^orders\s+395\s+400\s+BEDA$/m);
		expect(r.stdout).toMatch(/UJI RESTORE GAGAL/);
		const ok = script('restore-test.sh', [], { ALLOW_DIFF: '1' });
		expect(ok.status, ok.stdout + ok.stderr).toBe(0);
		expect(ok.stdout).toMatch(/UJI RESTORE LULUS/);
	});

	it('menolak memakai database aplikasi sebagai database sementara, dan nama sementara yang sudah ada', async () => {
		expect(run().status).toBe(0);
		const same = script('restore-test.sh', [], { RESTORE_TEST_DB: srcDb });
		expect(same.status).not.toBe(0);
		expect(same.stderr).toMatch(/tidak boleh sama/);
		expect(await dbExists(srcDb)).toBe(true);
		expect((await sql<{ n: number }>(srcDb, 'select count(*) n from orders'))[0].n).toBe(400);

		const existing = await newDb(true);
		const r = script('restore-test.sh', [], { RESTORE_TEST_DB: dbNameOf(existing) });
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/sudah ada/);
		expect(await dbExists(dbNameOf(existing))).toBe(true); // tidak ikut terhapus oleh trap
	});

	it('tanpa arsip di BACKUP_DIR: gagal dengan pesan jelas', () => {
		const r = script('restore-test.sh');
		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(/tidak ada arsip/);
	});
});
