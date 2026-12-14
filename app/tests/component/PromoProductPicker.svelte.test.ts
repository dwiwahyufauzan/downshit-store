import { beforeEach, describe, expect, it } from 'vitest';
import { flushSync, mount } from 'svelte';
import PromoProductPicker, { type PickerProduct } from '#lib/components/PromoProductPicker.svelte';

const P = (
	id: number,
	name: string,
	price: number,
	extra: Partial<PickerProduct> = {}
): PickerProduct => ({
	id,
	name,
	price,
	stock: 10,
	imageUrl: null,
	categoryName: 'Kaos',
	...extra
});
const PRODUCTS = [
	P(1, 'Kaos Logo', 100_000),
	P(2, 'Hoodie Zip', 250_000, { categoryName: 'Hoodie' }),
	P(3, 'Topi Dad Hat', 69_000, { categoryName: 'Aksesoris' })
];

function mountPicker(
	rule: { type: 'percent' | 'fixed'; value: number } | null = null,
	selected: number[] = []
) {
	const st = $state({ selected });
	mount(PromoProductPicker, {
		target: document.body,
		props: {
			products: PRODUCTS,
			rule,
			get selected() {
				return st.selected;
			},
			set selected(v) {
				st.selected = v;
			}
		}
	});
	return st;
}
const trigger = () =>
	document.querySelector('[data-testid="promo-picker"] > button') as HTMLButtonElement;
const cards = () =>
	[...document.querySelectorAll('[data-testid="promo-picker-card"]')] as HTMLElement[];
const addBtn = (card: HTMLElement) => card.querySelector('button') as HTMLButtonElement;
const click = (el: Element | null | undefined) => {
	(el as HTMLElement).click();
	flushSync();
};
const ids = () =>
	[...document.querySelectorAll('input[name="productIds"]')].map((i) =>
		Number((i as HTMLInputElement).value)
	);

beforeEach(() => {
	document.body.innerHTML = '';
});

describe('PromoProductPicker', () => {
	it('dropdown berisi KARTU produk (nama, kategori, harga, stok) dengan tombol Tambah', () => {
		mountPicker();
		expect(trigger().textContent).toContain('Pilih produk untuk promo');
		expect(trigger().textContent).toContain('3 produk tersedia');
		expect(cards()).toHaveLength(0);
		click(trigger());
		expect(cards()).toHaveLength(3);
		expect(cards()[1].textContent).toContain('Hoodie Zip');
		expect(cards()[1].textContent).toContain('250.000');
		expect(cards()[1].textContent).toContain('Stok 10');
		expect(addBtn(cards()[1]).textContent).toContain('Tambah');
	});

	it('menambah BANYAK produk: tombol berubah, hidden input productIds per produk, daftar terpilih tampil', () => {
		const st = mountPicker();
		click(trigger());
		click(addBtn(cards()[0]));
		click(addBtn(cards()[2]));
		expect(st.selected).toEqual([1, 3]);
		expect(ids()).toEqual([1, 3]);
		expect(addBtn(cards()[0]).textContent).toContain('Ditambahkan');
		expect(addBtn(cards()[0]).getAttribute('aria-pressed')).toBe('true');
		expect(trigger().textContent).toContain('2 produk dipilih');
		const chosen = document.querySelector('[data-testid="promo-picker-selected"]')!;
		expect(chosen.textContent).toContain('Kaos Logo');
		expect(chosen.textContent).toContain('Topi Dad Hat');
	});

	it('klik "Ditambahkan" atau tombol × melepas produk', () => {
		const st = mountPicker({ type: 'percent', value: 10 }, [1, 2]);
		click(trigger());
		click(addBtn(cards()[0])); // lepas lewat kartu
		expect(st.selected).toEqual([2]);
		click(document.querySelector('[aria-label="Hapus Hoodie Zip dari pilihan"]'));
		expect(st.selected).toEqual([]);
		expect(ids()).toEqual([]);
	});

	it('pencarian menyaring kartu (nama / kategori); "Tambah semua" menambah yang tampil saja', () => {
		const st = mountPicker();
		click(trigger());
		const search = document.querySelector(
			'[data-testid="promo-picker-search"]'
		) as HTMLInputElement;
		search.value = 'hoodie';
		search.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(cards()).toHaveLength(1);
		const all = [...document.querySelectorAll('button')].find((b) =>
			b.textContent?.includes('Tambah semua')
		)!;
		click(all);
		expect(st.selected).toEqual([2]);
		search.value = 'tidak ada';
		search.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(document.body.textContent).toContain('Tidak ada produk yang cocok');
	});

	it('pratinjau harga promo di kartu memakai potongan di formulir', () => {
		mountPicker({ type: 'percent', value: 20 });
		click(trigger());
		expect(cards()[0].textContent).toContain('80.000'); // 100.000 − 20%
		expect(cards()[0].textContent).toContain('100.000'); // harga normal dicoret
		expect(cards()[1].textContent).toContain('200.000');
	});

	it('Selesai menutup panel; produk terpilih dipertahankan', () => {
		const st = mountPicker();
		click(trigger());
		click(addBtn(cards()[0]));
		click(
			[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Selesai')
		);
		expect(cards()).toHaveLength(0);
		expect(st.selected).toEqual([1]);
		expect(ids()).toEqual([1]);
	});
});
