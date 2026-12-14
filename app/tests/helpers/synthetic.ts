/**
 * Pembuat data sintetis untuk menguji laporan owner (angka vs SQL manual) dan performa.
 * Murni mysql2 (tanpa modul aplikasi) sehingga dapat dipakai oleh vitest maupun CLI
 * (`npx tsx tests/helpers/gen-synthetic.ts <nama_db_sementara> <jumlah>`). Semua fungsi async.
 *
 * Semua timestamp ISO-8601 UTC ('2026-11-14T04:16:11.123Z'), sama dengan yang ditulis aplikasi.
 */
import type mysql from 'mysql2/promise';

/** Koneksi tunggal atau pool mysql2 (generateOrders memakai satu koneksi dari pool untuk satu transaksi). */
export type Db = mysql.Pool | mysql.Connection;

const exec = async (db: Db, sql: string, params: unknown[] = []) =>
	((await (db as mysql.Connection).query(sql, params))[0] as mysql.ResultSetHeader).insertId;

export type OrderStatus =
	'menunggu_pembayaran' | 'menunggu_konfirmasi' | 'diproses' | 'dikirim' | 'selesai' | 'dibatalkan';

export type SynthItem =
	| { kind: 'product'; productId: number; qty: number }
	| { kind: 'bundle'; bundleId: number; qty: number };

export type SynthOrder = {
	userId: number;
	status: OrderStatus;
	createdAt: string; // ISO UTC
	shipping?: number;
	items: SynthItem[];
	code?: string;
};

export type Catalog = {
	owner: number;
	admin: number;
	buyers: number[];
	/** id => harga */
	products: { id: number; name: string; price: number }[];
	bundles: {
		id: number;
		name: string;
		price: number;
		parts: { productId: number; qty: number }[];
	}[];
};

const PRICE: Record<string, number> = {};

/** Pembangkit acak deterministik (mulberry32) agar uji dapat diulang. */
export function rng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Isi katalog minimal (3 pembeli, owner, admin, 5 produk, 2 paket) pada DB kosong. */
export async function seedCatalog(db: Db, buyerNames?: string[]): Promise<Catalog> {
	const insUser = (name: string, email: string, role: string) =>
		exec(db, `insert into users (name, email, password_hash, role) values (?, ?, 'x', ?)`, [
			name,
			email,
			role
		]);
	const owner = await insUser('Owner Uji', 'owner@uji.local', 'owner');
	const admin = await insUser('Admin Uji', 'admin@uji.local', 'admin');
	const names = buyerNames ?? ['Budi Santoso', 'Siti Aminah', 'Citra Dewi'];
	const buyers: number[] = [];
	for (const [i, n] of names.entries())
		buyers.push(await insUser(n, `pembeli${i + 1}@uji.local`, 'konsumen'));

	const specs: [string, number][] = [
		['Kaos Downshit Hitam', 100_000],
		['Topi Downshit', 50_000],
		['Hoodie Downshit', 250_000],
		['Totebag Downshit', 35_000],
		['Sticker Pack', 15_000]
	];
	const products: Catalog['products'] = [];
	for (const [name, price] of specs) {
		const id = await exec(
			db,
			`insert into products (name, slug, price, stock, is_bundleable) values (?, ?, ?, ?, 1)`,
			[name, name.toLowerCase().replace(/\W+/g, '-'), price, 1000]
		);
		PRICE[id] = price;
		products.push({ id, name, price });
	}

	const bdefs: [string, number, [number, number][]][] = [
		[
			'Paket Hemat Kaos + Topi',
			130_000,
			[
				[0, 1],
				[1, 1]
			]
		],
		[
			'Paket Streetwear Lengkap',
			340_000,
			[
				[0, 1],
				[2, 1],
				[3, 2]
			]
		]
	];
	const bundles: Catalog['bundles'] = [];
	for (const [name, price, parts] of bdefs) {
		const id = await exec(
			db,
			`insert into bundles (name, slug, price, stock) values (?, ?, ?, 1000)`,
			[name, name.toLowerCase().replace(/\W+/g, '-'), price]
		);
		const resolved = parts.map(([pi, qty]) => ({ productId: products[pi].id, qty }));
		for (const p of resolved)
			await exec(
				db,
				`insert into bundle_items (bundle_id, product_id, quantity) values (?, ?, ?)`,
				[id, p.productId, p.qty]
			);
		bundles.push({ id, name, price, parts: resolved });
	}

	return { owner, admin, buyers, products, bundles };
}

