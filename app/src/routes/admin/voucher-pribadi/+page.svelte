<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { formatRupiah } from '#lib/utils/format';
	import { promoCondition, promoHeadline } from '#lib/utils/promo';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	type Init = {
		id?: number | null;
		name?: string;
		kind?: string;
		thresholdAmount?: number | string | null;
		repeat?: boolean;
		type?: string;
		value?: number | string;
		minSubtotal?: number | string;
		maxDiscount?: number | string | null;
		validDays?: number | string;
		isActive?: boolean;
	};
	const blank: Init = {
		kind: 'welcome',
		type: 'percent',
		minSubtotal: 0,
		validDays: 30,
		repeat: false,
		isActive: true
	};
	// nilai awal form: isian terakhir bila validasi gagal, aturan yang sedang diubah, atau bawaan
	const init = $derived(((form?.values as Init | undefined) ?? data.editing ?? blank) as Init);
	const editId = $derived(data.editing?.id ?? (form as { id?: number | null } | null)?.id ?? null);

	// pilihan pengguna di form menimpa nilai awal sampai nilai awal berganti
	let kindSel = $state<string | null>(null);
	let typeSel = $state<string | null>(null);
	$effect(() => {
		void init;
		kindSel = null;
		typeSel = null;
	});
	const kind = $derived(kindSel ?? init.kind ?? 'welcome');
	const type = $derived(typeSel ?? init.type ?? 'percent');

	const errs = $derived((form?.errors ?? {}) as Record<string, string[] | undefined>);
	const err = (f: string) => errs[f]?.[0];
</script>

<svelte:head>
	<title>Voucher Pribadi - Admin Downshit</title>
</svelte:head>

