<script lang="ts">
	import ProductCard from '#lib/components/ProductCard.svelte';
	import { reveal } from '#lib/actions/reveal';
	import { promoCondition, promoExpiry, promoHeadline, promoScarcity } from '#lib/utils/promo';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import Truck from '@lucide/svelte/icons/truck';
	import Percent from '@lucide/svelte/icons/percent';
	import type { PageData } from '../../../routes/$types';

	let {
		vouchers,
		products
	}: { vouchers: PageData['promos']; products: PageData['promoProducts'] } = $props();

	// Promo yang masa berlakunya habis saat halaman masih terbuka hilang tanpa muat ulang (cek tiap 15 detik)
	let clock = $state(Date.now());
	$effect(() => {
		const t = setInterval(() => (clock = Date.now()), 15_000);
		return () => clearInterval(t);
	});
	const live = $derived(vouchers.filter((v) => !v.endsAt || Date.parse(v.endsAt) > clock));

	let copied = $state('');
	async function copy(code: string) {
		try {
			await navigator.clipboard.writeText(code);
			copied = code;
			setTimeout(() => (copied = copied === code ? '' : copied), 1800);
		} catch {
			/* clipboard tidak tersedia: kode tetap terlihat di kupon */
		}
	}
</script>

<!-- Promo: kupon voucher + produk diskon. Latar merah = warna "diskon" di seluruh toko -->
{#if live.length > 0 || products.length > 0}
	<section class="relative overflow-hidden bg-red-700 text-white" aria-labelledby="promo-title">
		<div class="container-shop py-10 sm:py-14">
			<div class="mb-7 flex items-end justify-between gap-4 sm:mb-9">
				<div>
					<h2 id="promo-title" class="section-title mt-2.5 text-white">Lagi ada promo</h2>
				</div>
				<a
					href="/produk"
					class="more link hidden shrink-0 items-center gap-1.5 text-sm font-semibold sm:inline-flex"
				>
					Belanja sekarang <ArrowRight size={14} class="arrow" />
				</a>
			</div>

			{#if live.length > 0}
				<!-- Kupon voucher: kiri isi promo, kanan potongan kode (bergaris putus-putus) -->
				<ul
					use:reveal
					class="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
					data-testid="promo-showcase"
				>
					{#each live as v (v.code)}
						{@const scarce = promoScarcity(v.remaining)}
						<li
							class="ticket grid bg-paper text-ink transition-transform duration-300 hover:-translate-y-1"
						>
							<div class="flex min-w-0 flex-col gap-3 p-4 sm:p-5">
								<p
									class="flex items-center gap-2 text-[11px] font-semibold tracking-[0.16em] uppercase"
								>
									{#if v.kind === 'shipping'}
										<Truck size={14} aria-hidden="true" /> Ongkir
									{:else}
										<Percent size={14} aria-hidden="true" /> Voucher
									{/if}
									{#if scarce}
										<span class="badge badge-sale">{scarce}</span>
									{/if}
								</p>
								<p class="display text-[1.75rem] text-sale sm:text-4xl">{promoHeadline(v)}</p>
								{#if v.description}
									<p class="line-clamp-2 text-xs text-smoke">{v.description}</p>
								{/if}
								<p class="mt-auto text-[11px] leading-relaxed text-smoke">
									{promoCondition(v)}
									<span class="block font-semibold tracking-[0.1em] text-ink uppercase">
										{promoExpiry(v.endsAt, new Date(clock))}
									</span>
								</p>
							</div>

							<div
								class="relative flex flex-col items-center justify-center gap-3 border-l border-dashed border-ink/40 p-3"
							>
								<span class="eyebrow">Kode</span>
								<span
									class="text-center font-mono text-[11px] font-semibold tracking-[0.1em] [overflow-wrap:anywhere] sm:text-xs"
								>
									{v.code}
								</span>
								<button
									type="button"
									class="btn btn-primary btn-sm"
									onclick={() => copy(v.code)}
									aria-label="Salin kode {v.code}"
								>
									{#if copied === v.code}
										<Check size={13} aria-hidden="true" /> Tersalin
									{:else}
										<Copy size={13} aria-hidden="true" /> Salin
									{/if}
								</button>
							</div>
						</li>
					{/each}
				</ul>
			{/if}

			{#if products.length > 0}
				<!-- Produk yang sedang diskon -->
				<div
					use:reveal
					class="bg-paper p-3 text-ink sm:p-5 {live.length > 0 ? 'mt-3 sm:mt-4' : ''}"
				>
					<div class="mb-5 flex items-center justify-between gap-4">
						<h3 class="flex items-center gap-2 text-xs font-bold tracking-[0.16em] uppercase">
							<span class="badge badge-sale">Diskon</span> Harga promo
						</h3>
						<a
							href="/produk"
							class="more link inline-flex items-center gap-1.5 text-xs font-semibold"
						>
							Lihat produk <ArrowRight size={13} class="arrow" />
						</a>
					</div>
					<div
						class="grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-4 md:grid-cols-4 max-md:[&>:nth-child(n+5)]:hidden"
					>
						{#each products as p (p.id)}
							<ProductCard
								href="/produk/{p.slug}"
								name={p.name}
								price={p.price}
								promoPrice={p.promoPrice}
								promoPercent={p.promoPercent}
								imageUrl={p.imageUrl}
								stock={p.stock}
								label={p.categoryName}
							/>
						{/each}
					</div>
				</div>
			{/if}
		</div>
	</section>
{/if}

<style>
	/* Kupon: lekukan di sambungan isi/kode dipotong dari kertas (mask), jadi latar section tembus apa adanya
	   dan tidak ada lingkaran tambahan yang bisa menumpuk dengan kupon di atas/bawahnya. */
	.ticket {
		--stub: 7.5rem;
		--notch: 0.375rem;
		grid-template-columns: minmax(0, 1fr) var(--stub);
		-webkit-mask:
			radial-gradient(
					circle at calc(100% - var(--stub)) 0,
					#0000 var(--notch),
					#000 calc(var(--notch) + 0.5px)
				)
				top / 100% 51% no-repeat,
			radial-gradient(
					circle at calc(100% - var(--stub)) 100%,
					#0000 var(--notch),
					#000 calc(var(--notch) + 0.5px)
				)
				bottom / 100% 51% no-repeat;
		mask:
			radial-gradient(
					circle at calc(100% - var(--stub)) 0,
					#0000 var(--notch),
					#000 calc(var(--notch) + 0.5px)
				)
				top / 100% 51% no-repeat,
			radial-gradient(
					circle at calc(100% - var(--stub)) 100%,
					#0000 var(--notch),
					#000 calc(var(--notch) + 0.5px)
				)
				bottom / 100% 51% no-repeat;
	}
	@media (min-width: 640px) {
		.ticket {
			--stub: 9rem;
		}
	}
</style>