type OrderRows = {
	order: unknown[];
	/** per baris item: kolom (tanpa order_id) + komponen paketnya (product_id, quantity) */
	items: { cols: unknown[]; comps: [number, number][] }[];
};

/** Susun baris tabel untuk satu pesanan (tanpa id; id diisi oleh pemanggil). */
function buildOrder(
	cat: Catalog,
	o: SynthOrder,
	code: string
): OrderRows & { subtotal: number; total: number } {
	const shipping = o.shipping ?? 15_000;
	let subtotal = 0;
	const items = o.items.map((it) => {
		if (it.kind === 'product') {
			const p = cat.products.find((x) => x.id === it.productId)!;
			subtotal += p.price * it.qty;
			return {
				cols: ['product', it.productId, null, p.name, p.price, it.qty, p.price * it.qty],
				comps: [] as [number, number][]
			};
		}
		const b = cat.bundles.find((x) => x.id === it.bundleId)!;
		subtotal += b.price * it.qty;
		return {
			cols: ['bundle', null, it.bundleId, b.name, b.price, it.qty, b.price * it.qty],
			comps: b.parts.map((part) => [part.productId, part.qty * it.qty] as [number, number])
		};
	});
	return {
		order: [
			code,
			o.userId,
			o.status,
			subtotal,
			shipping,
			subtotal + shipping,
			o.createdAt,
			o.createdAt
		],
		items,
		subtotal,
		total: subtotal + shipping
	};
}

const ORDER_COLS = `code, user_id, status, subtotal, shipping_cost, total, recipient_name,
	recipient_phone, shipping_address, created_at, updated_at`;
const orderValues = (r: unknown[]): unknown[] => [
	...r.slice(0, 6),
	'Penerima Uji',
	'081234567890',
	'Jl. Uji No. 1',
	r[6],
	r[7]
];
const ITEM_COLS =
	'order_id, item_type, product_id, bundle_id, item_name, unit_price, quantity, subtotal';

const makeCode = (o: SynthOrder, n: number) =>
	o.code ??
	`DWN-${o.createdAt.slice(2, 10).replace(/-/g, '')}-${n.toString(36).toUpperCase().padStart(5, '0')}`;

