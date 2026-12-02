<script lang="ts">
	import StaffSidebar from '#lib/components/StaffSidebar.svelte';
	import { ownerNavItems } from '#lib/utils/staff-nav';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<div class="container-shop flex flex-col gap-6 py-6 md:flex-row md:gap-10 md:py-10">
	<StaffSidebar title="Owner" items={ownerNavItems} />
	<div class="min-w-0 flex-1">
		{@render children()}
	</div>
</div>
