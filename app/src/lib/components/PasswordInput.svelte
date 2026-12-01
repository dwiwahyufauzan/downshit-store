<script lang="ts">
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import type { HTMLInputAttributes } from 'svelte/elements';

	/**
	 * Kolom password dengan tombol "tampilkan/sembunyikan". Atribut lain (id, name, autocomplete, aria-*, ...)
	 * diteruskan apa adanya ke <input>; `type` diatur komponen ini.
	 */
	let {
		value = $bindable(),
		class: klass = '',
		...rest
	}: Omit<HTMLInputAttributes, 'type'> = $props();
	let shown = $state(false);
</script>

<div class="relative">
	<input {...rest} bind:value type={shown ? 'text' : 'password'} class="{klass} !pr-12" />
	<button
		type="button"
		onclick={() => (shown = !shown)}
		class="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-smoke transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
		aria-label={shown ? 'Sembunyikan password' : 'Tampilkan password'}
		aria-pressed={shown}
		title={shown ? 'Sembunyikan password' : 'Tampilkan password'}
	>
		{#if shown}<EyeOff size={18} aria-hidden="true" />{:else}<Eye
				size={18}
				aria-hidden="true"
			/>{/if}
	</button>
</div>
