<script lang="ts">
	import { enhance } from '$app/forms';
	import Alert from '#lib/components/Alert.svelte';
	import Breadcrumb from '#lib/components/Breadcrumb.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { formatRupiah } from '#lib/utils/format';
	import { promoCondition, promoExpiry, promoHeadline } from '#lib/utils/promo';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import Gift from '@lucide/svelte/icons/gift';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const active = $derived(data.vouchers.filter((v) => v.state === 'aktif'));
	const history = $derived(data.vouchers.filter((v) => v.state !== 'aktif'));

	let copied = $state('');
	async function copy(code: string) {
		try {
			await navigator.clipboard.writeText(code);
			copied = code;
			setTimeout(() => (copied = copied === code ? '' : copied), 1800);
		} catch {
			/* clipboard tidak tersedia: kode tetap terlihat di kartu */
		}
	}

	const STATE_LABEL: Record<string, string> = {
		terpakai: 'Sudah dipakai',
		kedaluwarsa: 'Kedaluwarsa',
		nonaktif: 'Tidak aktif'
	};

	/** Kemajuan di putaran sekarang (aturan berulang: dihitung sejak target terakhir yang terlewati). */
	const cyclePct = (r: (typeof data.progress.rules)[number]) => {
		if (r.received) return 100;
		const done = Math.max(0, data.progress.totalSpend - r.prevAt);
		return Math.min(100, Math.round((done / (r.nextAt - r.prevAt)) * 100));
	};
	const rewardText = (r: (typeof data.progress.rules)[number]) =>
		r.type === 'percent'
			? `Diskon ${r.value}%${r.maxDiscount ? ` (maks. ${formatRupiah(r.maxDiscount)})` : ''}`
			: `Potongan ${formatRupiah(r.value)}`;
</script>

<svelte:head>
	<title>Voucher Saya – Downshit Store</title>
</svelte:head>

