/**
 * Salin SELURUH data dari berkas SQLite lama ke database MySQL (skema sudah dibuat lewat `npm run db:migrate`).
 *   npm run db:copy-sqlite -- --sqlite=downshit.db            # tujuan = DATABASE_URL di .env
 *   npm run db:copy-sqlite -- --sqlite=/path/downshit.db --mysql=mysql://user:pw@host:3306/downshit
 *   opsi: --dry-run  hanya periksa (tidak menulis)   --replace  kosongkan tabel tujuan dulu
 *
 * Aman: (1) pemeriksaan awal atas SEMUA data sebelum menulis (tipe, panjang kolom, enum, FK yatim);
 * (2) seluruh penyalinan dalam SATU transaksi — gagal berarti tidak ada yang berubah di MySQL;
 * (3) sesudahnya setiap baris dibaca ulang dari MySQL dan dibandingkan dengan sumbernya; selisih = galat (exit 1).
 * Hentikan aplikasi dulu agar berkas SQLite tidak berubah selama penyalinan. Berkas SQLite hanya dibaca.
 * id asli dipertahankan; penghitung AUTO_INCREMENT dilanjutkan dari urutan SQLite (id lama tidak dipakai ulang).
 */
import 'dotenv/config';
import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import { getTableConfig, MySqlTable } from 'drizzle-orm/mysql-core';
import { is } from 'drizzle-orm';
import * as schema from '../src/lib/server/db/schema';

type Value = string | number | null;
type Row = Value[];
type Col = {
	name: string;
	sqlType: string;
	notNull: boolean;
	pk: boolean;
	auto: boolean;
	enumValues?: string[];
	length?: number;
	isAt: boolean;
};
type Fk = { column: string; refTable: string; refColumn: string };
type Tbl = { name: string; cols: Col[]; fks: Fk[]; copyCols?: Col[] };

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n: string) => process.argv.includes(`--${n}`);
const sqlitePath = arg('sqlite') ?? process.env.SQLITE_PATH ?? 'downshit.db';
const mysqlUrl = arg('mysql') ?? process.env.DATABASE_URL;
const dryRun = flag('dry-run');
const replace = flag('replace');
const BATCH = 500;

const die = (m: string): never => {
	console.error(`✗ ${m}`);
	process.exit(1);
};
if (!mysqlUrl?.startsWith('mysql://'))
	die('Tujuan MySQL tidak ada: set DATABASE_URL atau --mysql=mysql://…');

/* ---------- metadata dari schema.ts (sumber kebenaran struktur MySQL) ---------- */
function loadTables(): Tbl[] {
	const all: Tbl[] = [];
	for (const t of Object.values(schema)) {
		if (!is(t, MySqlTable)) continue;
		const cfg = getTableConfig(t);
		const cols: Col[] = cfg.columns.map((c) => {
			const sqlType = c.getSQLType();
			const len = /^varchar\((\d+)\)/.exec(sqlType)?.[1];
			return {
				name: c.name,
				sqlType,
				notNull: c.notNull,
				pk: c.primary,
				auto: 'autoIncrement' in c && Boolean(c.autoIncrement),
				enumValues: (c as { enumValues?: string[] }).enumValues,
				length: len ? Number(len) : undefined,
				isAt: /_at$/.test(c.name) && sqlType === 'varchar(24)'
			};
		});
		const fks: Fk[] = cfg.foreignKeys.map((fk) => {
			const r = fk.reference();
			return {
				column: r.columns[0].name,
				refTable: getTableConfig(r.foreignTable).name,
				refColumn: r.foreignColumns[0].name
			};
		});
		all.push({ name: cfg.name, cols, fks });
	}
	// urutan induk → anak (topologis) agar FK terpenuhi bila pemeriksaan FK dinyalakan
	const sorted: Tbl[] = [];
	const done = new Set<string>();
	while (sorted.length < all.length) {
		const next = all.filter(
			(t) => !done.has(t.name) && t.fks.every((f) => f.refTable === t.name || done.has(f.refTable))
		);
		if (!next.length) die('Siklus foreign key pada skema: tidak bisa menentukan urutan salin');
		for (const t of next) {
			sorted.push(t);
			done.add(t.name);
		}
	}
	return sorted;
}

/** Data lama bisa berformat 'YYYY-MM-DD HH:MM:SS' (CURRENT_TIMESTAMP SQLite); skema baru mewajibkan ISO-UTC. */
const LEGACY_TS = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d+))?$/;
const toIso = (s: string) => {
	const m = LEGACY_TS.exec(s);
	return m ? `${m[1]}T${m[2]}.${(m[3] ?? '').padEnd(3, '0').slice(0, 3)}Z` : s;
};

const intType = /^(int|bigint|boolean|tinyint|smallint)/;

