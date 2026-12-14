import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick } from 'svelte';
import VoucherPicker from '#lib/components/VoucherPicker.svelte';
import type { AppliedVouchers, VoucherChoices, VoucherOption } from '#lib/utils/voucher-options';

const opt = (o: Partial<VoucherOption> = {}): VoucherOption => ({
	id: 1,
	code: 'EVENT20',
	kind: 'discount',
	personal: false,
	type: 'percent',
	value: 20,
	maxDiscount: null,
	minSubtotal: 0,
	description: null,
	endsAt: null,
	discount: 20_000,
	eligible: true,
	reason: null,
	...o
});
const EVENT = opt();
const FREE = opt({ id: 10, code: 'GRATIS', kind: 'shipping', value: 100, discount: 15_000 });
const PRIBADI = opt({ id: 99, code: 'PRIBADI1', personal: true, value: 25, discount: 25_000 });
const choices = (): VoucherChoices => ({
	items: [EVENT],
	shipping: [FREE],
	best: { items: 'EVENT20', shipping: 'GRATIS' }
});

type Api = Partial<VoucherChoices> & {
	personal?: VoucherOption | null;
	manual?: { ok: true; option: VoucherOption } | { ok: false; message: string };
};
const calls: string[] = [];
const api = (respond: (q: URLSearchParams) => Api) => {
	const f = vi.fn(async (url: string) => {
		calls.push(url);
		const q = new URL(url, 'http://x').searchParams;
		const r = respond(q);
		return { ok: true, status: 200, json: async () => ({ ...choices(), personal: null, ...r }) };
	});
	vi.stubGlobal('fetch', f);
	return f;
};
const settle = async () => {
	for (let i = 0; i < 6; i++) {
		await new Promise((r) => setTimeout(r, 0));
		await tick();
	}
};
async function mountPicker(props: Record<string, unknown> = {}) {
	const st = $state({ applied: { items: null, shipping: null } as AppliedVouchers, ship: 15_000 });
	mount(VoucherPicker, {
		target: document.body,
		props: {
			initial: choices(),
			get shippingCost() {
				return st.ship;
			},
			get applied() {
				return st.applied;
			},
			set applied(v) {
				st.applied = v;
			},
			...props
		}
	});
	await settle();
	return st;
}
const hidden = (name: string) =>
	(document.querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
const manualInput = () => document.getElementById('voucher-input') as HTMLInputElement;
const type = (v: string) => {
	manualInput().value = v;
	manualInput().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync(); // tombol "Pakai" baru aktif setelah state input diperbarui
};
const pakai = () =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Pakai')!;
const trigger = () =>
	document.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
const options = () => [...document.querySelectorAll('[role="option"]')] as HTMLElement[];

beforeEach(() => {
	document.body.innerHTML = '';
	calls.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('VoucherPicker', () => {
	it('voucher event & ongkir TERBAIK terpasang otomatis; terkirim lewat input tersembunyi; applied dilaporkan', async () => {
		api(() => ({}));
		const st = await mountPicker();
		expect(hidden('voucherItems')).toBe('EVENT20');
		expect(hidden('voucherShipping')).toBe('GRATIS');
		expect(st.applied).toEqual({
			items: { code: 'EVENT20', discount: 20_000 },
			shipping: { code: 'GRATIS', discount: 15_000 }
		});
		expect(document.querySelector('[data-testid="voucher-summary"]')?.textContent).toContain(
			'EVENT20'
		);
	});

	it('dropdown berisi voucher event saja (voucher pribadi tidak pernah ada) dengan dua kategori', async () => {
		api(() => ({}));
		await mountPicker();
		trigger().click();
		flushSync();
		const text = document.querySelector('[data-testid="voucher-dropdown"]')!.textContent!;
		expect(text).toContain('Gratis ongkir');
		expect(text).toContain('Voucher event');
		expect(text).not.toContain('PRIBADI');
	});

	it('melepas pilihan di dropdown → tanpa voucher (tidak kembali otomatis)', async () => {
		api(() => ({}));
		const st = await mountPicker();
		trigger().click();
		flushSync();
		options()[1].click(); // EVENT20 sedang terpilih → lepas
		flushSync();
		expect(hidden('voucherItems')).toBe('');
		expect(st.applied.items).toBeNull();
		expect(hidden('voucherShipping')).toBe('GRATIS'); // ongkir tidak terpengaruh
	});

	it('voucher pribadi lewat KODE: terpasang, voucher event dilepas, voucher ongkir tetap', async () => {
		api((q) => (q.get('code') ? { manual: { ok: true, option: PRIBADI }, personal: PRIBADI } : {}));
		const st = await mountPicker();
		type('pribadi1');
		pakai().click();
		await settle();
		expect(hidden('voucherItems')).toBe('PRIBADI1');
		expect(hidden('voucherShipping')).toBe('GRATIS'); // ongkir tetap bisa digabung
		expect(st.applied).toEqual({
			items: { code: 'PRIBADI1', discount: 25_000 },
			shipping: { code: 'GRATIS', discount: 15_000 }
		});
		expect(document.querySelector('[data-testid="personal-applied"]')?.textContent).toContain(
			'PRIBADI1'
		);
		expect(document.body.textContent).toContain('Voucher event dilepas karena tidak bisa digabung');
	});

	it('selama voucher pribadi terpasang, voucher event terkunci di dropdown (voucher ongkir tetap bisa)', async () => {
		api((q) => (q.get('code') ? { manual: { ok: true, option: PRIBADI }, personal: PRIBADI } : {}));
		await mountPicker();
		type('PRIBADI1');
		pakai().click();
		await settle();
		trigger().click();
		flushSync();
		const items = document.querySelector('[data-testid="voucher-group-items"]')!;
		expect(items.textContent).toContain('Voucher pribadi PRIBADI1 sedang dipakai');
		const evt = items.querySelector('[role="option"]') as HTMLElement;
		expect(evt.getAttribute('aria-disabled')).toBe('true');
		evt.click();
		flushSync();
		expect(hidden('voucherItems')).toBe('PRIBADI1'); // tidak berubah
		const free = document.querySelector(
			'[data-testid="voucher-group-shipping"] [role="option"]'
		) as HTMLElement;
		expect(free.getAttribute('aria-disabled')).toBe('false');
	});

	it('voucher event yang DIPILIH pelanggan harus dilepas dulu: kode pribadi ditolak dengan pesan jelas', async () => {
		api((q) => (q.get('code') ? { manual: { ok: true, option: PRIBADI }, personal: PRIBADI } : {}));
		await mountPicker({ initialSelection: { items: 'EVENT20' } }); // pilihan eksplisit
		type('PRIBADI1');
		pakai().click();
		await settle();
		expect(document.body.textContent).toContain('tidak bisa dipakai bersama voucher event');
		expect(hidden('voucherItems')).toBe('EVENT20');
		expect(document.querySelector('[data-testid="personal-applied"]')).toBeNull();
	});

	it('"Lepas" voucher pribadi mengembalikan pilihan otomatis voucher event', async () => {
		api((q) => (q.get('code') ? { manual: { ok: true, option: PRIBADI }, personal: PRIBADI } : {}));
		await mountPicker();
		type('PRIBADI1');
		pakai().click();
		await settle();
		const lepas = [...document.querySelectorAll('[data-testid="personal-applied"] button')].find(
			(b) => b.textContent === 'Lepas'
		) as HTMLElement;
		lepas.click();
		flushSync();
		expect(hidden('voucherItems')).toBe('EVENT20');
		expect(document.querySelector('[data-testid="personal-applied"]')).toBeNull();
	});

	it('kode tidak valid: pesan dari server ditampilkan dan pilihan tidak berubah', async () => {
		api((q) =>
			q.get('code')
				? { manual: { ok: false, message: 'Kode voucher tidak valid atau sudah tidak berlaku.' } }
				: {}
		);
		await mountPicker();
		type('NGAWUR');
		pakai().click();
		await settle();
		expect(document.querySelector('[role="alert"]')?.textContent).toContain('tidak valid');
		expect(hidden('voucherItems')).toBe('EVENT20');
	});

	it('ongkos kirim berubah → daftar dimuat ulang dengan ship baru; nilai voucher ongkir ikut', async () => {
		const f = api((q) => {
			const ship = Number(q.get('ship'));
			return { shipping: [{ ...FREE, discount: ship }] };
		});
		const st = await mountPicker();
		const first = f.mock.calls.length;
		st.ship = 30_000;
		await new Promise((r) => setTimeout(r, 400)); // debounce 250 ms
		await settle();
		expect(f.mock.calls.length).toBeGreaterThan(first);
		expect(calls.at(-1)).toContain('ship=30000');
		expect(st.applied.shipping).toEqual({ code: 'GRATIS', discount: 30_000 });
	});

	it('voucher event yang kini tak memenuhi syarat kembali ke pilihan otomatis; tanpa voucher bila tak ada', async () => {
		api(() => ({
			items: [{ ...EVENT, eligible: false, discount: null, reason: 'Minimal belanja Rp 500.000' }],
			best: { items: null, shipping: 'GRATIS' }
		}));
		const st = await mountPicker({ initialSelection: { items: 'EVENT20' } });
		expect(hidden('voucherItems')).toBe('');
		expect(st.applied.items).toBeNull();
	});

	it('tanpa voucher event tersedia: pesan ringkas + kolom kode tetap ada', async () => {
		api(() => ({ items: [], shipping: [], best: { items: null, shipping: null } }));
		await mountPicker({
			initial: { items: [], shipping: [], best: { items: null, shipping: null } }
		});
		expect(document.querySelector('[data-testid="voucher-none"]')).not.toBeNull();
		expect(manualInput()).not.toBeNull();
		expect(hidden('voucherItems')).toBe('');
	});
});
