<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PromoProductPicker from '#lib/components/PromoProductPicker.svelte';
	import { formatRupiah, formatDate } from '#lib/utils/format';
	import { MAX_PROMO_PERCENT, promoPriceOf } from '#lib/utils/promo-price';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Init = {
		productId?: number | string | null;
		type?: string;
		value?: number | string;
		startsOn?: string;
		endsOn?: string;
		isActive?: boolean;
	};
	// tanggal WIB (YYYY-MM-DD) dari waktu ISO UTC tersimpan
	const ymd = (iso: string | null) =>
		iso ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(new Date(iso)) : '';
	// batas akhir disimpan 23:59:59.999 WIB; tampilkan tanggalnya, bukan hari berikutnya
	const init = $derived(
		((form?.values as Init | undefined) ??
			(data.editing
				? {
						productId: data.editing.productId,
						type: data.editing.type,
						value: data.editing.value,
						startsOn: ymd(data.editing.startsAt),
						endsOn: ymd(data.editing.endsAt),
						isActive: data.editing.isActive
					}
				: { type: 'percent', isActive: true })) as Init
	);
	const editId = $derived(data.editing?.id ?? (form as { id?: number | null } | null)?.id ?? null);
	const errs = $derived((form?.errors ?? {}) as Record<string, string[] | undefined>);
	const err = (f: string) => errs[f]?.[0];

	// pratinjau harga promo di formulir (rumus yang sama dengan server)
	let typeSel = $state<string | null>(null);
	let valueIn = $state<string | null>(null);
	let picked = $state<number[]>([]);
	$effect(() => {
		void init;
		typeSel = null;
		valueIn = null;
		picked = ((form?.values as { productIds?: string[] } | undefined)?.productIds ?? [])
			.map(Number)
			.filter((n) => Number.isInteger(n) && n > 0);
	});
	const type = $derived((typeSel ?? init.type ?? 'percent') as 'percent' | 'fixed');
	const valueNum = $derived(Number(valueIn ?? init.value ?? 0));
	// pratinjau untuk mode ubah (satu produk); mode tambah memakai pratinjau di tiap kartu produk
	const baseProduct = $derived(
		data.editing ? { name: data.editing.productName, price: data.editing.normalPrice } : null
	);
	const preview = $derived(
		baseProduct && valueNum > 0 ? promoPriceOf(baseProduct.price, { type, value: valueNum }) : null
	);
	const rule = $derived(valueNum > 0 ? { type, value: valueNum } : null);

	const STATUS: Record<string, { text: string; cls: string }> = {
		aktif: { text: 'Aktif', cls: 'badge-ink' },
		terjadwal: { text: 'Terjadwal', cls: 'badge-outline' },
		berakhir: { text: 'Berakhir', cls: 'badge-muted' },
		nonaktif: { text: 'Nonaktif', cls: 'badge-muted' }
	};
</script>

<svelte:head>
	<title>Promo Produk - Admin Downshit</title>
</svelte:head>

