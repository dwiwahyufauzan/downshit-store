<script lang="ts">
	import { formatRupiah } from '#lib/utils/format';
	import { thumbOf } from '#lib/utils/image';
	import { promoPriceOf, type PromoRule } from '#lib/utils/promo-price';
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import X from '@lucide/svelte/icons/x';

	export type PickerProduct = {
		id: number;
		name: string;
		price: number;
		stock: number;
		imageUrl: string | null;
		categoryName: string | null;
	};

	/**
	 * Pemilih produk promo: dropdown berisi KARTU produk (foto, nama, harga) dengan tombol "Tambah"; produk yang
	 * ditambahkan masuk ke daftar terpilih (bisa banyak sekaligus) dan dikirim lewat input tersembunyi `productIds`.
	 * `rule` (jenis & nilai potongan di formulir) dipakai untuk pratinjau harga promo pada tiap kartu.
	 */
	let {
		products,
		selected = $bindable([]),
		rule = null
	}: {
		products: PickerProduct[];
		selected?: number[];
		rule?: PromoRule | null;
	} = $props();

	let open = $state(false);
	let q = $state('');
	let root = $state<HTMLDivElement>();
	let trigger = $state<HTMLButtonElement>();

	const shown = $derived(
		products.filter((p) => {
			const needle = q.trim().toLowerCase();
			return (
				!needle ||
				p.name.toLowerCase().includes(needle) ||
				(p.categoryName ?? '').toLowerCase().includes(needle)
			);
		})
	);
	const chosen = $derived(
		selected.map((id) => products.find((p) => p.id === id)).filter(Boolean) as PickerProduct[]
	);
	const isOn = (id: number) => selected.includes(id);
	const toggle = (id: number) =>
		(selected = isOn(id) ? selected.filter((x) => x !== id) : [...selected, id]);
	const addAllShown = () => (selected = [...new Set([...selected, ...shown.map((p) => p.id)])]);
	const promoOf = (p: PickerProduct) =>
		rule && rule.value > 0 ? promoPriceOf(p.price, rule) : null;

	function onkey(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.preventDefault();
			open = false;
			trigger?.focus();
		}
	}
	function outside(e: PointerEvent) {
		if (open && root && !root.contains(e.target as Node)) open = false;
	}
</script>

<svelte:window onpointerdown={outside} />

<div
	class="relative"
	bind:this={root}
	onkeydown={onkey}
	role="presentation"
	data-testid="promo-picker"
