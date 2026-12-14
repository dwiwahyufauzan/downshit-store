import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick } from 'svelte';
import FileInput from '#lib/components/FileInput.svelte';

beforeEach(() => {
	document.body.innerHTML = '';
});

const mountForm = async (props: Record<string, unknown> = {}) => {
	document.body.innerHTML = '<form id="f"></form>';
	mount(FileInput, {
		target: document.getElementById('f')!,
		props: { id: 'berkas', name: 'photos', accept: 'image/png', ...props }
	});
	await tick(); // efek yang memasang pendengar berjalan setelah mount
};
const input = () => document.getElementById('berkas') as HTMLInputElement;
const pick = async (names: string[]) => {
	Object.defineProperty(input(), 'files', {
		configurable: true,
		value: names.map((n) => new File(['x'], n, { type: 'image/png' }))
	});
	input().dispatchEvent(new Event('change', { bubbles: true }));
	await tick();
};
const text = () => document.getElementById('f')!.textContent!.replace(/\s+/g, ' ').trim();

describe('FileInput', () => {
	it('berbahasa Indonesia, <input type=file> asli tetap ada dengan name/accept/required', async () => {
		await mountForm({ required: true });
		expect(input().type).toBe('file');
		expect(input().name).toBe('photos');
		expect(input().accept).toBe('image/png');
		expect(input().required).toBe(true);
		expect(text()).toContain('Pilih file');
		expect(text()).toContain('Belum ada file dipilih');
		const label = document.querySelector('label')!;
		expect(label.getAttribute('for')).toBe('berkas'); // klik tombol = membuka dialog berkas
	});

	it('keterangan: satu file → namanya; beberapa → jumlah; onchange pemanggil ikut dipanggil', async () => {
		const spy = vi.fn();
		await mountForm({ multiple: true, onchange: spy });
		await pick(['foto-1.png']);
		expect(text()).toContain('foto-1.png');
		await pick(['a.png', 'b.png', 'c.png']);
		expect(text()).toContain('3 file dipilih');
		expect(spy).toHaveBeenCalledTimes(2); // tepat satu kali per perubahan
	});

	it('reset formulir mengosongkan keterangan', async () => {
		await mountForm();
		await pick(['bukti.png']);
		expect(text()).toContain('bukti.png');
		(document.getElementById('f') as HTMLFormElement).reset();
		await tick();
		expect(text()).toContain('Belum ada file dipilih');
	});

	it('showStatus=false: hanya tombol (halaman punya daftar pilihannya sendiri)', async () => {
		await mountForm({ showStatus: false });
		expect(text()).toBe('Pilih file');
	});
});
