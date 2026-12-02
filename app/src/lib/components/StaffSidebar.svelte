<script lang="ts">
	import { page } from '$app/state';
	import StaffNavIcon from '#lib/components/StaffNavIcon.svelte';
	import { isStaffNavActive, type StaffNavItem } from '#lib/utils/staff-nav';

	let { title = 'Portal', items = [] }: { title?: string; items?: StaffNavItem[] } = $props();

	const pathname = $derived(page?.url?.pathname ?? '');
</script>

<!-- Hanya desktop: di layar sempit menu portal ada di drawer navbar (tombol hamburger) -->
<aside class="hidden w-60 shrink-0 self-start md:sticky md:top-24 md:block print:hidden">
	<div class="mb-3 flex items-center justify-between">
		<p class="eyebrow text-smoke">Menu {title}</p>
		<span class="font-mono text-[10px] text-smoke">{(items ?? []).length} menu</span>
	</div>

	<nav aria-label="Menu {title}" class="flex flex-col gap-1">
		{#each items ?? [] as i (i.href)}
			{@const active = isStaffNavActive(i, pathname)}
			<a
				href={i.href}
				aria-current={active ? 'page' : undefined}
				class="group flex items-center justify-between gap-3 border px-3.5 py-2.5 text-xs font-semibold tracking-[0.12em] whitespace-nowrap uppercase transition-all duration-150 {active
					? 'border-ink bg-ink text-paper shadow-sm'
					: 'border-transparent text-smoke hover:border-line hover:bg-mist/30 hover:text-ink'}"
			>
				<div class="flex min-w-0 items-center gap-2.5">
					<StaffNavIcon href={i.href} {active} />
					<span class="truncate">{i.label}</span>
				</div>
				{#if i.badge && i.badge > 0}
					<span
						class="shrink-0 bg-sale px-1.5 py-0.5 text-[10px] leading-none font-bold text-paper"
					>
						{i.badge}
					</span>
				{/if}
			</a>
		{/each}
	</nav>

	<div class="mt-6 border-t border-line/60 pt-4">
		<div class="flex items-center gap-2 text-[11px] text-smoke">
			<span class="h-1.5 w-1.5 animate-pulse rounded-full bg-ok"></span>
			<span class="font-mono text-[10px] tracking-wider uppercase">Downshit Ops</span>
		</div>
	</div>
</aside>
