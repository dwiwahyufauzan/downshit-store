import { expect, test } from '@playwright/test';
import { adminPage, addToCart, fillAddress, registerCustomer, uniqueEmail } from './helpers';

/**
 * Voucher otomatis (dropdown berkategori: Gratis ongkir · Voucher event), voucher sekali pakai per pelanggan,
 * dan Promo produk (banyak produk sekaligus lewat kartu produk).
 */
test('admin buat voucher gratis ongkir → pelanggan: dropdown berkategori, terpasang otomatis, sekali pakai', async ({
	page,
	browser
}) => {
	// 1) admin membuat voucher gratis ongkir (otomatis di checkout)
	const admin = await adminPage(browser);
	await admin.page.goto('/admin/voucher');
	await admin.page.locator('select[name="kind"]').selectOption('shipping');
	await admin.page.locator('input[name="code"]').fill('GRATISONGKIR');
	await admin.page.locator('select[name="type"]').selectOption('percent');
	await admin.page.locator('input[name="value"]').fill('100');
	await admin.page.getByRole('button', { name: 'Buat voucher' }).click();
	await expect(admin.page.getByText('Voucher dibuat.').first()).toBeVisible();
	await expect(admin.page.locator('td', { hasText: 'Gratis ongkir' }).first()).toBeVisible();
	await admin.ctx.close();

	// 2) pelanggan: keranjang menampilkan pratinjau voucher otomatis
	await registerCustomer(page, uniqueEmail('otomatis'), 'Pelanggan Otomatis');
	await addToCart(page, 'kaos-downshit-logo-putih', 'M');
	await page.goto('/keranjang');
	await expect(page.getByTestId('cart-voucher-items')).toContainText('E2E10');

	// 3) checkout: dropdown berkategori; voucher event + gratis ongkir terpasang otomatis dan bisa digabung
	await page.goto('/checkout');
	await expect(page.getByTestId('voucher-summary')).toContainText('E2E10');
	await expect(page.getByTestId('voucher-summary')).toContainText('GRATISONGKIR');
	await page.getByTestId('voucher-dropdown').getByRole('button').first().click();
	await expect(page.getByTestId('voucher-group-shipping')).toContainText('Gratis ongkir');
	await expect(page.getByTestId('voucher-group-shipping')).toContainText('GRATISONGKIR');
	await expect(page.getByTestId('voucher-group-items')).toContainText('Voucher event');
	await expect(page.getByTestId('voucher-group-items')).toContainText('E2E10');
	await page.getByRole('button', { name: 'Selesai' }).click();
	// total: Rp 99.000 − 10% (Rp 9.900) + ongkir Rp 15.000 − gratis ongkir = Rp 89.100
	await expect(
		page
			.locator('aside')
			.getByText(/89\.100/)
			.first()
	).toBeVisible();

	await page.locator('#recipientPhone').fill('081234567890');
	await fillAddress(page);
	await page
		.locator('label', { hasText: /transfer bank/i })
		.first()
		.click();
	await page.getByRole('button', { name: /Buat pesanan/ }).click();
	await expect(page).toHaveURL(/\/pesanan\/DWN-/);
	await expect(page.getByText('Voucher E2E10')).toBeVisible();
	await expect(page.getByText('Voucher ongkir GRATISONGKIR')).toBeVisible();

	// 4) checkout berikutnya: voucher yang sudah dipakai tidak tersedia lagi (dropdown kosong, kode ditolak)
	await addToCart(page, 'kaos-downshit-logo-putih', 'L');
	await page.goto('/checkout');
	await expect(page.getByTestId('voucher-none')).toBeVisible();
	await page.locator('#voucher-input').fill('E2E10');
	await page.getByRole('button', { name: 'Pakai', exact: true }).click();
	await expect(page.getByText('Voucher ini sudah kamu pakai.')).toBeVisible();
	await page.locator('#voucher-input').fill('GRATISONGKIR');
	await page.getByRole('button', { name: 'Pakai', exact: true }).click();
	await expect(page.getByText('Voucher ini sudah kamu pakai.')).toBeVisible();
	await expect(page.getByTestId('voucher-summary')).toHaveCount(0);
});

test('Promo produk: tambah BANYAK produk lewat kartu, tampil di katalog/detail/keranjang; isi bundling tidak bisa', async ({
	page,
	browser
}) => {
	const admin = await adminPage(browser);
	await admin.page.goto('/admin/promo');

	// produk isi paket bundling (Kaos Classic Hitam & Topi Dad Hat) tidak ada di pilihan
	await admin.page.getByTestId('promo-picker').getByRole('button').first().click();
	for (const isiBundling of ['Classic Hitam', 'Dad Hat']) {
		await admin.page.getByTestId('promo-picker-search').fill(isiBundling);
		await expect(
			admin.page.getByText('Tidak ada produk yang cocok dengan pencarian.')
		).toBeVisible();
	}

	// pilih dua produk dengan tombol Tambah, lalu simpan sekaligus dengan potongan 20%
	await admin.page.getByTestId('promo-picker-search').fill('');
	const hoodie = admin.page
		.getByTestId('promo-picker-card')
		.filter({ hasText: 'Hoodie Downshit Heavy' });
	const celana = admin.page
		.getByTestId('promo-picker-card')
		.filter({ hasText: 'Celana Cargo Downshit' });
	await hoodie.getByRole('button', { name: /Tambah/ }).click();
	await celana.getByRole('button', { name: /Tambah/ }).click();
	await expect(hoodie.getByRole('button')).toContainText('Ditambahkan');
	await admin.page.getByRole('button', { name: 'Selesai' }).click();
	await expect(admin.page.getByTestId('promo-picker-selected')).toContainText(
		'Hoodie Downshit Heavy'
	);
	await expect(admin.page.getByTestId('promo-picker-selected')).toContainText(
		'Celana Cargo Downshit'
	);
	await admin.page.locator('input[name="value"]').fill('20');
	await admin.page.getByRole('button', { name: 'Tambah 2 produk ke promo' }).click();
	await expect(admin.page.getByText('2 produk ditambahkan ke promo.').first()).toBeVisible();
	const table = admin.page.getByTestId('promo-table');
	await expect(table).toContainText('Hoodie Downshit Heavy');
	await expect(table).toContainText('Celana Cargo Downshit');
	await admin.ctx.close();

	// tamu: kartu katalog menampilkan label & harga promo; detail memuat harga normal dicoret
	await page.goto('/produk');
	await expect(
		page.locator('a', { hasText: 'Hoodie Downshit Heavy' }).first().getByText('Promo −20%')
	).toBeVisible();
	await page.goto('/produk/hoodie-downshit-heavy');
	await expect(page.getByTestId('promo-price')).toBeVisible();
	await expect(page.getByTestId('normal-price')).toBeVisible();
	await expect(page.getByText('Promo −20%').first()).toBeVisible();

	// pelanggan: keranjang memakai harga promo dan produk promo tidak ikut voucher diskon
	await registerCustomer(page, uniqueEmail('promo'), 'Pelanggan Promo');
	await addToCart(page, 'hoodie-downshit-heavy');
	await page.goto('/keranjang');
	await expect(page.getByText('Promo −20%').first()).toBeVisible();
	await expect(page.getByText('Harga promo · tidak ikut voucher diskon')).toBeVisible();
	await expect(page.getByTestId('cart-voucher-items')).toHaveCount(0);
});