<div>
	<PageHeader title="Voucher pribadi" meta="{data.rules.length} aturan" />
	<p class="mt-3 max-w-3xl text-sm text-smoke">
		Voucher pribadi hanya bisa dipakai oleh pemiliknya (sekali pakai, ada masa berlaku).
		<strong class="text-ink">Pengguna baru</strong> mengklaimnya sendiri satu kali lewat halaman
		Voucher saya (hanya yang belum pernah berbelanja); <strong class="text-ink">pencapaian</strong>
		diterbitkan otomatis ketika <strong class="text-ink">total uang yang dibelanjakan</strong> pada
		pesanan yang sudah <em>selesai</em> melewati targetnya. Hanya pesanan yang melewati target yang
		memicu hadiah, jadi pelanggan lama tidak tiba-tiba menerima banyak voucher. Voucher umum
		dikelola di
		<a href="/admin/voucher" class="link font-semibold text-ink">Voucher & promo</a>.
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
					{data.editing ? `Ubah aturan: ${data.editing.name}` : 'Buat aturan baru'}
				</h2>
				{#if data.editing}
					<a href="/admin/voucher-pribadi" class="chip">Batal ubah</a>
				{/if}
			</div>

			{#key `${data.editing?.id ?? 'baru'}-${form?.values ? 'x' : ''}`}
				<form method="POST" action="?/simpan" use:enhance class="grid gap-5 md:grid-cols-2">
					{#if editId}<input type="hidden" name="id" value={editId} />{/if}

					<div class="md:col-span-2">
						<label for="name" class="label">Nama aturan</label>
						<input
							id="name"
							name="name"
							type="text"
							required
							value={init.name ?? ''}
							maxlength="80"
						/>
						{#if err('name')}<p class="field-error">{err('name')}</p>{/if}
					</div>

					<div>
						<label for="kind" class="label">Jenis</label>
						<select
							id="kind"
							name="kind"
							value={kind}
							onchange={(e) => (kindSel = e.currentTarget.value)}
						>
							<option value="welcome">Pengguna baru (diklaim sendiri)</option>
							<option value="milestone">Pencapaian belanja (total uang yang dibelanjakan)</option>
						</select>
						{#if err('kind')}<p class="field-error">{err('kind')}</p>{/if}
					</div>

					{#if kind === 'milestone'}
						<div>
							<label for="thresholdAmount" class="label">Target total belanja (Rp)</label>
							<input
								id="thresholdAmount"
								name="thresholdAmount"
								type="number"
								min="10000"
								step="1000"
								value={init.thresholdAmount ?? ''}
							/>
							<p class="hint">
								Total uang yang sudah dibelanjakan pelanggan pada pesanan selesai (nilai produk
								setelah diskon, tanpa ongkir).
							</p>
							{#if err('thresholdAmount')}<p class="field-error">{err('thresholdAmount')}</p>{/if}
						</div>
						<label class="flex items-start gap-3 md:col-span-2">
							<input
								type="checkbox"
								name="repeat"
								checked={Boolean(init.repeat)}
								class="mt-0.5 accent-ink"
							/>
							<span>
								<span class="block text-sm font-semibold">Berulang</span>
								<span class="hint mt-0.5! block">
									Hadiah diberikan lagi dengan target yang makin tinggi: target pertama sebesar
									nilai di atas, lalu celahnya melebar tiap hadiah (mis. Rp 500.000 → Rp 1.500.000 →
									Rp 3.000.000). Kosongkan untuk hadiah sekali saja.
								</span>
							</span>
						</label>
					{/if}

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
						<label for="value" class="label">Nilai potongan</label>
						<input
							id="value"
							name="value"
							type="number"
							min="1"
							required
							value={init.value ?? ''}
						/>
						{#if err('value')}<p class="field-error">{err('value')}</p>{/if}
					</div>

					{#if type === 'percent'}
						<div>
							<label for="maxDiscount" class="label">Batas potongan (Rp, opsional)</label>
							<input
								id="maxDiscount"
								name="maxDiscount"
								type="number"
								min="1"
								value={init.maxDiscount ?? ''}
							/>
							{#if err('maxDiscount')}<p class="field-error">{err('maxDiscount')}</p>{/if}
						</div>
					{/if}
					<div>
						<label for="minSubtotal" class="label">Minimal belanja (Rp)</label>
						<input
							id="minSubtotal"
							name="minSubtotal"
							type="number"
							min="0"
							required
							value={init.minSubtotal ?? 0}
						/>
						<p class="hint">
							Dihitung dari produk yang berhak voucher (bundling & eksklusif tidak).
						</p>
						{#if err('minSubtotal')}<p class="field-error">{err('minSubtotal')}</p>{/if}
					</div>
					<div>
						<label for="validDays" class="label">Masa berlaku (hari)</label>
						<input
							id="validDays"
							name="validDays"
							type="number"
							min="1"
							max="365"
							required
							value={init.validDays ?? 30}
						/>
						<p class="hint">Dihitung sejak voucher diterbitkan.</p>
						{#if err('validDays')}<p class="field-error">{err('validDays')}</p>{/if}
					</div>

					<label class="flex items-center gap-3 md:col-span-2">
						<input
							type="checkbox"
							name="isActive"
							checked={init.isActive ?? true}
							class="accent-ink"
						/>
						<span class="text-sm font-semibold">Aturan aktif (menerbitkan voucher baru)</span>
					</label>

					<div class="md:col-span-2">
						<button type="submit" class="btn btn-primary">
							{data.editing ? 'Simpan perubahan' : 'Buat aturan'}
						</button>
					</div>
				</form>
			{/key}
		</section>

		<section>
			<h2 class="panel-title mb-3">Aturan terpasang</h2>
			{#if data.rules.length === 0}
				<EmptyState
					title="Belum ada aturan voucher pribadi"
					description="Pasang aturan bawaan (voucher selamat datang + hadiah pelanggan setia) lalu sesuaikan, atau buat sendiri lewat formulir di atas."
				/>
				{#if data.canInstallDefaults}
					<form method="POST" action="?/pasangBawaan" use:enhance class="mt-4">
						<button type="submit" class="btn btn-primary">Pasang aturan bawaan</button>
					</form>
				{/if}
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					tabindex="0"
					role="region"
					aria-label="Tabel data (geser untuk melihat kolom lain)"
					class="table-wrap"
				>
					<table class="data-table" data-testid="rules-table">
						<thead>
							<tr>
								<th>Aturan</th>
								<th>Pemicu</th>
								<th>Hadiah</th>
								<th class="text-right">Diterbitkan / dipakai</th>
								<th>Status</th>
								<th class="text-right">Aksi</th>
							</tr>
						</thead>
						<tbody>
							{#each data.rules as r (r.id)}
								<tr>
									<td class="font-semibold">{r.name}</td>
									<td class="text-xs">
										{#if r.kind === 'welcome'}
											Diklaim pengguna baru
										{:else}
											{r.repeat
												? `Berulang, mulai ${formatRupiah(r.thresholdAmount ?? 0)} (target naik)`
												: `Total belanja ${formatRupiah(r.thresholdAmount ?? 0)}`}
										{/if}
									</td>
									<td class="text-xs">
										<span class="font-semibold"
											>{promoHeadline({ type: r.type, value: r.value })}</span
										><br />
										<span class="text-smoke">{promoCondition(r)} · {r.validDays} hari</span>
									</td>
									<td class="text-right tabular-nums">{r.granted} / {r.used}</td>
									<td>
										{#if r.isActive}
											<span class="badge badge-ink">Aktif</span>
										{:else}
											<span class="badge badge-muted">Nonaktif</span>
										{/if}
									</td>
									<td>
										<div class="flex justify-end gap-2">
											<a href="/admin/voucher-pribadi?ubah={r.id}" class="btn btn-tool">Ubah</a>
											<form method="POST" action="?/toggle" use:enhance>
												<input type="hidden" name="id" value={r.id} />
												<input type="hidden" name="active" value={r.isActive ? '0' : '1'} />
												<button type="submit" class="btn btn-tool">
													{r.isActive ? 'Nonaktifkan' : 'Aktifkan'}
												</button>
											</form>
											<form
												method="POST"
												action="?/hapus"
												use:enhance
												onsubmit={(e) => {
													if (!confirm(`Hapus aturan "${r.name}"?`)) e.preventDefault();
												}}
											>
												<input type="hidden" name="id" value={r.id} />
												<button
													type="submit"
													class="btn btn-tool btn-quiet-danger"
													disabled={r.granted > 0}
													title={r.granted > 0
														? 'Sudah menerbitkan voucher: nonaktifkan saja'
														: 'Hapus aturan'}>Hapus</button
												>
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