>
	{#each selected as id (id)}
		<input type="hidden" name="productIds" value={id} />
	{/each}

	<button
		bind:this={trigger}
		type="button"
		class="flex w-full items-center justify-between gap-3 border border-line bg-paper px-3 py-3 text-left text-sm transition-colors hover:border-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-controls="promo-picker-panel"
		onclick={() => (open = !open)}
	>
		<span>
			{#if selected.length === 0}
				<span class="text-smoke">Pilih produk untuk promo…</span>
			{:else}
				<strong>{selected.length} produk dipilih</strong>
			{/if}
			<span class="ml-2 text-xs text-smoke">({products.length} produk tersedia)</span>
		</span>
		<ChevronDown
			size={16}
			class="shrink-0 text-smoke transition-transform {open ? 'rotate-180' : ''}"
			aria-hidden="true"
		/>
	</button>

	{#if open}
		<div
			id="promo-picker-panel"
			role="dialog"
			aria-label="Pilih produk promo"
			class="absolute z-30 mt-1 w-full border border-ink bg-paper shadow-xl"
		>
			<div class="flex items-center gap-2 border-b border-line p-3">
				<Search size={16} class="shrink-0 text-smoke" aria-hidden="true" />
				<input
					type="search"
					bind:value={q}
					placeholder="Cari nama produk atau kategori"
					aria-label="Cari produk"
					class="border-0! p-0! shadow-none!"
					data-testid="promo-picker-search"
				/>
				{#if shown.length > 0}
					<button type="button" class="chip shrink-0" onclick={addAllShown}>
						Tambah semua ({shown.length})
					</button>
				{/if}
			</div>

			<div class="max-h-[26rem] overflow-auto p-3">
				{#if shown.length === 0}
					<p class="py-8 text-center text-sm text-smoke">
						{products.length === 0
							? 'Tidak ada produk yang bisa dipromo (semua sudah promo atau menjadi isi paket bundling).'
							: 'Tidak ada produk yang cocok dengan pencarian.'}
					</p>
				{:else}
					<ul class="grid grid-cols-2 gap-3 md:grid-cols-3" data-testid="promo-picker-grid">
						{#each shown as p (p.id)}
							{@const on = isOn(p.id)}
							{@const promo = promoOf(p)}
							<li
								class="flex flex-col border p-2 {on ? 'border-ink bg-mist/60' : 'border-line'}"
								data-testid="promo-picker-card"
							>
								<div class="product-media aspect-square! bg-transparent! [&_img]:object-contain!">
									{#if p.imageUrl}
										<img src={thumbOf(p.imageUrl)} alt="" loading="lazy" />
									{:else}
										<div class="flex h-full w-full items-center justify-center">
											<span class="display text-lg text-ink/10">DOWNSHIT</span>
										</div>
									{/if}
								</div>
								<p class="mt-2 line-clamp-2 text-xs leading-snug font-semibold uppercase">
									{p.name}
								</p>
								{#if p.categoryName}<p class="eyebrow mt-0.5">{p.categoryName}</p>{/if}
								<p class="mt-1 text-xs">
									{#if promo !== null}
										<span class="price font-semibold text-sale">{formatRupiah(promo)}</span>
										<span class="price-old ml-1">{formatRupiah(p.price)}</span>
									{:else}
										<span class="price">{formatRupiah(p.price)}</span>
									{/if}
								</p>
								<p class="text-[11px] text-smoke">Stok {p.stock}</p>
								<button
									type="button"
									class="btn btn-sm mt-2 {on ? '' : 'btn-primary'}"
									aria-pressed={on}
									onclick={() => toggle(p.id)}
								>
									{#if on}<Check size={14} aria-hidden="true" /> Ditambahkan{:else}<Plus
											size={14}
											aria-hidden="true"
										/> Tambah{/if}
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="flex items-center justify-between gap-3 border-t border-line p-3">
				<span class="text-xs text-smoke">{selected.length} produk dipilih</span>
				<button type="button" class="btn btn-sm btn-primary" onclick={() => (open = false)}
					>Selesai</button
				>
			</div>
		</div>
	{/if}

	{#if chosen.length > 0}
		<ul class="mt-3 grid gap-2 sm:grid-cols-2" data-testid="promo-picker-selected">
			{#each chosen as p (p.id)}
				{@const promo = promoOf(p)}
				<li class="flex items-center gap-3 border border-line p-2">
					<div
						class="product-media aspect-square! w-12 shrink-0 bg-transparent! [&_img]:object-contain!"
					>
						{#if p.imageUrl}<img src={thumbOf(p.imageUrl)} alt="" />{/if}
					</div>
					<div class="min-w-0 flex-1">
						<p class="truncate text-xs font-semibold uppercase">{p.name}</p>
						<p class="text-xs">
							{#if promo !== null}
								<span class="font-semibold text-sale">{formatRupiah(promo)}</span>
								<span class="price-old ml-1">{formatRupiah(p.price)}</span>
							{:else}
								{formatRupiah(p.price)}
							{/if}
						</p>
					</div>
					<button
						type="button"
						class="flex size-8 shrink-0 items-center justify-center text-smoke hover:text-ink"
						aria-label="Hapus {p.name} dari pilihan"
						onclick={() => toggle(p.id)}
					>
						<X size={16} aria-hidden="true" />
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>