<div>
	<PageHeader title="Promo produk" meta="{data.stats.aktif} aktif · {data.stats.total} promo" />
	<p class="mt-3 max-w-3xl text-sm text-smoke">
		Masukkan produk ke daftar promo: di katalog dan keranjang harganya tampil sebagai harga promo
		dengan harga normal dicoret, lalu kembali normal otomatis saat periode habis. Harga promo
		dikunci saat pesanan dibuat. <strong class="text-ink"
			>Paket bundling dan produk isinya tidak bisa dipromo.</strong
		>
		Produk promo tidak ikut voucher diskon, tetapi tetap bisa memakai voucher gratis ongkir.
	</p>

	{#if form?.message}
		<div class="mt-6">
			<Alert type={form.success ? 'success' : 'error'} message={form.message} />
		</div>
	{/if}

	<div class="mt-6 space-y-6">
		<section class="panel">
			<div class="mb-5 flex flex-wrap items-center justify-between gap-3">
				<h2 class="panel-title">
					{data.editing
						? `Ubah promo: ${data.editing.productName}`
						: 'Tambah produk ke promo (bisa banyak sekaligus)'}
				</h2>
				{#if data.editing}<a href="/admin/promo" class="chip">Batal ubah</a>{/if}
			</div>

			{#key `${data.editing?.id ?? 'baru'}-${form?.values ? 'x' : ''}`}
				<form method="POST" action="?/simpan" use:enhance class="grid gap-5 md:grid-cols-2">
					{#if editId}<input type="hidden" name="id" value={editId} />{/if}

					<div class="md:col-span-2">
						<span class="label">Produk</span>
						{#if data.editing}
							<p class="text-sm font-semibold">
								{data.editing.productName}
								<span class="font-normal text-smoke"
									>· harga normal {formatRupiah(data.editing.normalPrice)}</span
								>
							</p>
						{:else}
							<PromoProductPicker products={data.eligible} bind:selected={picked} {rule} />
							<p class="hint">
								Pilih satu atau banyak produk; semuanya memakai potongan & periode yang sama. Hanya
								produk aktif yang belum punya promo dan bukan isi paket bundling
								{#if data.bundledCount > 0}({data.bundledCount} produk disembunyikan karena ada di paket
									bundling){/if}.
							</p>
						{/if}
						{#if err('productId')}<p class="field-error">{err('productId')}</p>{/if}
					</div>

					<div>
						<label for="type" class="label">Jenis potongan</label>
						<select
							id="type"
							name="type"
							value={type}
							onchange={(e) => (typeSel = e.currentTarget.value)}
						>
							<option value="percent">Persen (%)</option>
							<option value="fixed">Nominal (Rp)</option>
						</select>
					</div>
					<div>
						<label for="value" class="label">
							{type === 'percent'
								? `Persen potongan (maks. ${MAX_PROMO_PERCENT})`
								: 'Potongan (Rp)'}
						</label>
						<input
							id="value"
							name="value"
							type="number"
							min="1"
							required
							value={init.value ?? ''}
							oninput={(e) => (valueIn = e.currentTarget.value)}
						/>
						{#if err('value')}<p class="field-error">{err('value')}</p>{/if}
					</div>

					<div class="md:col-span-2" data-testid="promo-preview">
						{#if baseProduct && preview !== null}
							<p class="text-sm">
								Pratinjau:
								<span class="price-old">{formatRupiah(baseProduct.price)}</span>
								→ <strong class="text-sale">{formatRupiah(preview)}</strong>
								<span class="text-smoke">
									(hemat {formatRupiah(baseProduct.price - preview)})
								</span>
							</p>
						{:else if baseProduct && valueNum > 0}
							<p class="text-xs text-danger">
								Potongan ini tidak menghasilkan harga promo yang valid (harus lebih murah dan
								minimal Rp 1.000).
							</p>
						{/if}
					</div>

					<div>
						<label for="startsOn" class="label">Mulai (opsional, WIB)</label>
						<input id="startsOn" name="startsOn" type="date" value={init.startsOn ?? ''} />
						{#if err('startsOn')}<p class="field-error">{err('startsOn')}</p>{/if}
					</div>
					<div>
						<label for="endsOn" class="label">Berakhir (opsional, WIB)</label>
						<input id="endsOn" name="endsOn" type="date" value={init.endsOn ?? ''} />
						<p class="hint">Sampai akhir hari itu. Kosongkan bila tanpa batas waktu.</p>
						{#if err('endsOn')}<p class="field-error">{err('endsOn')}</p>{/if}
					</div>

					<label class="flex items-center gap-3 md:col-span-2">
						<input
							type="checkbox"
							name="isActive"
							checked={init.isActive ?? true}
							class="accent-ink"
						/>
						<span class="text-sm font-semibold">Promo aktif</span>
					</label>

					<div class="md:col-span-2">
						<button type="submit" class="btn btn-primary">
							{data.editing
								? 'Simpan perubahan'
								: picked.length > 1
									? `Tambah ${picked.length} produk ke promo`
									: 'Tambah ke promo'}
						</button>
					</div>
				</form>
			{/key}
		</section>

		<section>
			<h2 class="panel-title mb-3">Daftar promo produk</h2>
			{#if data.promos.length === 0}
				<EmptyState
					title="Belum ada produk promo"
					description="Pilih produk di formulir di atas untuk memasukkannya ke daftar promo."
				/>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					tabindex="0"
					role="region"
					aria-label="Tabel data (geser untuk melihat kolom lain)"
					class="table-wrap"
				>
					<table class="data-table" data-testid="promo-table">
						<thead>
							<tr>
								<th>Produk</th>
								<th class="text-right">Harga normal</th>
								<th class="text-right">Harga promo</th>
								<th>Periode</th>
								<th>Status</th>
								<th class="text-right">Aksi</th>
							</tr>
						</thead>
						<tbody>
							{#each data.promos as p (p.id)}
								<tr>
									<td class="font-semibold">
										<a href="/produk/{p.productSlug}" class="hover:underline">{p.productName}</a>
									</td>
									<td class="text-right tabular-nums">{formatRupiah(p.normalPrice)}</td>
									<td class="text-right tabular-nums">
										{#if p.promoPrice !== null}
											<span class="font-semibold">{formatRupiah(p.promoPrice)}</span>
											<span class="block text-xs text-smoke">
												{p.type === 'percent' ? `−${p.value}%` : `−${formatRupiah(p.value)}`}
											</span>
										{:else}
											<span class="text-xs text-smoke">tidak menurunkan harga</span>
										{/if}
									</td>
									<td class="text-xs whitespace-nowrap">
										{p.startsAt ? formatDate(p.startsAt) : 'Sekarang'} →
										{p.endsAt ? formatDate(p.endsAt) : 'tanpa batas'}
									</td>
									<td><span class="badge {STATUS[p.status].cls}">{STATUS[p.status].text}</span></td>
									<td>
										<div class="flex flex-wrap justify-end gap-2">
											<a href="/admin/promo?ubah={p.id}" class="btn btn-tool">Ubah</a>
											<form method="POST" action="?/toggle" use:enhance>
												<input type="hidden" name="id" value={p.id} />
												<input type="hidden" name="active" value={p.isActive ? '0' : '1'} />
												<button type="submit" class="btn btn-tool">
													{p.isActive ? 'Nonaktifkan' : 'Aktifkan'}
												</button>
											</form>
											<form
												method="POST"
												action="?/hapus"
												use:enhance
												onsubmit={(e) => {
													if (
														!confirm(
															`Keluarkan ${p.productName} dari promo? Harganya kembali normal.`
														)
													)
														e.preventDefault();
												}}
											>
												<input type="hidden" name="id" value={p.id} />
												<button type="submit" class="btn btn-tool btn-quiet-danger">Hapus</button>
											</form>
										</div>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</section>
	</div>
</div>
