<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	/**
	 * Pemilih berkas berbahasa Indonesia. Kontrol bawaan peramban memakai bahasa peramban ("Choose files / No file
	 * chosen"), jadi <input type="file"> asli disembunyikan secara visual (tetap ada di DOM: form, validasi, dan
	 * fokus keyboard bekerja normal) dan diganti tombol "Pilih file" + keterangan jumlah/nama berkas.
	 */
	let {
		id,
		el = $bindable(null),
		label = 'Pilih file',
		showStatus = true,
		class: klass = '',
		onchange,
		...rest
	}: Omit<HTMLInputAttributes, 'type' | 'id'> & {
		id: string;
		/** referensi ke <input> asli (untuk kode yang mengatur `files` secara programatik) */
		el?: HTMLInputElement | null;
		label?: string;
		/** false = halaman sudah menampilkan daftar berkas pilihannya sendiri */
		showStatus?: boolean;
	} = $props();

	let names = $state<string[]>([]);
	const status = $derived(
		names.length === 0
			? 'Belum ada file dipilih'
			: names.length === 1
				? names[0]
				: `${names.length} file dipilih`
	);

	// Pendengar dipasang manual (bukan atribut `onchange` di elemen yang juga memakai {...rest}) agar tepat satu kali
	// per perubahan; `onchange` milik pemanggil dipanggil dari sini.
	$effect(() => {
		const input = el;
		if (!input) return;
		const changed = (e: Event) => {
			names = Array.from(input.files ?? [], (f) => f.name);
			(onchange as ((ev: Event) => void) | null | undefined)?.(e);
		};
		// Formulir di-reset (mis. setelah berhasil terkirim) → keterangan ikut kosong
		const clear = () => (names = []);
		const form = input.form;
		input.addEventListener('change', changed);
		form?.addEventListener('reset', clear);
		return () => {
			input.removeEventListener('change', changed);
			form?.removeEventListener('reset', clear);
		};
	});
</script>

<div class="flex min-w-0 flex-wrap items-center gap-3 {klass}">
	<input bind:this={el} {id} type="file" {...rest} class="peer sr-only" />
	<label
		for={id}
		class="btn btn-sm cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink"
	>
		{label}
	</label>
	{#if showStatus}
		<span class="min-w-0 truncate text-xs text-smoke" aria-live="polite">{status}</span>
	{/if}
</div>
