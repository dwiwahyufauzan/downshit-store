import { beforeEach, describe, expect, it } from 'vitest';
import { mount, tick } from 'svelte';
import PasswordInput from '#lib/components/PasswordInput.svelte';

beforeEach(() => {
	document.body.innerHTML = '';
});

const mountInput = (props: Record<string, unknown> = {}) =>
	mount(PasswordInput, {
		target: document.body,
		props: { id: 'password', name: 'password', autocomplete: 'current-password', ...props }
	});
const input = () => document.getElementById('password') as HTMLInputElement;
const toggle = () => document.querySelector('button') as HTMLButtonElement;

describe('PasswordInput', () => {
	it('awalnya tersembunyi; atribut form (id, name, autocomplete, required) diteruskan ke <input>', () => {
		mountInput({ required: true });
		expect(input().type).toBe('password');
		expect(input().name).toBe('password');
		expect(input().autocomplete).toBe('current-password');
		expect(input().required).toBe(true);
		expect(toggle().type).toBe('button'); // tidak pernah mengirim form
		expect(toggle().getAttribute('aria-label')).toBe('Tampilkan password');
	});

	it('tombol menampilkan lalu menyembunyikan password tanpa menghapus isian', async () => {
		mountInput();
		input().value = 'Rahasia-123';
		toggle().click();
		await tick();
		expect(input().type).toBe('text');
		expect(input().value).toBe('Rahasia-123');
		expect(toggle().getAttribute('aria-pressed')).toBe('true');
		expect(toggle().getAttribute('aria-label')).toBe('Sembunyikan password');
		toggle().click();
		await tick();
		expect(input().type).toBe('password');
		expect(input().value).toBe('Rahasia-123');
	});

	it('class dari pemanggil dipertahankan', () => {
		mountInput({ class: 'extra' });
		expect(input().classList.contains('extra')).toBe(true);
	});
});
