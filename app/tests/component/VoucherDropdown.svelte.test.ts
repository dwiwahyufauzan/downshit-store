import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount } from 'svelte';
import VoucherDropdown, { type VoucherGroup } from '#lib/components/VoucherDropdown.svelte';
import type { VoucherOption } from '#lib/utils/voucher-options';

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
const groups = (over: Partial<VoucherGroup>[] = []): VoucherGroup[] => [
	{
		key: 'shipping',
		title: 'Gratis ongkir',
		options: [opt({ id: 10, code: 'GRATIS', kind: 'shipping', value: 100, discount: 15_000 })],
		value: null,
		best: 'GRATIS',
		...over[0]
	},
	{
		key: 'items',
		title: 'Voucher event',
		options: [
			opt({ id: 1, code: 'EVENT20' }),
			opt({
				id: 2,
				code: 'MINIMAL',
				value: 30,
				discount: null,
				eligible: false,
				reason: 'Minimal belanja Rp 500.000 untuk voucher ini.'
			})
		],
		value: null,
		best: 'EVENT20',
		...over[1]
	}
];
const trigger = () =>
	document.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
const options = () => [...document.querySelectorAll('[role="option"]')] as HTMLElement[];
const click = (el: Element | null | undefined) => {
	(el as HTMLElement).click();
	flushSync();
};
const key = (el: Element, k: string) => {
	el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
	flushSync();
};

beforeEach(() => {
	document.body.innerHTML = '';
});

describe('VoucherDropdown', () => {
	it('tertutup: ringkasan jumlah tersedia; terbuka: dua KATEGORI (Gratis ongkir, Voucher event) dengan isinya', () => {
		mount(VoucherDropdown, {
			target: document.body,
			props: { groups: groups(), onselect: vi.fn() }
		});
		expect(trigger().textContent).toContain('Pilih voucher');
		expect(trigger().textContent).toContain('3 tersedia');
		expect(options()).toHaveLength(0);

		click(trigger());
		const headings = [...document.querySelectorAll('[role="group"] > p')].map((p) =>
			p.textContent?.trim()
		);
		expect(headings).toEqual(['Gratis ongkir', 'Voucher event']);
		expect(document.querySelector('[data-testid="voucher-group-shipping"]')?.textContent).toContain(
			'GRATIS'
		);
		expect(document.querySelector('[data-testid="voucher-group-items"]')?.textContent).toContain(
			'EVENT20'
		);
		expect(trigger().getAttribute('aria-expanded')).toBe('true');
	});

	it('memilih di dua kategori sekaligus; klik pilihan terpilih melepasnya; panel tetap terbuka', () => {
		const onselect = vi.fn();
		mount(VoucherDropdown, { target: document.body, props: { groups: groups(), onselect } });
		click(trigger());
		click(options()[0]); // GRATIS
		expect(onselect).toHaveBeenLastCalledWith('shipping', 'GRATIS');
		click(options()[1]); // EVENT20
		expect(onselect).toHaveBeenLastCalledWith('items', 'EVENT20');
		expect(options()).not.toHaveLength(0); // tetap terbuka

		document.body.innerHTML = '';
		const again = vi.fn();
		mount(VoucherDropdown, {
			target: document.body,
			props: { groups: groups([{ value: 'GRATIS' }, { value: 'EVENT20' }]), onselect: again }
		});
		click(trigger());
		expect(options()[0].getAttribute('aria-selected')).toBe('true');
		click(options()[0]);
		expect(again).toHaveBeenLastCalledWith('shipping', null);
		click(options()[1]);
		expect(again).toHaveBeenLastCalledWith('items', null);
	});

	it('ringkasan di tombol: judul voucher terpilih + total hemat', () => {
		mount(VoucherDropdown, {
			target: document.body,
			props: { groups: groups([{ value: 'GRATIS' }, { value: 'EVENT20' }]), onselect: vi.fn() }
		});
		expect(trigger().textContent).toContain('Gratis ongkir + Diskon 20%');
		expect(trigger().textContent).toContain('GRATIS, EVENT20');
		expect(trigger().textContent).toContain('35.000'); // 15.000 + 20.000
	});

	it('voucher belum memenuhi syarat: nonaktif, menampilkan alasan, tidak bisa dipilih; penanda "Terbaik"', () => {
		const onselect = vi.fn();
		mount(VoucherDropdown, { target: document.body, props: { groups: groups(), onselect } });
		click(trigger());
		const minimal = options()[2];
		expect(minimal.getAttribute('aria-disabled')).toBe('true');
		expect(minimal.textContent).toContain('Minimal belanja Rp 500.000');
		click(minimal);
		expect(onselect).not.toHaveBeenCalled();
		expect(options()[0].textContent).toContain('Terbaik');
		expect(options()[2].textContent).not.toContain('Terbaik');
	});

	it('kategori terkunci (voucher pribadi dipakai): semua pilihannya nonaktif dengan alasan', () => {
		const onselect = vi.fn();
		mount(VoucherDropdown, {
			target: document.body,
			props: {
				groups: groups([
					{},
					{
						locked:
							'Voucher pribadi PRIBADI1 sedang dipakai dan tidak bisa digabung dengan voucher event.'
					}
				]),
				onselect
			}
		});
		click(trigger());
		expect(document.querySelector('[data-testid="voucher-group-items"]')?.textContent).toContain(
			'Voucher pribadi PRIBADI1 sedang dipakai'
		);
		click(options()[1]);
		expect(onselect).not.toHaveBeenCalled();
		click(options()[0]); // voucher ongkir tetap bisa dipilih
		expect(onselect).toHaveBeenCalledWith('shipping', 'GRATIS');
	});

	it('keyboard: ↓ membuka & pindah, Enter memilih, Esc menutup, opsi nonaktif dilewati', () => {
		const onselect = vi.fn();
		mount(VoucherDropdown, { target: document.body, props: { groups: groups(), onselect } });
		key(trigger(), 'ArrowDown'); // buka + fokus opsi pertama yang aktif
		expect(options().length).toBeGreaterThan(0);
		key(trigger(), 'Enter');
		expect(onselect).toHaveBeenLastCalledWith('shipping', 'GRATIS');
		key(trigger(), 'ArrowDown');
		key(trigger(), 'Enter');
		expect(onselect).toHaveBeenLastCalledWith('items', 'EVENT20');
		key(trigger(), 'ArrowDown'); // MINIMAL nonaktif dilewati → kembali ke GRATIS
		key(trigger(), 'Enter');
		expect(onselect).toHaveBeenLastCalledWith('shipping', 'GRATIS');
		key(trigger(), 'Escape');
		expect(options()).toHaveLength(0);
	});

	it('"Lepas semua" melepas kategori yang berisi pilihan; tombol nonaktif bila tak ada daftar', () => {
		const onselect = vi.fn();
		mount(VoucherDropdown, {
			target: document.body,
			props: { groups: groups([{ value: 'GRATIS' }, {}]), onselect }
		});
		click(trigger());
		const lepas = [...document.querySelectorAll('button')].find((b) =>
			b.textContent?.includes('Lepas semua')
		)!;
		click(lepas);
		expect(onselect).toHaveBeenCalledTimes(1);
		expect(onselect).toHaveBeenCalledWith('shipping', null);

		document.body.innerHTML = '';
		mount(VoucherDropdown, {
			target: document.body,
			props: { groups: groups([{ options: [] }, { options: [] }]), onselect: vi.fn() }
		});
		expect(trigger().disabled).toBe(true);
		expect(trigger().textContent).toContain('Tidak ada voucher tersedia');
	});
});