/* ---------- jalankan ---------- */
const tables = loadTables();
const lite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
const liteTables = new Set(
	(
		lite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]
	).map((r) => r.name)
);
const seqRows = liteTables.has('sqlite_sequence')
	? (lite.prepare('select name, seq from sqlite_sequence').all() as { name: string; seq: number }[])
	: [];
const seq = new Map(seqRows.map((r) => [r.name, r.seq]));

const problems: string[] = [];
const warnings: string[] = [];
const data = new Map<string, Row[]>();
let normalized = 0;

for (const t of tables) {
	if (!liteTables.has(t.name)) {
		problems.push(
			`${t.name}: tabel tidak ada di SQLite (database lama terlalu lama? jalankan aplikasi lama dulu sampai skemanya terbaru)`
		);
		continue;
	}
	const liteCols = new Set(
		(lite.prepare(`pragma table_info("${t.name}")`).all() as { name: string }[]).map((c) => c.name)
	);
	const missing = t.cols.filter((c) => !liteCols.has(c.name));
	for (const c of missing) {
		if (c.notNull && !c.auto)
			warnings.push(`${t.name}.${c.name}: tidak ada di SQLite; MySQL memakai nilai DEFAULT kolom`);
	}
	const copyCols = t.cols.filter((c) => liteCols.has(c.name));
	const extra = [...liteCols].filter((n) => !t.cols.some((c) => c.name === n));
	if (extra.length)
		warnings.push(`${t.name}: kolom hanya di SQLite (diabaikan): ${extra.join(', ')}`);

	const pk = copyCols.find((c) => c.pk)?.name;
	const raw = lite
		.prepare(
			`select ${copyCols.map((c) => `"${c.name}"`).join(', ')} from "${t.name}"${pk ? ` order by "${pk}"` : ''}`
		)
		.raw()
		.all() as Row[];

	const rows: Row[] = [];
	raw.forEach((r, i) => {
		const where = `${t.name} baris #${i + 1}`;
		const out = r.map((v, j) => {
			const c = copyCols[j];
			if (v === null) {
				if (c.notNull) problems.push(`${where}: ${c.name} NULL padahal NOT NULL`);
				return null;
			}
			if (typeof v === 'bigint') return Number(v);
			if (intType.test(c.sqlType)) {
				if (typeof v !== 'number' || !Number.isInteger(v)) {
					problems.push(`${where}: ${c.name} bukan bilangan bulat (${JSON.stringify(v)})`);
				}
				return v;
			}
			if (typeof v !== 'string') {
				problems.push(`${where}: ${c.name} bukan teks (${typeof v})`);
				return String(v);
			}
			let s = v;
			if (c.isAt) {
				const iso = toIso(s);
				if (iso !== s) normalized++;
				s = iso;
			}
			if (c.length && s.length > c.length)
				problems.push(`${where}: ${c.name} panjang ${s.length} > varchar(${c.length})`);
			if (c.enumValues && !c.enumValues.includes(s))
				warnings.push(`${where}: ${c.name}='${s}' di luar enum (${c.enumValues.join('|')})`);
			return s;
		});
		rows.push(out);
	});
	data.set(t.name, rows);
	t.copyCols = copyCols;
}

// FK yatim di sumber (SQLite lama mungkin tanpa penegakan FK)
for (const t of tables) {
	const cols = t.copyCols;
	if (!cols) continue;
	for (const fk of t.fks) {
		const ci = cols.findIndex((c) => c.name === fk.column);
		const parent = tables.find((p) => p.name === fk.refTable);
		const pi = parent?.copyCols?.findIndex((c) => c.name === fk.refColumn) ?? -1;
		if (ci < 0 || !parent || pi < 0) continue;
		const ids = new Set((data.get(parent.name) ?? []).map((r) => r[pi]));
		const orphans = (data.get(t.name) ?? []).filter((r) => r[ci] !== null && !ids.has(r[ci]));
		if (orphans.length)
			problems.push(
				`${t.name}.${fk.column}: ${orphans.length} baris menunjuk ${fk.refTable}.${fk.refColumn} yang tidak ada (mis. ${orphans[0][ci]})`
			);
	}
}

console.log(`Sumber : ${sqlitePath}`);
console.log(`Tujuan : ${new URL(mysqlUrl!).pathname.slice(1)} @ ${new URL(mysqlUrl!).host}`);
if (normalized)
	console.log(`Catatan: ${normalized} nilai waktu format lama dinormalkan ke ISO-UTC`);
for (const w of warnings) console.log(`  ! ${w}`);
if (problems.length) {
	console.error(`\n✗ ${problems.length} masalah data, TIDAK ada yang ditulis:`);
	for (const p of problems.slice(0, 40)) console.error(`  - ${p}`);
	if (problems.length > 40) console.error(`  … dan ${problems.length - 40} lainnya`);
	process.exit(1);
}