/** Sisipkan satu pesanan lengkap (orders, order_items, order_item_components). */
export function makeOrderInserter(db: Db, cat: Catalog) {
	let seq = 0;

	return async (o: SynthOrder) => {
		const code = makeCode(o, ++seq);
		const r = buildOrder(cat, o, code);
		const orderId = await exec(
			db,
			`insert into orders (${ORDER_COLS}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			orderValues(r.order)
		);
		for (const it of r.items) {
			const itemId = await exec(
				db,
				`insert into order_items (${ITEM_COLS}) values (?, ?, ?, ?, ?, ?, ?, ?)`,
				[orderId, ...it.cols]
			);
			for (const [productId, quantity] of it.comps)
				await exec(
					db,
					`insert into order_item_components (order_item_id, product_id, quantity) values (?, ?, ?)`,
					[itemId, productId, quantity]
				);
		}
		return { orderId, code, subtotal: r.subtotal, total: r.total };
	};
}

/**
 * Hasilkan `count` pesanan acak tersebar antara `fromIso` dan `toIso` (UTC), dengan campuran status
 * dan jam acak (termasuk 00:00-07:00 WIB = 17:00-24:00 UTC hari sebelumnya).
 * Seluruhnya dalam satu transaksi pada satu koneksi (jauh lebih cepat daripada autocommit per baris).
 */
export async function generateOrders(
	db: Db,
	cat: Catalog,
	opts: { count: number; fromIso: string; toIso: string; seed?: number }
) {
	const rand = rng(opts.seed ?? 42);
	const t0 = Date.parse(opts.fromIso);
	const t1 = Date.parse(opts.toIso);
	const statuses: [OrderStatus, number][] = [
		['selesai', 0.45],
		['dikirim', 0.1],
		['diproses', 0.1],
		['menunggu_konfirmasi', 0.1],
		['menunggu_pembayaran', 0.1],
		['dibatalkan', 0.15]
	];
	const pickStatus = () => {
		let r = rand();
		for (const [s, w] of statuses) {
			if ((r -= w) < 0) return s;
		}
		return 'selesai' as OrderStatus;
	};
	const specs: SynthOrder[] = [];
	for (let i = 0; i < opts.count; i++) {
		const items: SynthItem[] = [];
		const lines = 1 + Math.floor(rand() * 3);
		for (let k = 0; k < lines; k++) {
			const qty = 1 + Math.floor(rand() * 3);
			if (rand() < 0.3) {
				items.push({
					kind: 'bundle',
					bundleId: cat.bundles[Math.floor(rand() * cat.bundles.length)].id,
					qty
				});
			} else {
				items.push({
					kind: 'product',
					productId: cat.products[Math.floor(rand() * cat.products.length)].id,
					qty
				});
			}
		}
		specs.push({
			userId: cat.buyers[Math.floor(rand() * cat.buyers.length)],
			status: pickStatus(),
			createdAt: new Date(t0 + Math.floor(rand() * (t1 - t0))).toISOString(),
			shipping: rand() < 0.1 ? 0 : 15_000,
			items
		});
	}

	// Sisip massal (multi-row INSERT) dengan id eksplisit pada satu koneksi & transaksi: ribuan pesanan dalam
	// hitungan detik. Id dilanjutkan dari id terbesar yang ada (DB uji sementara, tanpa penulis lain).
	const pooled = 'getConnection' in db ? await db.getConnection() : null;
	const c: mysql.Connection | mysql.PoolConnection = pooled ?? (db as mysql.Connection);
	const maxId = async (table: string) =>
		Number(
			((await c.query(`select coalesce(max(id),0) m from ${table}`))[0] as { m: number }[])[0].m
		);
	const bulk = async (table: string, cols: string, rows: unknown[][]) => {
		for (let i = 0; i < rows.length; i += 500)
			await c.query(`insert into ${table} (${cols}) values ?`, [rows.slice(i, i + 500)]);
	};
	try {
		await c.beginTransaction();
		let orderId = await maxId('orders');
		let itemId = await maxId('order_items');
		const orderRows: unknown[][] = [];
		const itemRows: unknown[][] = [];
		const compRows: unknown[][] = [];
		for (const [i, o] of specs.entries()) {
			const r = buildOrder(cat, o, makeCode(o, i + 1));
			orderId++;
			orderRows.push([orderId, ...orderValues(r.order)]);
			for (const it of r.items) {
				itemId++;
				itemRows.push([itemId, orderId, ...it.cols]);
				for (const [productId, quantity] of it.comps) compRows.push([itemId, productId, quantity]);
			}
		}
		await bulk('orders', `id, ${ORDER_COLS}`, orderRows);
		await bulk('order_items', `id, ${ITEM_COLS}`, itemRows);
		await bulk('order_item_components', 'order_item_id, product_id, quantity', compRows);
		await c.commit();
	} catch (e) {
		await c.rollback();
		throw e;
	} finally {
		pooled?.release();
	}
}
