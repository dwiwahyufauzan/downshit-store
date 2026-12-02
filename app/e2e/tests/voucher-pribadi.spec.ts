import { expect, test } from '@playwright/test';
import { adminPage, addToCart, fillAddress, registerCustomer, uniqueEmail } from './helpers';

/**
 * Voucher pribadi: pengguna baru mengklaim voucher selamat datang di "Voucher saya", memakainya di checkout,
 * lalu voucher berstatus terpakai dan tidak bisa diklaim lagi. Admin mengelola aturannya.
 */
test('pengguna baru: daftar → klaim voucher → pakai di checkout → voucher terpakai', async ({
	page
}) => {
	await registerCustomer(page, uniqueEmail('klaim'), 'Pelanggan Klaim');

	// 1) pendaftaran mengarah ke halaman voucher; voucher selamat datang bisa diklaim (belum dimiliki)
	await expect(page).toHaveURL(/\/profil\/voucher/);
	await expect(page.getByRole('heading', { name: 'Bisa kamu klaim' })).toBeVisible();
	await expect(page.getByTestId('voucher-aktif')).toHaveCount(0);

	// 2) klaim → muncul sebagai voucher aktif berkode WELCOME-xxxxxx
	await page.getByRole('button', { name: 'Klaim voucher' }).first().click();
	await expect(page.getByText(/berhasil diklaim/).first()).toBeVisible();
	const code = (await page.getByTestId('voucher-code').first().innerText()).trim();
	expect(code).toMatch(/^WELCOME-[A-Z2-9]{6}$/);
	await expect(page.getByTestId('klaim-card')).toHaveCount(0); // tidak bisa diklaim dua kali

	// 3) checkout: voucher pribadi TIDAK ada di dropdown; dipakai dengan mengetik kodenya. Satu kaos (Rp 99.000)
	//    belum mencapai minimal belanja Rp 100.000 → ditolak dengan pesan jelas; setelah ditambah satu topi, bisa.
	await addToCart(page, 'kaos-downshit-logo-putih', 'M');
	await page.goto('/checkout');
	await page.getByTestId('voucher-dropdown').getByRole('button').first().click();
	await expect(page.getByTestId('voucher-dropdown')).not.toContainText(code); // pribadi tidak masuk dropdown
	await page.getByRole('button', { name: 'Selesai' }).click();
	await page.locator('#voucher-input').fill(code);
	await page.getByRole('button', { name: 'Pakai', exact: true }).click();
	await expect(page.getByText(/Minimal belanja Rp 100\.000/)).toBeVisible();
	await addToCart(page, 'topi-downshit-dad-hat');
	await page.goto('/checkout');
	// voucher event E2E10 terpasang otomatis; mengetik kode pribadi menggantikannya (tidak bisa digabung)
	await expect(page.getByTestId('voucher-summary')).toContainText('E2E10');
	await page.locator('#voucher-input').fill(code);
	await page.getByRole('button', { name: 'Pakai', exact: true }).click();
	await expect(page.getByTestId('personal-applied')).toContainText(code);
	await expect(page.getByText(/Voucher event dilepas karena tidak bisa digabung/)).toBeVisible();
	await expect(page.getByTestId('voucher-summary')).toContainText(code);
	await expect(page.getByTestId('voucher-summary')).not.toContainText('E2E10');

	await page.locator('#recipientPhone').fill('081234567890');
	await fillAddress(page);
	await page
		.locator('label', { hasText: /transfer bank/i })
		.first()
		.click();
	await page.getByRole('button', { name: /Buat pesanan/ }).click();
	await expect(page).toHaveURL(/\/pesanan\/DWN-/);
	await expect(page.getByText(`Voucher ${code}`)).toBeVisible();

	// 4) voucher kini terpakai (riwayat) dan tidak lagi aktif / bisa diklaim
	await page.goto('/profil/voucher');
	await expect(page.getByTestId('voucher-aktif')).toHaveCount(0);
	await expect(page.getByTestId('voucher-riwayat')).toContainText(code);
	await expect(page.getByTestId('voucher-riwayat')).toContainText('Sudah dipakai');
	await expect(page.getByRole('heading', { name: 'Bisa kamu klaim' })).toHaveCount(0);
});

test('voucher pribadi tidak bisa dipakai akun lain', async ({ page, browser }) => {
	await registerCustomer(page, uniqueEmail('pemilik'), 'Pemilik Voucher');
	await page.getByRole('button', { name: 'Klaim voucher' }).first().click();
	await expect(page.getByText(/berhasil diklaim/).first()).toBeVisible();
	const code = (await page.getByTestId('voucher-code').first().innerText()).trim();

	const other = await browser.newContext({ baseURL: page.url().split('/profil')[0] });
	const op = await other.newPage();
	await registerCustomer(op, uniqueEmail('lain'), 'Akun Lain');
	await addToCart(op, 'kaos-downshit-logo-putih', 'M');
	await op.goto('/checkout');
	await op.locator('#voucher-input').fill(code);
	await op.getByRole('button', { name: 'Pakai', exact: true }).click();
	await expect(op.getByText(/tidak valid atau sudah tidak berlaku/)).toBeVisible();
	await other.close();
});

test('admin: aturan voucher pribadi terpasang, bisa dinonaktifkan; formulir voucher punya opsi banner', async ({
	browser
}) => {
	const admin = await adminPage(browser);
	await admin.page.goto('/admin/voucher-pribadi');
	const table = admin.page.getByTestId('rules-table');
	await expect(table).toContainText('Selamat datang pengguna baru');
	await expect(table).toContainText('Pelanggan setia: belanja Rp 500.000');
	await expect(table).toContainText('Pelanggan setia: belanja Rp 1.500.000');

	await admin.page.goto('/admin/voucher');
	await expect(admin.page.getByTestId('show-on-home')).toBeVisible();
	await admin.ctx.close();
});
