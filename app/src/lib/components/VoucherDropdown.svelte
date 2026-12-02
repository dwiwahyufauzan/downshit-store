<script lang="ts">
	import { formatRupiah } from '#lib/utils/format';
	import { promoCondition, promoExpiry, promoHeadline } from '#lib/utils/promo';
	import type { VoucherOption } from '#lib/utils/voucher-options';
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Ticket from '@lucide/svelte/icons/ticket';

	export type VoucherGroup = {
		key: 'shipping' | 'items';
		/** nama kategori di dropdown, mis. "Gratis ongkir" / "Voucher event" */
		title: string;
		options: VoucherOption[];
		/** kode terpilih di kategori ini (null = tidak ada) */
		value: string | null;
		/** kode pilihan otomatis terbaik (diberi penanda "Terbaik") */
		best: string | null;
		/** bila diisi, seluruh kategori dinonaktifkan dengan alasan ini (mis. voucher pribadi sedang dipakai) */
		locked?: string | null;
	};

	/**
	 * Dropdown pilihan voucher BERKATEGORI (Gratis ongkir · Voucher event). Tiap kategori boleh punya satu pilihan
	 * (voucher ongkir bisa digabung dengan voucher event); klik pilihan yang sudah terpilih untuk melepasnya.
	 * Panel tetap terbuka agar kedua kategori bisa dipilih sekaligus. Keyboard: ↑/↓ pindah, Enter/Spasi memilih,
	 * Esc menutup.
	 */
	let {
		id = 'voucher-dropdown',
		groups,
		onselect
	}: {
		id?: string;
		groups: VoucherGroup[];
		onselect: (key: 'shipping' | 'items', code: string | null) => void;
	} = $props();

	let open = $state(false);
	let active = $state(-1);
	let root = $state<HTMLDivElement>();
	let trigger = $state<HTMLButtonElement>();

	// semua baris pilihan berurutan (untuk navigasi keyboard)
	type Row = { g: VoucherGroup; o: VoucherOption };
	const rows = $derived<Row[]>(groups.flatMap((g) => g.options.map((o) => ({ g, o }))));
	const enabled = (r: Row) => r.o.eligible && !r.g.locked;
	const picked = $derived(
		groups.flatMap((g) => {
			const o = g.options.find((x) => x.code === g.value && x.eligible);
			return o && !g.locked ? [{ g, o }] : [];
		})
	);
	const total = $derived(groups.reduce((n, g) => n + g.options.length, 0));
	const saving = $derived(picked.reduce((n, p) => n + (p.o.discount ?? 0), 0));

	function choose(r: Row) {
		if (!enabled(r)) return;
		// klik pilihan yang sedang terpilih = lepas
		onselect(r.g.key, r.g.value === r.o.code ? null : r.o.code);
	}
	function move(step: number) {
		if (rows.length === 0) return;
		let i = active;
		for (let n = 0; n < rows.length; n++) {
			i = (i + step + rows.length) % rows.length;
			if (enabled(rows[i])) {
				active = i;
				return;
			}
		}
	}
	function onkey(e: KeyboardEvent) {
		if (!open) {
			if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
				e.preventDefault();
				open = true;
				active = -1;
				move(1);
			}
			return;
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			open = false;
			trigger?.focus();
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			move(1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			move(-1);
		} else if ((e.key === 'Enter' || e.key === ' ') && active >= 0 && rows[active]) {
			e.preventDefault();
			choose(rows[active]);
		}
	}
	function outside(e: PointerEvent) {
		if (open && root && !root.contains(e.target as Node)) open = false;
	}
	const rowIndex = (g: VoucherGroup, o: VoucherOption) =>
		rows.findIndex((r) => r.g.key === g.key && r.o.id === o.id);
</script>

<svelte:window onpointerdown={outside} />

