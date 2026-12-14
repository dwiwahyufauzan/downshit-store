import { describe, expect, it } from 'vitest';
import { MySqlDialect, mysqlTable, text } from 'drizzle-orm/mysql-core';
import { MAX_PRICE_FILTER, contains, escapeLike, pageParam, priceParam } from '#lib/server/sql';

const u = (qs: string) => new URL(`http://x/produk${qs}`);

describe('priceParam', () => {
	it('bilangan bulat tidak negatif', () => {
		expect(priceParam(u('?min=0'), 'min')).toBe(0);
		expect(priceParam(u('?min=150000'), 'min')).toBe(150_000);
		expect(priceParam(u('?max= 75000 '), 'max')).toBe(75_000);
	});

	it('kosong / tidak ada / bukan angka bulat / negatif / berlebihan → null', () => {
		for (const qs of [
			'',
			'?min=',
			'?min=abc',
			'?min=-1',
			'?min=1.5',
			'?min=1e5',
			'?min=%2B5',
			'?min=0x10'
		]) {
			expect(priceParam(u(qs), 'min'), qs).toBeNull();
		}
		expect(priceParam(u(`?min=${MAX_PRICE_FILTER}`), 'min')).toBe(MAX_PRICE_FILTER);
		expect(priceParam(u(`?min=${MAX_PRICE_FILTER + 1}`), 'min')).toBeNull();
		expect(priceParam(u('?min=99999999999'), 'min')).toBeNull(); // > 10 digit
	});
});

describe('helper sql lain', () => {
	it('escapeLike & pageParam tetap berperilaku seperti semula', () => {
		expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
		expect(pageParam(u('?page=3'))).toBe(3);
		expect(pageParam(u('?page=-4'))).toBe(1);
		expect(pageParam(u('?page=abc'))).toBe(1);
		expect(pageParam(u('?page=999999999'))).toBe(100_000);
	});
});

describe('contains (LIKE literal untuk MySQL)', () => {
	// Dialek MySQL tanpa koneksi: yang diuji adalah SQL + parameter yang dihasilkan helper.
	// Perilaku sebenarnya di server (kolasi, ESCAPE) diuji di sql.int.test.ts.
	const t = mysqlTable('t', { name: text('name') });
	const dialect = new MySqlDialect();
	const render = (q: string) => dialect.sqlToQuery(contains(t.name, q));

	it('memaksa kolasi _ai_ci pada kolom lalu LIKE dengan satu parameter terikat', () => {
		const { sql, params } = render('kaos');
		expect(sql).toBe('`t`.`name` COLLATE utf8mb4_0900_ai_ci LIKE ?');
		expect(params).toEqual(['%kaos%']);
	});

	it('wildcard LIKE (% _) dan backslash dalam masukan di-escape; masukan tidak masuk ke teks SQL', () => {
		expect(render('50%').params).toEqual(['%50\\%%']);
		expect(render('a_b').params).toEqual(['%a\\_b%']);
		expect(render('\\').params).toEqual(['%\\\\%']);
		const evil = render("'; DROP TABLE products; --");
		expect(evil.sql).not.toMatch(/DROP/);
		expect(evil.params).toEqual(["%'; DROP TABLE products; --%"]);
	});
});