<div class="container-shop py-6 sm:py-8">
	<Breadcrumb items={[{ label: 'Pengaturan akun', href: '/profil' }, { label: 'Voucher saya' }]} />

	<PageHeader title="Voucher saya" meta="{active.length} voucher aktif" />

	{#if form?.message}
		<div class="mt-6">
			<Alert type={form.success ? 'success' : 'error'} message={form.message} />
		</div>
	{/if}

	{#if data.justRegistered && data.claimable.length > 0 && !form?.message}
		<div class="mt-6">
			<Alert
				type="success"
				message="Selamat datang di Downshit! Ada voucher selamat datang untukmu. Klaim di bawah, lalu pakai saat checkout."
			/>
		</div>
	{/if}

	{#if data.claimable.length > 0}
		<section class="mt-8" aria-labelledby="voucher-klaim">
			<h2 id="voucher-klaim" class="panel-title">Bisa kamu klaim</h2>
			<ul class="mt-4 grid gap-4 md:grid-cols-2" data-testid="voucher-klaim">
				{#each data.claimable as c (c.ruleId)}
					<li class="border-2 border-dashed border-ink bg-mist/40 p-5" data-testid="klaim-card">
						<p class="eyebrow">{c.name}</p>
						<p class="display mt-2 text-3xl">{promoHeadline(c)}</p>
						<p class="mt-1 text-xs text-smoke">
							{promoCondition(c)} · berlaku {c.validDays} hari setelah diklaim
						</p>
						<form method="POST" action="?/klaim" use:enhance class="mt-4">
							<input type="hidden" name="ruleId" value={c.ruleId} />
							<button type="submit" class="btn btn-primary btn-block">Klaim voucher</button>
						</form>
					</li>
				{/each}
			</ul>
			<p class="mt-3 text-xs text-smoke">
				Voucher selamat datang hanya untuk pengguna baru yang belum pernah berbelanja, dan bisa
				diklaim satu kali.
			</p>
		</section>
	{/if}

	<!-- Bagian kosong disembunyikan bila ada voucher yang bisa diklaim (kartu klaim sudah menjadi ajakannya) -->
	{#if active.length > 0 || data.claimable.length === 0}
		<section class="mt-8" aria-labelledby="voucher-aktif">
			<h2 id="voucher-aktif" class="panel-title">Voucher aktif</h2>

			{#if active.length === 0}
				<div class="mt-4">
					<EmptyState
						title="Belum ada voucher aktif"
						description="Pengguna baru bisa mengklaim voucher selamat datang, dan belanjamu yang mencapai target tertentu akan menghadiahkan voucher. Lihat misinya di bawah."
						actionUrl="/produk"
						actionLabel="Mulai belanja"
					/>
				</div>
			{:else}
				<ul class="mt-4 grid gap-4 md:grid-cols-2" data-testid="voucher-aktif">
					{#each active as v (v.id)}
						<li class="border border-ink bg-paper p-5" data-testid="voucher-card">
							<p class="eyebrow">{v.description ?? 'Voucher pribadi'}</p>
							<p class="display mt-2 text-3xl">{promoHeadline(v)}</p>
							<p class="mt-1 text-xs text-smoke">{promoCondition(v)}</p>

							<div
								class="mt-4 flex items-center justify-between gap-3 border border-dashed border-line px-3 py-2"
							>
								<span
									class="font-mono text-sm font-bold tracking-[0.18em]"
									data-testid="voucher-code">{v.code}</span
								>
								<button
									type="button"
									class="inline-flex items-center gap-1.5 text-xs font-semibold underline underline-offset-4"
									onclick={() => copy(v.code)}
									aria-label="Salin kode {v.code}"
								>
									{#if copied === v.code}
										<Check size={14} aria-hidden="true" /> Tersalin
									{:else}
										<Copy size={14} aria-hidden="true" /> Salin
									{/if}
								</button>
							</div>

							<div
								class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-smoke"
							>
								<span class="font-semibold text-ink">{promoExpiry(v.endsAt)}</span>
								<a href="/keranjang" class="link text-xs font-semibold text-ink">Ke keranjang</a>
							</div>
						</li>
					{/each}
				</ul>
				<p class="mt-3 text-xs text-smoke">
					<strong class="text-ink">Cara pakai:</strong> salin kodenya, lalu ketik di kolom "Punya kode
					voucher?" saat checkout (voucher pribadi tidak muncul di daftar dropdown). Sekali pakai dan
					hanya bisa dipakai akunmu. Tidak bisa digabung dengan voucher event, tetapi voucher gratis ongkir
					tetap bisa. Berlaku untuk produk satuan; paket bundling, produk eksklusif, dan produk promo
					tidak ikut dipotong.
				</p>
			{/if}
		</section>
	{/if}

	{#if data.progress.rules.length > 0}
		<section class="mt-10" aria-labelledby="misi">
			<h2 id="misi" class="panel-title">Misi belanja</h2>
			<p class="mt-1 text-sm text-smoke">
				Total belanjamu sejauh ini
				<strong class="text-ink tabular-nums" data-testid="total-spend"
					>{formatRupiah(data.progress.totalSpend)}</strong
				>
				(nilai produk setelah diskon, tanpa ongkir, dari pesanan yang sudah selesai). Capai target berikut
				untuk mendapat voucher.
			</p>
			<ul class="mt-4 grid gap-4 md:grid-cols-2" data-testid="misi-list">
				{#each data.progress.rules as r (r.ruleId)}
					<li class="border border-line p-5">
						<div class="flex items-start justify-between gap-3">
							<div>
								<p class="text-sm font-bold">{r.name}</p>
								<p class="mt-0.5 text-xs text-smoke">
									{r.repeat
										? `Target berikutnya ${formatRupiah(r.nextAt)} (naik tiap hadiah)`
										: `Target belanja ${formatRupiah(r.thresholdAmount)}`}
									· hadiah {rewardText(r)}
								</p>
							</div>
							<Gift size={20} class="shrink-0 text-smoke" aria-hidden="true" />
						</div>
						<div
							class="mt-4 h-2 bg-mist"
							role="progressbar"
							aria-valuemin="0"
							aria-valuemax="100"
							aria-valuenow={cyclePct(r)}
							aria-label="Kemajuan {r.name}"
						>
							<div class="h-full bg-ink transition-all" style="width: {cyclePct(r)}%"></div>
						</div>
						<p class="mt-2 text-xs text-smoke">
							{#if r.received}
								<span class="font-semibold text-ink">Hadiah sudah kamu terima</span>
							{:else}
								<span class="font-semibold text-ink">Belanja {formatRupiah(r.remaining)} lagi</span>
								menuju voucher berikutnya (berlaku {r.validDays} hari setelah diterima)
							{/if}
						</p>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if history.length > 0}
		<section class="mt-10" aria-labelledby="riwayat-voucher">
			<h2 id="riwayat-voucher" class="panel-title">Riwayat voucher</h2>
			<ul class="mt-4 divide-y divide-line border-y border-line" data-testid="voucher-riwayat">
				{#each history as v (v.id)}
					<li class="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
						<div class="min-w-0">
							<span class="font-mono font-bold tracking-[0.14em] text-smoke">{v.code}</span>
							<span class="ml-2 text-xs text-smoke">{promoHeadline(v)}</span>
						</div>
						<span class="badge badge-muted">{STATE_LABEL[v.state] ?? v.state}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