<div class="relative" bind:this={root} data-testid="voucher-dropdown">
	<span id="{id}-label" class="label">Voucher</span>
	<button
		bind:this={trigger}
		type="button"
		{id}
		class="flex w-full items-center justify-between gap-3 border border-line bg-paper px-3 py-3 text-left text-sm transition-colors hover:border-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-60"
		aria-haspopup="listbox"
		aria-expanded={open}
		aria-controls="{id}-panel"
		aria-labelledby="{id}-label {id}"
		disabled={total === 0}
		onclick={() => (open = !open)}
		onkeydown={onkey}
	>
		<span class="flex min-w-0 items-center gap-2.5">
			<Ticket size={16} class="shrink-0 text-smoke" aria-hidden="true" />
			{#if picked.length > 0}
				<span class="min-w-0">
					<span class="block truncate font-semibold">
						{picked.map((p) => promoHeadline(p.o)).join(' + ')}
					</span>
					<span class="block truncate text-xs text-smoke">
						{picked.map((p) => p.o.code).join(', ')} · hemat {formatRupiah(saving)}
					</span>
				</span>
			{:else if total === 0}
				<span class="text-smoke">Tidak ada voucher tersedia</span>
			{:else}
				<span class="text-smoke">Pilih voucher · {total} tersedia</span>
			{/if}
		</span>
		<ChevronDown
			size={16}
			class="shrink-0 text-smoke transition-transform {open ? 'rotate-180' : ''}"
			aria-hidden="true"
		/>
	</button>

	{#if open}
		<div
			id="{id}-panel"
			class="absolute z-30 mt-1 max-h-[28rem] w-full overflow-auto border border-ink bg-paper shadow-xl"
		>
			{#each groups as g (g.key)}
				<div role="group" aria-labelledby="{id}-g-{g.key}" data-testid="voucher-group-{g.key}">
					<p
						id="{id}-g-{g.key}"
						class="border-b border-line bg-mist px-3 py-2 text-[11px] font-bold tracking-[0.14em] uppercase"
					>
						{g.title}
					</p>
					{#if g.locked}
						<p class="border-b border-line px-3 py-3 text-xs text-warn">{g.locked}</p>
					{/if}
					<ul role="listbox" aria-labelledby="{id}-g-{g.key}" aria-label={g.title}>
						{#each g.options as o (o.id)}
							{@const on = g.value === o.code && o.eligible && !g.locked}
							{@const ok = o.eligible && !g.locked}
							{@const idx = rowIndex(g, o)}
							<li
								role="option"
								aria-selected={on}
								aria-disabled={!ok}
								class="flex cursor-pointer items-start gap-3 border-b border-line px-3 py-3 last:border-b-0 {idx ===
								active
									? 'bg-mist'
									: ''} {ok ? '' : 'cursor-not-allowed opacity-55'}"
								onpointerenter={() => ok && (active = idx)}
								onclick={() => choose({ g, o })}
								onkeydown={() => {}}
							>
								<span
									class="mt-0.5 flex size-4 shrink-0 items-center justify-center border border-ink {on
										? 'bg-ink text-paper'
										: ''}"
								>
									{#if on}<Check size={12} aria-hidden="true" />{/if}
								</span>
								<span class="min-w-0 flex-1">
									<span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
										<span class="text-sm font-semibold">{promoHeadline(o)}</span>
										{#if o.code === g.best && o.eligible}<span class="badge badge-ink">Terbaik</span
											>{/if}
									</span>
									<span class="block text-xs text-smoke">
										<span class="font-mono tracking-[0.08em]">{o.code}</span> · {promoCondition(o)}
									</span>
									<span class="block text-xs text-smoke">{promoExpiry(o.endsAt)}</span>
									{#if o.eligible && !g.locked}
										<span class="mt-0.5 block text-xs font-semibold text-ok">
											{o.kind === 'shipping' ? 'Potongan ongkir' : 'Hemat'}
											{formatRupiah(o.discount ?? 0)}
										</span>
									{:else if !o.eligible && o.reason}
										<span class="mt-0.5 block text-xs text-warn">{o.reason}</span>
									{/if}
								</span>
							</li>
						{:else}
							<li class="px-3 py-3 text-xs text-smoke">Belum ada voucher di kategori ini.</li>
						{/each}
					</ul>
				</div>
			{/each}

			<div
				class="sticky bottom-0 flex items-center justify-between gap-3 border-t border-line bg-paper p-3"
			>
				<button
					type="button"
					class="text-xs font-semibold underline underline-offset-4 disabled:opacity-40"
					disabled={picked.length === 0}
					onclick={() => groups.forEach((g) => g.value !== null && onselect(g.key, null))}
				>
					Lepas semua
				</button>
				<button type="button" class="btn btn-sm btn-primary" onclick={() => (open = false)}>
					Selesai
				</button>
			</div>
		</div>
	{/if}
</div>
