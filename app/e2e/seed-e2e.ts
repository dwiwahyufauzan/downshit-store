/**
 * Data khusus E2E di atas seed dasar (scripts/seed.ts): ukuran untuk satu kaos, voucher, dan stok yang pasti.
 * Dijalankan oleh global-setup.ts dengan DATABASE_URL database sementara.
 */
import { openDb } from '../scripts/_db';

const { q, tx, close } = openDb();

try {
	const kaos = await q.get<{ id: number }>(
		"SELECT id FROM products WHERE slug = 'kaos-downshit-logo-putih'"
	);
	if (!kaos) throw new Error('produk dasar tidak ditemukan: seed.ts belum jalan?');

	await tx(async (t) => {
		// kaos ber-ukuran: stok produk = jumlah stok ukuran
		const sizes: [string, number][] = [
			['S', 5],
			['M', 15],
			['L', 15],
			['XL', 5]
		];
		for (const [i, [label, stock]] of sizes.entries())
			await t.run(
				'INSERT INTO product_sizes (product_id, label, stock, sort_order) VALUES (?, ?, ?, ?)',
				[kaos.id, label, stock, i]
			);
		await t.run('UPDATE products SET stock = ? WHERE id = ?', [40, kaos.id]);

		// metode bayar online (simulator) menyala selain transfer bank
		for (const key of [
			'pay_qris_enabled',
			'pay_va_enabled',
			'pay_ewallet_enabled',
			'pay_minimarket_enabled'
		]) {
			await t.run(
				'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
				[key, 'true', 'true']
			);
		}

		// voucher yang tampil di banner beranda
		await t.run(
			`INSERT INTO vouchers (code, description, type, value, min_subtotal, max_discount, usage_limit, per_user_limit, is_active, show_on_home, auto_apply)
			 VALUES ('E2E10', 'Diskon uji E2E', 'percent', 10, 50000, 20000, 500, 1, 1, 1, 1)`
		);
	});

	console.log('  ✓ seed E2E: ukuran kaos + voucher E2E10 + metode bayar online');
} finally {
	await close();
}
