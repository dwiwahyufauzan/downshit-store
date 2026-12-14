/**
 * Perilaku driver MySQL yang diandalkan seluruh kode (dasar aturan konversi dari SQLite): id baru, jumlah baris
 * terdampak, SUM sebagai angka, kunci baris (FOR UPDATE), rollback + afterCommit, default timestamp, FK cascade,
 * dan pencarian LIKE. Memakai database MySQL sementara milik berkas ini.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({ DATABASE_URL: env.url }));

import { eq, sql } from 'drizzle-orm';
import { afterCommit, closeDb, db, transact } from '#lib/server/db/index';
import { dbErrno } from '#lib/server/db/retry';
import { categories, orders, products, sessions, users } from '#lib/server/db/schema';
import { contains } from '#lib/server/sql';

afterAll(async () => {
	await closeDb();
});

beforeEach(async () => {
	await db.delete(orders);
	await db.delete(products);
	await db.delete(categories);
	await db.delete(users);
});

const mkUser = async (email: string) => {
	const [r] = await db.insert(users).values({ name: 'U', email, passwordHash: 'x' });
	return r.insertId;
};
const mkProduct = async (slug: string, stock: number, name = slug) => {
	const [r] = await db.insert(products).values({ name, slug, price: 1000, stock });
	return r.insertId;
};

describe('hasil tulis', () => {
	it('insert mengembalikan insertId; update/delete mengembalikan affectedRows (baris cocok, bukan berubah)', async () => {
		const id = await mkProduct('a', 5);
		expect(id).toBeGreaterThan(0);
		const [same] = await db.update(products).set({ stock: 5 }).where(eq(products.id, id));
		expect(same.affectedRows).toBe(1); // nilai sama pun terhitung (setara `changes` SQLite)
		const [none] = await db
			.update(products)
			.set({ stock: 1 })
			.where(eq(products.id, id + 99));
		expect(none.affectedRows).toBe(0);
		const [del] = await db.delete(products).where(eq(products.id, id));
		expect(del.affectedRows).toBe(1);
	});

	it('banyak baris: insertId = id pertama', async () => {
		const [r] = await db.insert(products).values([
			{ name: 'x', slug: 'x', price: 1, stock: 1 },
			{ name: 'y', slug: 'y', price: 1, stock: 1 }
		]);
		expect(r.affectedRows).toBe(2);
		const rows = await db.select({ id: products.id }).from(products).orderBy(products.id);
		expect(rows[0].id).toBe(r.insertId);
	});
});

describe('tipe hasil', () => {
	it('SUM/AVG/COUNT berupa number, boolean berupa boolean, timestamp ISO-UTC', async () => {
		await mkProduct('p1', 3);
		await mkProduct('p2', 4);
		const [row] = await db
			.select({
				total: sql<number>`coalesce(sum(${products.stock}), 0)`,
				avg: sql<number>`avg(${products.stock})`,
				n: sql<number>`count(*)`
			})
			.from(products);
		expect(row).toEqual({ total: 7, avg: 3.5, n: 2 });
		const [p] = await db.select().from(products).limit(1);
		expect(p.isActive).toBe(true);
		expect(p.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
	});

	it('DEFAULT di DDL (insert SQL mentah) berformat sama dengan ISO dari aplikasi', async () => {
		await db.execute(sql`insert into categories (name, slug) values ('K', 'k')`);
		const [c] = await db.select().from(categories);
		expect(c.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
		expect(Math.abs(Date.parse(c.createdAt) - Date.now())).toBeLessThan(60_000);
	});

	it('bigint epoch-ms tidak meluap', async () => {
		const { rateHits } = await import('#lib/server/db/schema');
		const at = Date.now();
		await db.insert(rateHits).values({ key: 'k', at });
		const [h] = await db.select().from(rateHits).where(eq(rateHits.key, 'k'));
		expect(h.at).toBe(at);
		await db.delete(rateHits);
	});
});

describe('constraint', () => {
	it('unik: errno 1062 terbaca lewat dbErrno; kode voucher/email dibandingkan persis (peka huruf besar-kecil)', async () => {
		await mkUser('a@x.id');
		await expect(mkUser('a@x.id')).rejects.toSatisfy((e) => dbErrno(e) === 1062);
		await expect(mkUser('A@x.id')).resolves.toBeGreaterThan(0);
	});

	it('FK: hapus pengguna menghapus sesinya (cascade); FK ke pengguna yang tidak ada ditolak (1452)', async () => {
		const uid = await mkUser('s@x.id');
		await db
			.insert(sessions)
			.values({ id: 's1', userId: uid, expiresAt: '2999-01-01T00:00:00.000Z' });
		await db.delete(users).where(eq(users.id, uid));
		expect(await db.select().from(sessions)).toHaveLength(0);

		await expect(
			db.insert(sessions).values({ id: 's2', userId: 99999, expiresAt: 'x' })
		).rejects.toSatisfy((e) => dbErrno(e) === 1452);
	});
});

describe('transact', () => {
	it('FOR UPDATE: dua pembeli serentak untuk stok 1 → tepat satu yang berhasil', async () => {
		const pid = await mkProduct('langka', 1);
		const buy = () =>
			transact(async (tx) => {
				const [p] = await tx
					.select({ stock: products.stock })
					.from(products)
					.where(eq(products.id, pid))
					.for('update');
				if (p.stock < 1) return false;
				await new Promise((r) => setTimeout(r, 50)); // beri kesempatan transaksi lain menyela
				await tx
					.update(products)
					.set({ stock: p.stock - 1 })
					.where(eq(products.id, pid));
				return true;
			});
		const results = await Promise.all([buy(), buy(), buy()]);
		expect(results.filter(Boolean)).toHaveLength(1);
		const [p] = await db.select().from(products).where(eq(products.id, pid));
		expect(p.stock).toBe(0);
	});

	it('error di callback → rollback semua dan afterCommit dibuang; sukses → afterCommit jalan setelah commit', async () => {
		const ran: string[] = [];
		await expect(
			transact(async (tx) => {
				await tx.insert(categories).values({ name: 'Batal', slug: 'batal' });
				afterCommit(tx, () => void ran.push('rollback'));
				throw new Error('gagal');
			})
		).rejects.toThrow('gagal');
		expect(await db.select().from(categories).where(eq(categories.slug, 'batal'))).toHaveLength(0);

		await transact(async (tx) => {
			await tx.insert(categories).values({ name: 'Ok', slug: 'ok' });
			afterCommit(tx, () => void ran.push('commit'));
		});
		await vi.waitFor(() => expect(ran).toEqual(['commit']));
	});

	it('deadlock (1213) diulang otomatis dan callback dijalankan ulang dari awal', async () => {
		const a = await mkProduct('da', 10);
		const b = await mkProduct('db', 10);
		let attempts = 0;
		const lock = (first: number, second: number) =>
			transact(async (tx) => {
				attempts++;
				await tx.select().from(products).where(eq(products.id, first)).for('update');
				await new Promise((r) => setTimeout(r, 100));
				await tx.select().from(products).where(eq(products.id, second)).for('update');
				return true;
			});
		const res = await Promise.all([lock(a, b), lock(b, a)]);
		expect(res).toEqual([true, true]);
		expect(attempts).toBeGreaterThanOrEqual(3); // 2 awal + minimal 1 ulang karena salah satu jadi korban deadlock
	});
});

describe('contains() (LIKE literal, tak peka huruf/aksen)', () => {
	it('mencocokkan tanpa peduli huruf besar-kecil/aksen; % dan _ dianggap literal', async () => {
		await mkProduct('a1', 1, 'Kaos Polos');
		await mkProduct('a2', 1, 'Diskon 50% Café');
		await mkProduct('a3', 1, 'a_b');
		const find = async (q: string) =>
			(await db.select({ s: products.slug }).from(products).where(contains(products.name, q))).map(
				(r) => r.s
			);
		expect(await find('KAOS')).toEqual(['a1']);
		expect(await find('cafe')).toEqual(['a2']);
		expect(await find('50%')).toEqual(['a2']);
		expect(await find('%')).toEqual(['a2']); // bukan "cocokkan semua"
		expect(await find('a_b')).toEqual(['a3']);
		expect(await find('a-b')).toEqual([]);
	});
});
