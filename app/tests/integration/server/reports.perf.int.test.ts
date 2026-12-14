/**
 * NF-06 (respons) untuk laporan owner: 5000 pesanan sintetis, laporan 1 bulan & 366 hari harus
 * < 2 detik dan kueri filter tanggal harus memakai indeks (bukan scan penuh). Database MySQL sementara
 * milik berkas ini sendiri (tests/setup/mysql.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
	const { cloneTestDb } = await import('../../setup/mysql');
	return { url: await cloneTestDb() };
});

vi.mock('$app/env/private', () => ({
	DATABASE_URL: env.url,
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: './tests/.tmp-uploads-perf',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));

import mysql from 'mysql2/promise';
import { closeDb } from '#lib/server/db';
import {
	bundleComponentUnits,
	bundleVsSingle,
	dailyRevenue,
	fillDays,
	itemsSold,
	salesList,
	salesSummary,
	topItems
} from '#lib/server/reports';
import { wibEnd, wibStart } from '#lib/server/time';
import { generateOrders, seedCatalog } from '../../helpers/synthetic';

let raw: mysql.Pool;

beforeAll(async () => {
	if (!/\/downshit_t_/.test(env.url)) throw new Error('MENOLAK: bukan DB tes sementara');
	raw = mysql.createPool({
		uri: env.url,
		charset: 'utf8mb4',
		timezone: 'Z',
		decimalNumbers: true,
		connectionLimit: 3
	});
	const cat = await seedCatalog(raw);
	await generateOrders(raw, cat, {
		count: 5000,
		fromIso: '2026-01-01T00:00:00.000Z',
		toIso: '2026-11-14T23:59:59.999Z',
		seed: 2026
	});
	// statistik indeks diperbarui seperti halnya MySQL produksi (autoupdate) agar rencana kueri representatif
	await raw.query('analyze table orders, order_items, order_item_components');
});

afterAll(async () => {
	await raw?.end();
	await closeDb();
});

const ms = async (fn: () => Promise<unknown>) => {
	const t = performance.now();
	await fn();
	return performance.now() - t;
};

/** Semua kueri yang dipakai halaman laporan untuk satu rentang */
const allReports = async (dari: string, sampai: string) => {
	const from = wibStart(dari);
	const to = wibEnd(sampai);
	return Promise.all([
		salesSummary(from, to),
		itemsSold(from, to),
		dailyRevenue(from, to),
		topItems(from, to, 10),
		bundleVsSingle(from, to),
		bundleComponentUnits(from, to),
		salesList(from, to, 'semua', { page: 1, perPage: 20 })
	]);
};

describe('performa laporan dengan 5000 pesanan (NF-06)', () => {
	it('data sintetis terbentuk', async () => {
		const [rows] = await raw.query<mysql.RowDataPacket[]>('select count(*) n from orders');
		expect(rows[0].n).toBe(5000);
	});

	it('laporan 1 bulan < 2 dtk', async () => {
		await allReports('2026-10-01', '2026-10-31'); // pemanasan
		const t = await ms(() => allReports('2026-10-01', '2026-10-31'));
		console.info(`[perf] laporan 1 bulan (5000 pesanan): ${t.toFixed(0)} ms`);
		expect(t).toBeLessThan(2000);
	});

	it('laporan 366 hari penuh < 2 dtk', async () => {
		const t = await ms(() => allReports('2026-01-01', '2026-12-31'));
		console.info(`[perf] laporan 12 bulan (5000 pesanan): ${t.toFixed(0)} ms`);
		expect(t).toBeLessThan(2000);
	});

	it('ekspor CSV semua baris (tanpa paginasi) < 2 dtk', async () => {
		const t = await ms(() => salesList(wibStart('2026-01-01'), wibEnd('2026-12-31')));
		console.info(`[perf] salesList penuh: ${t.toFixed(0)} ms`);
		expect(t).toBeLessThan(2000);
	});

	it('grafik 366 hari tetap terisi nol', async () => {
		const rows = await dailyRevenue(wibStart('2026-01-01'), wibEnd('2026-12-31'));
		expect(fillDays(rows, '2026-01-01', '2026-12-31')).toHaveLength(365);
	});

	it('filter tanggal memakai indeks (EXPLAIN)', async () => {
		const [plan] = await raw.query<mysql.RowDataPacket[]>(
			`explain select sum(subtotal) from orders
			 where status in ('diproses','dikirim','selesai') and created_at >= ? and created_at <= ?`,
			['2026-10-01T00:00:00.000Z', '2026-10-31T23:59:59.999Z']
		);
		const text = plan
			.map((p) => `${p.table}: type=${p.type} key=${p.key} rows=${p.rows}`)
			.join(' | ');
		console.info(`[perf] rencana kueri: ${text}`);
		const orders = plan.find((p) => p.table === 'orders')!;
		expect(orders.key).toMatch(/^idx_orders_(created|status)$/);
		expect(orders.type).not.toBe('ALL'); // bukan pemindaian tabel penuh
	});
});
