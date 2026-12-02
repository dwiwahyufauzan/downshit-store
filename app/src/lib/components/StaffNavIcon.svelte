<script lang="ts">
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import ShoppingBag from '@lucide/svelte/icons/shopping-bag';
	import Shirt from '@lucide/svelte/icons/shirt';
	import Tag from '@lucide/svelte/icons/tag';
	import Ticket from '@lucide/svelte/icons/ticket';
	import Layers from '@lucide/svelte/icons/layers';
	import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
	import Boxes from '@lucide/svelte/icons/boxes';
	import Users from '@lucide/svelte/icons/users';
	import Settings from '@lucide/svelte/icons/settings';
	import TrendingUp from '@lucide/svelte/icons/trending-up';
	import Activity from '@lucide/svelte/icons/activity';
	import User from '@lucide/svelte/icons/user';
	import Star from '@lucide/svelte/icons/star';
	import Gift from '@lucide/svelte/icons/gift';
	import BadgePercent from '@lucide/svelte/icons/badge-percent';

	let { href, active = false }: { href: string; active?: boolean } = $props();

	// Urutan penting: "voucher-pribadi" harus dicek sebelum "voucher", "/promo" sebelum "produk" tidak bentrok
	const Icon = $derived(
		href === '/admin' || href === '/owner'
			? LayoutDashboard
			: href.includes('pesanan')
				? ShoppingBag
				: href.includes('produk')
					? Shirt
					: href.includes('/promo')
						? BadgePercent
						: href.includes('voucher-pribadi')
							? Gift
							: href.includes('voucher')
								? Ticket
								: href.includes('kategori')
									? Tag
									: href.includes('bundling')
										? Layers
										: href.includes('pembelian')
											? ShoppingCart
											: href.includes('stok')
												? Boxes
												: href.includes('pelanggan')
													? Users
													: href.includes('pengaturan')
														? Settings
														: href.endsWith('/profil')
															? User
															: href.includes('laporan')
																? TrendingUp
																: href.includes('ulasan')
																	? Star
																	: href.includes('aktivitas')
																		? Activity
																		: LayoutDashboard
	);
</script>

<Icon
	size={16}
	class="shrink-0 transition-colors {active ? 'text-paper' : 'text-smoke group-hover:text-ink'}"
	aria-hidden="true"
/>
