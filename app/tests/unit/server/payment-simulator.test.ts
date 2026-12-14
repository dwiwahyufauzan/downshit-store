import { afterEach, describe, expect, it, vi } from 'vitest';

/** isSimulator() harus mati bila Midtrans asli terpasang atau mode produksi — jangan sampai uang "palsu" lolos. */
async function simulatorFor(env: Record<string, string | undefined>) {
	vi.resetModules();
	vi.doMock('$app/env/private', () => ({
		DATABASE_URL: process.env.TEST_DB_URL ?? 'mysql://tidak-ada@127.0.0.1:1/tidak_ada',
		MIDTRANS_SERVER_KEY: undefined,
		MIDTRANS_IS_PRODUCTION: undefined,
		PAYMENT_SIMULATOR: undefined,
		...env
	}));
	return (await import('#lib/server/payment-simulator')).isSimulator();
}
afterEach(() => vi.doUnmock('$app/env/private'));

describe('isSimulator', () => {
	it('aktif hanya bila PAYMENT_SIMULATOR="true"', async () => {
		expect(await simulatorFor({ PAYMENT_SIMULATOR: 'true' })).toBe(true);
		expect(await simulatorFor({})).toBe(false);
		expect(await simulatorFor({ PAYMENT_SIMULATOR: 'false' })).toBe(false);
		expect(await simulatorFor({ PAYMENT_SIMULATOR: '1' })).toBe(false);
	}, 20_000); // impor pertama memuat seluruh modul DB: bisa lambat saat tes lain berjalan paralel

	it('build produksi (NODE_ENV=production) menolak simulator kecuali PAYMENT_SIMULATOR_ALLOW_PROD="true"', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		try {
			expect(await simulatorFor({ PAYMENT_SIMULATOR: 'true' })).toBe(false);
			vi.stubEnv('PAYMENT_SIMULATOR_ALLOW_PROD', 'true');
			expect(await simulatorFor({ PAYMENT_SIMULATOR: 'true' })).toBe(true);
		} finally {
			vi.unstubAllEnvs();
		}
	}, 20_000);
	it('Midtrans asli (Server Key terisi) selalu menang', async () => {
		expect(
			await simulatorFor({ PAYMENT_SIMULATOR: 'true', MIDTRANS_SERVER_KEY: 'SB-Mid-server-x' })
		).toBe(false);
	});
	it('mode produksi Midtrans mematikan simulator', async () => {
		expect(await simulatorFor({ PAYMENT_SIMULATOR: 'true', MIDTRANS_IS_PRODUCTION: 'true' })).toBe(
			false
		);
	});
});
