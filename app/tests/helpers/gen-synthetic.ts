/**
 * CLI: isi database MySQL SEMENTARA dengan pesanan sintetis (hanya untuk DB uji, JANGAN produksi).
 *   npx tsx tests/helpers/gen-synthetic.ts <nama_db> [jumlah=5000] [dari=2026-01-01] [sampai=2026-11-14] [--force-append]
 * <nama_db> HARUS berawalan `downshit_t_` (akun uji hanya berhak atas database itu; database aplikasi
 * `downshit` ditolak). Server diambil dari TEST_MYSQL_URL atau DATABASE_URL di .env (lihat tests/setup/mysql.ts).
 * Menolak berjalan bila DB sudah berisi pesanan kecuali --force-append.
 */
import type mysql from 'mysql2/promise';
import { TEST_DB_PREFIX, connect } from '../setup/mysql';
import { generateOrders, seedCatalog, type Catalog } from './synthetic';

const [name, countArg = '5000', from = '2026-01-01', to = '2026-11-14', flag] =
	process.argv.slice(2);
if (!name) {
	console.error(
		'Pemakaian: npx tsx tests/helpers/gen-synthetic.ts <nama_db> [jumlah] [dari] [sampai]'
	);
	process.exit(1);
}
if (!name.startsWith(TEST_DB_PREFIX) || !/^[A-Za-z0-9_]+$/.test(name)) {
	console.error(
		`MENOLAK: nama database harus berawalan ${TEST_DB_PREFIX} (bukan DB asli pengguna).`
	);
	process.exit(1);
}

const db = await connect(name);
try {
	const one = async <T>(sql: string, params: unknown[] = []) =>
		(await db.query<mysql.RowDataPacket[]>(sql, params))[0] as unknown as T[];

	const [{ n: existing }] = await one<{ n: number }>('select count(*) as n from orders');
	if (existing > 0 && flag !== '--force-append') {
		console.error(`DB sudah berisi ${existing} pesanan. Tambahkan --force-append untuk menambah.`);
		process.exit(1);
	}

	// Pakai pembeli & produk yang sudah ada bila ada; kalau tidak buat katalog baru.
	const users = await one<{ id: number; role: string }>('select id, role from users');
	let cat: Catalog;
	const [{ n: prodCount }] = await one<{ n: number }>('select count(*) as n from products');
	if (prodCount >= 5 && users.some((u) => u.role === 'konsumen')) {
		const products = await one<Catalog['products'][number]>(
			'select id, name, price from products order by id limit 5'
		);
		const bundlesRows = await one<{ id: number; name: string; price: number }>(
			'select id, name, price from bundles where deleted_at is null order by id'
		);
		const bundles: Catalog['bundles'] = [];
		for (const b of bundlesRows)
			bundles.push({
				...b,
				parts: await one<{ productId: number; qty: number }>(
					'select product_id as productId, quantity as qty from bundle_items where bundle_id = ?',
					[b.id]
				)
			});
		cat = {
			owner: users.find((u) => u.role === 'owner')!.id,
			admin: users.find((u) => u.role === 'admin')!.id,
			buyers: users.filter((u) => u.role === 'konsumen').map((u) => u.id),
			products,
			bundles
		};
		if (cat.bundles.length === 0) {
			console.error(
				'DB berisi produk tetapi tanpa bundling; buat 1 bundling dulu atau pakai DB kosong.'
			);
			process.exit(1);
		}
	} else {
		cat = await seedCatalog(db);
	}

	const t = Date.now();
	await generateOrders(db, cat, {
		count: Number(countArg),
		fromIso: `${from}T00:00:00.000Z`,
		toIso: `${to}T23:59:59.999Z`
	});
	const [{ n }] = await one<{ n: number }>('select count(*) as n from orders');
	console.log(
		`OK: ${countArg} pesanan ditambahkan dalam ${Date.now() - t} ms; total orders = ${n}`
	);
} finally {
	await db.end();
}