const conn = await mysql.createConnection({
	uri: mysqlUrl,
	charset: 'utf8mb4',
	timezone: 'Z',
	decimalNumbers: true
});
await conn.query("set time_zone = '+00:00'");
let failed = false;
try {
	// tujuan harus sudah bermigrasi dan kosong
	const [have] = await conn.query<mysql.RowDataPacket[]>(
		'select table_name as n from information_schema.tables where table_schema = database()'
	);
	const names = new Set(have.map((r) => String(r.n)));
	const absent = tables.filter((t) => !names.has(t.name)).map((t) => t.name);
	if (absent.length)
		die(`Tabel belum ada di MySQL (${absent.join(', ')}): jalankan \`npm run db:migrate\` dulu`);

	const existing: string[] = [];
	for (const t of tables) {
		const [r] = await conn.query<mysql.RowDataPacket[]>(`select count(*) as n from \`${t.name}\``);
		if (Number(r[0].n) > 0) existing.push(`${t.name} (${r[0].n})`);
	}
	if (existing.length && !replace)
		die(
			`Tabel tujuan sudah berisi data: ${existing.join(', ')}.\n  Kosongkan database tujuan, atau jalankan dengan --replace untuk mengosongkannya dulu.`
		);

	if (dryRun) {
		console.log('\n✓ Dry-run: semua data lolos pemeriksaan.');
		for (const t of tables)
			console.log(
				`  ${t.name.padEnd(24)} ${String(data.get(t.name)?.length ?? 0).padStart(7)} baris`
			);
		process.exit(0);
	}

	await conn.query('set foreign_key_checks = 0');
	await conn.beginTransaction();
	try {
		if (replace)
			for (const t of [...tables].reverse()) await conn.query(`delete from \`${t.name}\``);
		for (const t of tables) {
			const cols = t.copyCols!;
			const rows = data.get(t.name)!;
			const list = cols.map((c) => `\`${c.name}\``).join(', ');
			for (let i = 0; i < rows.length; i += BATCH)
				await conn.query(`insert into \`${t.name}\` (${list}) values ?`, [
					rows.slice(i, i + BATCH)
				]);
		}
		await conn.commit();
	} catch (e) {
		await conn.rollback();
		throw e;
	}
	await conn.query('set foreign_key_checks = 1');

	// lanjutkan AUTO_INCREMENT dari urutan SQLite (id yang pernah dipakai lalu dihapus tidak dipakai ulang)
	for (const t of tables) {
		const cols = t.copyCols!;
		const idc = cols.findIndex((c) => c.auto);
		if (idc < 0) continue;
		const max = Math.max(0, ...data.get(t.name)!.map((r) => Number(r[idc])));
		const next = Math.max(max, seq.get(t.name) ?? 0) + 1;
		await conn.query(`alter table \`${t.name}\` auto_increment = ${next}`);
	}

	// verifikasi: baca ulang semua baris dari MySQL dan bandingkan dengan sumber
	console.log('\nTabel                     sumber  mysql  hasil');
	for (const t of tables) {
		const cols = t.copyCols!;
		const src = data.get(t.name)!;
		const pk = cols.find((c) => c.pk)?.name;
		const [back] = await conn.query<mysql.RowDataPacket[]>(
			`select ${cols.map((c) => `\`${c.name}\``).join(', ')} from \`${t.name}\`${pk ? ` order by \`${pk}\`` : ''}`
		);
		let diff = 0;
		let first = '';
		const got = back.map((r) => cols.map((c) => (r[c.name] ?? null) as Value));
		if (got.length !== src.length) diff = Math.abs(got.length - src.length) || 1;
		else
			src.forEach((r, i) => {
				if (JSON.stringify(r) !== JSON.stringify(got[i])) {
					diff++;
					if (!first) first = `baris #${i + 1}: ${JSON.stringify(r)} ≠ ${JSON.stringify(got[i])}`;
				}
			});
		if (diff) failed = true;
		console.log(
			`${t.name.padEnd(24)} ${String(src.length).padStart(7)} ${String(got.length).padStart(6)}  ${diff ? `✗ ${diff} selisih ${first.slice(0, 200)}` : '✓'}`
		);
	}

	// FK terpenuhi di tujuan (menjalankan pemeriksaan sungguhan, bukan hanya di sumber)
	for (const t of tables)
		for (const fk of t.fks) {
			const [r] = await conn.query<mysql.RowDataPacket[]>(
				`select count(*) as n from \`${t.name}\` c left join \`${fk.refTable}\` p on p.\`${fk.refColumn}\` = c.\`${fk.column}\` where c.\`${fk.column}\` is not null and p.\`${fk.refColumn}\` is null`
			);
			if (Number(r[0].n)) {
				failed = true;
				console.error(`  ✗ FK ${t.name}.${fk.column} → ${fk.refTable}: ${r[0].n} baris yatim`);
			}
		}
} finally {
	await conn.end();
	lite.close();
}
if (failed)
	die('Verifikasi GAGAL: data di MySQL tidak identik dengan sumber (periksa selisih di atas).');
console.log('\n✓ Selesai: seluruh data tersalin dan terverifikasi identik.');
