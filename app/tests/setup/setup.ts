import { vi } from 'vitest';

// Angka "terjual" (product_sales) disegarkan di setiap pembacaan agar tes deterministik; cache-nya diuji khusus.
process.env.SALES_CACHE_SECONDS ??= '0';

// Tes integrasi WAJIB memakai DB sementara. `.env` berisi DATABASE_URL asli, jadi modul env
// di-mock agar tidak pernah menyentuh database `downshit` (lihat tests/setup/global-setup.ts).
vi.mock('$app/env/private', () => ({
	DATABASE_URL: process.env.TEST_DB_URL ?? 'mysql://tidak-ada@127.0.0.1:1/tidak_ada',
	ORIGIN: 'http://localhost:5173',
	CATALOG_REQUIRES_LOGIN: 'false',
	SESSION_DAYS: '30',
	UPLOAD_DIR: './tests/.tmp-uploads',
	MAX_UPLOAD_MB: '2',
	CRON_SECRET: 'x'.repeat(32),
	MIDTRANS_SERVER_KEY: undefined,
	MIDTRANS_IS_PRODUCTION: undefined,
	PAYMENT_SIMULATOR: undefined
}));
