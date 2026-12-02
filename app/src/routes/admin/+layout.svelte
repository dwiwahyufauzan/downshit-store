<script lang="ts">
	import StaffSidebar from '#lib/components/StaffSidebar.svelte';
	import { adminNavItems } from '#lib/utils/staff-nav';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const totalBadge = $derived((data?.badge?.konfirmasi ?? 0) + (data?.badge?.proses ?? 0));

	const items = $derived(adminNavItems(totalBadge));
</script>

<div class="container-shop flex flex-col gap-6 py-6 md:flex-row md:gap-10 md:py-10">
	<StaffSidebar title="Admin" {items} />
	<div class="min-w-0 flex-1">
		{@render children()}
	</div>
</div>
