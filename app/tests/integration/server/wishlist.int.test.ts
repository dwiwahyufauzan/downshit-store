/**
 * Favorit (wishlist): toggle, batas, produk nonaktif, kepemilikan, dan route terkait.
 * Memakai database MySQL sementara milik berkas ini sendiri (tests/setup/mysql.ts).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.url,
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: './tests/.tmp-uploads-wishlist',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import { eq, inArray } from 'drizzle-orm';
import { isRedirect } from '@sveltejs/kit';
import { closeDb, db } from '#lib/server/db';
import { products, users, wishlists } from '#lib/server/db/schema';
import {
	MAX_WISHLIST,
	isWishlisted,
	listWishlist,
	removeFromWishlist,
	toggleWishlist
} from '#lib/server/wishlist';
import { resetRateLimits } from '#lib/server/rate-limit';
import * as produkDetail from '../../../src/routes/produk/[slug]/+page.server';
import * as favorit from '../../../src/routes/favorit/+page.server';

let aId: number; // konsumen A
let bId: number; // konsumen B
let adminId: number;
let kaosId: number;
let topiId: number;
let matiId: number; // nonaktif

function assertTestDb() {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK reset: bukan DB tes sementara');
}

beforeEach(async () => {
	assertTestDb();
	await resetRateLimits();
	await db.delete(wishlists);
	await db.delete(products);
	await db.delete(users);
	const mkUser = async (name: string, role: 'konsumen' | 'admin', email: string) =>
		(await db.insert(users).values({ name, email, passwordHash: 'x', role }))[0].insertId;
	aId = await mkUser('A', 'konsumen', 'a@x.id');
	bId = await mkUser('B', 'konsumen', 'b@x.id');
	adminId = await mkUser('Admin', 'admin', 'adm@x.id');
	const mk = async (
		name: string,
		slug: string,
		extra: Partial<typeof products.$inferInsert> = {}
	) =>
		(await db.insert(products).values({ name, slug, price: 100_000, stock: 5, ...extra }))[0]
			.insertId;
	kaosId = await mk('Kaos', 'kaos');
	topiId = await mk('Topi', 'topi');
	matiId = await mk('Mati', 'mati', { isActive: false });
});

afterAll(async () => {
	assertTestDb();
	await closeDb();
});

const countOf = async (uid: number) =>
	(await db.select().from(wishlists).where(eq(wishlists.userId, uid))).length;

describe('toggleWishlist', () => {
	it('menyimpan lalu menghapus (toggle), satu baris per pengguna+produk', async () => {
		expect(await toggleWishlist(aId, kaosId)).toEqual({ ok: true, saved: true });
		expect(await isWishlisted(aId, kaosId)).toBe(true);
		expect(await countOf(aId)).toBe(1);

		expect(await toggleWishlist(aId, kaosId)).toEqual({ ok: true, saved: false });
		expect(await isWishlisted(aId, kaosId)).toBe(false);
		expect(await countOf(aId)).toBe(0);
	});

	it('favorit tiap pengguna terpisah', async () => {
		await toggleWishlist(aId, kaosId);
		expect(await isWishlisted(bId, kaosId)).toBe(false);
		await toggleWishlist(bId, kaosId);
		await toggleWishlist(bId, kaosId); // B menghapus miliknya
		expect(await isWishlisted(aId, kaosId)).toBe(true); // milik A tidak terpengaruh
	});

	it('produk nonaktif / terhapus / tidak ada tidak bisa ditambahkan', async () => {
		expect(await toggleWishlist(aId, matiId)).toMatchObject({ ok: false, reason: 'not_found' });
		await db
			.update(products)
			.set({ deletedAt: '2026-01-01T00:00:00.000Z' })
			.where(eq(products.id, topiId));
		expect(await toggleWishlist(aId, topiId)).toMatchObject({ ok: false, reason: 'not_found' });
		expect(await toggleWishlist(aId, 99_999)).toMatchObject({ ok: false, reason: 'not_found' });
		expect(await countOf(aId)).toBe(0);
	});

	it('produk yang kemudian dinonaktifkan masih bisa dihapus dari daftar', async () => {
		await toggleWishlist(aId, kaosId);
		await db.update(products).set({ isActive: false }).where(eq(products.id, kaosId));
		expect(await toggleWishlist(aId, kaosId)).toEqual({ ok: true, saved: false });
		expect(await countOf(aId)).toBe(0);
	});

	it(`batas ${MAX_WISHLIST} favorit per pengguna`, async () => {
		const rows = Array.from({ length: MAX_WISHLIST }, (_, i) => ({
			name: `P${i}`,
			slug: `p-${i}`,
			price: 1000,
			stock: 1
		}));
		await db.insert(products).values(rows);
		const ids = await db
			.select({ id: products.id })
			.from(products)
			.where(
				inArray(
					products.slug,
					rows.map((r) => r.slug)
				)
			)
			.orderBy(products.id);
		await db.insert(wishlists).values(ids.map((r) => ({ userId: aId, productId: r.id })));

		expect(await toggleWishlist(aId, kaosId)).toMatchObject({ ok: false, reason: 'limit' });
		expect(await countOf(aId)).toBe(MAX_WISHLIST);
		// menghapus tetap bisa saat penuh
		expect(await toggleWishlist(aId, ids[0].id)).toEqual({ ok: true, saved: false });
	});

	it('toggle serentak produk yang sama: satu baris per pengguna+produk, hasil akhir konsisten', async () => {
		const res = await Promise.all(Array.from({ length: 7 }, () => toggleWishlist(aId, kaosId)));
		expect(res.every((r) => r.ok)).toBe(true);
		// 7 toggle berurutan efektif: simpan, hapus, … simpan (4 simpan, 3 hapus) → tersisa tepat satu baris
		expect(res.filter((r) => r.ok && r.saved)).toHaveLength(4);
		expect(await countOf(aId)).toBe(1);
		expect(await isWishlisted(aId, kaosId)).toBe(true);
	});

	it('menambah serentak saat tersisa 1 slot: batas MAX_WISHLIST tidak terlampaui', async () => {
		const rows = Array.from({ length: MAX_WISHLIST + 4 }, (_, i) => ({
			name: `Q${i}`,
			slug: `q-${i}`,
			price: 1000,
			stock: 1
		}));
		await db.insert(products).values(rows);
		const ids = (
			await db
				.select({ id: products.id })
				.from(products)
				.where(
					inArray(
						products.slug,
						rows.map((r) => r.slug)
					)
				)
				.orderBy(products.id)
		).map((r) => r.id);
		await db
			.insert(wishlists)
			.values(ids.slice(0, MAX_WISHLIST - 1).map((productId) => ({ userId: aId, productId })));

		const res = await Promise.all(ids.slice(MAX_WISHLIST - 1).map((id) => toggleWishlist(aId, id)));
		expect(res.filter((r) => r.ok)).toHaveLength(1);
		expect(res.filter((r) => !r.ok && r.reason === 'limit')).toHaveLength(4);
		expect(await countOf(aId)).toBe(MAX_WISHLIST);
	});
});

describe('listWishlist & removeFromWishlist', () => {
	it('terbaru disimpan tampil dulu; produk nonaktif/terhapus tidak tampil', async () => {
		await db.insert(wishlists).values([
			{ userId: aId, productId: kaosId, createdAt: '2026-11-01T00:00:00.000Z' },
			{ userId: aId, productId: topiId, createdAt: '2026-11-02T00:00:00.000Z' },
			{ userId: aId, productId: matiId, createdAt: '2026-11-03T00:00:00.000Z' } // nonaktif
		]);
		expect((await listWishlist(aId)).map((p) => p.name)).toEqual(['Topi', 'Kaos']);
		expect(await listWishlist(bId)).toEqual([]);
	});

	it('removeFromWishlist hanya menghapus milik pengguna itu', async () => {
		await toggleWishlist(aId, kaosId);
		await toggleWishlist(bId, kaosId);
		expect(await removeFromWishlist(aId, kaosId)).toBe(true);
		expect(await removeFromWishlist(aId, kaosId)).toBe(false);
		expect(await isWishlisted(bId, kaosId)).toBe(true);
	});

	it('terhapus otomatis bersama produk dan bersama pengguna (cascade)', async () => {
		await toggleWishlist(aId, kaosId);
		await toggleWishlist(aId, topiId);
		await toggleWishlist(bId, topiId);
		await db.delete(products).where(eq(products.id, kaosId));
		expect(await countOf(aId)).toBe(1);
		await db.delete(users).where(eq(users.id, aId));
		expect(await countOf(aId)).toBe(0);
		expect(await countOf(bId)).toBe(1);
	});
});

const U = (id: number, role: 'konsumen' | 'admin' = 'konsumen') =>
	({
		user: { id, role, name: 'x', email: 'x@x.id', mustChangePassword: false },
		sessionId: 's'
	}) as never;
const GUEST = { user: null, sessionId: null } as never;
const post = (qs: string, fields: Record<string, string> = {}) => {
	const fd = new FormData();
	for (const [k, v] of Object.entries(fields)) fd.set(k, v);
	return new Request(`http://x/produk/kaos${qs}`, { method: 'POST', body: fd });
};

describe('route: aksi ?/favorit di halaman produk', () => {
	const act = (locals: never, slug = 'kaos') =>
		produkDetail.actions.favorit({
			locals,
			params: { slug },
			url: new URL(`http://x/produk/${slug}`),
			request: post('')
		} as never) as Promise<{
			success?: boolean;
			message?: string;
			toastAction?: unknown;
			status?: number;
			data?: { message: string };
		}>;

	it('konsumen: simpan (dengan tautan "Lihat favorit") lalu hapus', async () => {
		const r1 = await act(U(aId));
		expect(r1).toMatchObject({
			success: true,
			message: 'Disimpan ke favorit.',
			toastAction: { href: '/favorit', label: 'Lihat favorit' }
		});
		expect(await isWishlisted(aId, kaosId)).toBe(true);

		const r2 = await act(U(aId));
		expect(r2).toMatchObject({ success: true, message: 'Dihapus dari favorit.' });
		expect(r2.toastAction).toBeUndefined();
		expect(await isWishlisted(aId, kaosId)).toBe(false);
	});

	it('tanpa login diarahkan ke login; admin ditolak 403; slug tak ada 404; produk nonaktif ditolak', async () => {
		await expect(act(GUEST)).rejects.toSatisfy((e) => isRedirect(e));
		expect(await act(U(adminId, 'admin'))).toMatchObject({ status: 403 });
		await expect(act(U(aId), 'tidak-ada')).rejects.toMatchObject({ status: 404 });
		expect(await act(U(aId), 'mati')).toMatchObject({ status: 404 });
		expect(await countOf(aId)).toBe(0);
	});

	it('dibatasi 30 kali per menit per pengguna', async () => {
		for (let i = 0; i < 30; i++) await act(U(aId));
		expect(await act(U(aId))).toMatchObject({ status: 429 });
	});

	it('load detail: isWishlisted hanya untuk konsumen yang menyimpannya', async () => {
		await toggleWishlist(aId, kaosId);
		const load = async (locals: never) =>
			(await produkDetail.load({
				params: { slug: 'kaos' },
				locals,
				url: new URL('http://x/produk/kaos')
			} as never)) as unknown as { isWishlisted: boolean };
		expect((await load(U(aId))).isWishlisted).toBe(true);
		expect((await load(U(bId))).isWishlisted).toBe(false);
		expect((await load(GUEST)).isWishlisted).toBe(false);
		expect((await load(U(adminId, 'admin'))).isWishlisted).toBe(false);
	});
});

describe('route: /favorit', () => {
	it('load: hanya konsumen; berisi favorit miliknya saja', async () => {
		await toggleWishlist(aId, kaosId);
		await toggleWishlist(bId, topiId);
		const r = (await favorit.load({ locals: U(aId) } as never)) as { items: { name: string }[] };
		expect(r.items.map((i) => i.name)).toEqual(['Kaos']);

		await expect(favorit.load({ locals: GUEST } as never)).rejects.toSatisfy((e) => isRedirect(e));
		await expect(favorit.load({ locals: U(adminId, 'admin') } as never)).rejects.toMatchObject({
			status: 403
		});
	});

	it('aksi hapus: menghapus milik sendiri; productId milik pengguna lain tidak berpengaruh; input rusak 400', async () => {
		await toggleWishlist(aId, kaosId);
		await toggleWishlist(bId, kaosId);
		const hapus = (uid: number, productId: string) =>
			favorit.actions.hapus({
				locals: U(uid),
				request: post('', { productId })
			} as never) as Promise<{ success?: boolean; status?: number }>;

		expect(await hapus(aId, String(kaosId))).toMatchObject({ success: true });
		expect(await isWishlisted(aId, kaosId)).toBe(false);
		expect(await isWishlisted(bId, kaosId)).toBe(true); // milik B utuh

		for (const bad of ['', 'abc', '-1', '1.5', '0']) {
			expect(await hapus(bId, bad)).toMatchObject({ status: 400 });
		}
		expect(await isWishlisted(bId, kaosId)).toBe(true);
	});
});
