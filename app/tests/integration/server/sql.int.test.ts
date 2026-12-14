/**
 * contains(): LIKE literal di MySQL sungguhan. Kolom aplikasi berkolasi utf8mb4_0900_as_cs (peka huruf besar-kecil
 * & aksen), jadi helper harus memaksa _ai_ci agar pencarian ramah pengguna, dan ESCAPE bawaan MySQL (`\`) harus
 * membuat % dan _ dicari apa adanya. Memakai database MySQL sementara milik berkas ini (tests/setup/mysql.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({ DATABASE_URL: env.url }));

import { eq } from 'drizzle-orm';
import { closeDb, db } from '#lib/server/db';
import { products } from '#lib/server/db/schema';
import { contains } from '#lib/server/sql';

const NAMES = [
	'Diskon 50% Hoodie',
	'Diskon 500 Hoodie',
	'a_b kaos',
	'axb kaos',
	'back\\slash',
	'Kaos Polos',
	'Café Mug'
];

beforeAll(async () => {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK: bukan DB tes sementara');
	await db
		.insert(products)
		.values(NAMES.map((name, i) => ({ name, slug: `p-${i}`, price: 1000, stock: 1 })));
});

afterAll(async () => {
	await closeDb();
});

const find = async (q: string) =>
	(await db.select({ name: products.name }).from(products).where(contains(products.name, q)))
		.map((r) => r.name)
		.sort();

describe('contains (LIKE literal dengan ESCAPE)', () => {
	it('% dan _ dicari apa adanya, bukan wildcard', async () => {
		expect(await find('50%')).toEqual(['Diskon 50% Hoodie']);
		expect(await find('a_b')).toEqual(['a_b kaos']);
		expect(await find('\\')).toEqual(['back\\slash']);
	});

	it('pencarian biasa mencocokkan sebagian kata; tanpa hasil → kosong', async () => {
		expect(await find('hoodie')).toHaveLength(2);
		expect(await find('tidak-ada')).toEqual([]);
	});

	it('tidak peka huruf besar-kecil maupun aksen (kolom aslinya as_cs)', async () => {
		// pembanding: kolom memang peka huruf besar-kecil & aksen
		const exact = await db.select().from(products).where(eq(products.name, 'kaos polos'));
		expect(exact).toEqual([]);
		expect(await find('KAOS POLOS')).toEqual(['Kaos Polos']);
		expect(await find('cafe')).toEqual(['Café Mug']);
		expect(await find('CAFÉ')).toEqual(['Café Mug']);
	});
});
