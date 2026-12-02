<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import VoucherDropdown from '#lib/components/VoucherDropdown.svelte';
	import { formatRupiah } from '#lib/utils/format';
	import type {
		AppliedVouchers,
		VoucherChoices,
		VoucherOption,
		VoucherSelection
	} from '#lib/utils/voucher-options';

	/**
	 * Pemilih voucher di checkout:
	 *  - DROPDOWN berkategori (Gratis ongkir · Voucher event) berisi voucher EVENT yang tersedia; yang paling hemat
	 *    terpasang otomatis, pelanggan boleh mengganti atau melepasnya.
	 *  - Voucher PRIBADI tidak ada di dropdown: dipakai dengan MENGETIK kodenya. Voucher pribadi tidak bisa dipakai
	 *    bersama voucher event (satu jatah "diskon"), tetapi voucher ongkir tetap bisa digabung dengan yang mana pun.
	 * Pilihan dikirim lewat input tersembunyi `voucherItems` / `voucherShipping`; server menghitung ulang dengan aturan
	 * yang sama. Daftar dimuat ulang dari /api/voucher/pilihan saat ongkos kirim berubah.
	 */
	let {
		initial,
		shippingCost = 0,
		initialSelection = {},
		applied = $bindable({ items: null, shipping: null })
	}: {
		initial: VoucherChoices;
		/** ongkos kirim terpilih saat ini (voucher ongkir dinilai terhadapnya) */
		shippingCost?: number;
		initialSelection?: VoucherSelection & { personal?: string | null };
		applied?: AppliedVouchers;
	} = $props();

	// svelte-ignore state_referenced_locally
	let choices = $state<VoucherChoices>(initial);
	// svelte-ignore state_referenced_locally
	let sel = $state<VoucherSelection>({
		items: initialSelection.items,
		shipping: initialSelection.shipping
	});
	/** voucher pribadi yang terpasang (diketik pelanggan) */
	let personal = $state<VoucherOption | null>(null);
	// kode pribadi dari form yang dikembalikan karena galat: divalidasi ulang saat dimuat
	// svelte-ignore state_referenced_locally
	let restorePersonal = initialSelection.personal ?? '';

	const code = (g: 'items' | 'shipping') => (sel[g] === undefined ? choices.best[g] : sel[g]);
	const optionOf = (g: 'items' | 'shipping'): VoucherOption | null => {
		const c = code(g);
		return choices[g].find((o) => o.code === c && o.eligible) ?? null;
	};
	// voucher pribadi memakai jatah "diskon": voucher event tidak dipakai selama voucher pribadi terpasang
	const effEvent = $derived(personal ? null : optionOf('items'));
	const effShipping = $derived(optionOf('shipping'));
	const itemsApplied = $derived(personal ?? effEvent);

	$effect(() => {
		applied = {
			items: itemsApplied
				? { code: itemsApplied.code, discount: itemsApplied.discount ?? 0 }
				: null,
			shipping: effShipping ? { code: effShipping.code, discount: effShipping.discount ?? 0 } : null
		};
	});

	const groups = $derived([
		{
			key: 'shipping' as const,
			title: 'Gratis ongkir',
			options: choices.shipping,
			value: effShipping?.code ?? null,
			best: choices.best.shipping
		},
		{
			key: 'items' as const,
			title: 'Voucher event',
			options: choices.items,
			value: effEvent?.code ?? null,
			best: choices.best.items,
			locked: personal
				? `Voucher pribadi ${personal.code} sedang dipakai dan tidak bisa digabung dengan voucher event. Lepas voucher pribadi untuk memilih voucher event.`
				: null
		}
	]);

	function pick(key: 'shipping' | 'items', c: string | null) {
		if (key === 'items' && personal) return; // terkunci
		sel[key] = c;
	}

	/* ---------- muat ulang daftar dari server ---------- */
	type ApiResponse = VoucherChoices & {
		personal: VoucherOption | null;
		manual?: { ok: true; option: VoucherOption } | { ok: false; message: string };
	};
	let controller: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let loading = $state(false);

	async function refresh(manualCode = '') {
		controller?.abort();
		controller = new AbortController();
		loading = true;
		// kode non-otomatis yang dipilih (event diketik / voucher pribadi) harus tetap ada
		const keep = [sel.items, sel.shipping, personal?.code, restorePersonal].filter(
			(c): c is string => typeof c === 'string' && c !== ''
		);
		const params: Record<string, string> = { ship: String(Math.max(0, Math.round(shippingCost))) };
		if (keep.length) params.keep = [...new Set(keep)].join(',');
		if (manualCode) params.code = manualCode;
		const q = new SvelteURLSearchParams(params);
		try {
			const res = await fetch(`/api/voucher/pilihan?${q}`, { signal: controller.signal });
			if (!res.ok) throw new Error(String(res.status));
			const r = (await res.json()) as ApiResponse;
			choices = { items: r.items, shipping: r.shipping, best: r.best };
			restorePersonal = '';
			// pilihan yang kini tak bisa dipakai (mis. ongkir berubah) kembali mengikuti pilihan otomatis
			for (const g of ['items', 'shipping'] as const) {
				const c = sel[g];
				if (typeof c === 'string' && !choices[g].some((o) => o.code === c && o.eligible)) {
					sel[g] = undefined;
				}
			}
			// voucher pribadi yang tadinya terpasang tetapi kini tak sah dilepas
			if (!manualCode || !r.manual?.ok || !r.manual.option.personal) personal = r.personal;
			if (r.manual) handleManual(r.manual);
		} catch (e) {
			if ((e as Error).name !== 'AbortError' && manualCode) {
				manualOk = '';
				manualMsg = 'Gagal memeriksa voucher. Coba lagi.';
			}
		} finally {
			loading = false;
		}
	}

	function handleManual(m: NonNullable<ApiResponse['manual']>) {
		manualMsg = '';
		manualOk = '';
		if (!m.ok) {
			manualMsg = m.message;
			return;
		}
		const o = m.option;
		if (o.personal) {
			// pribadi vs event berbagi satu jatah diskon: voucher event yang DIPILIH pelanggan harus dilepas lebih dulu
			if (typeof sel.items === 'string') {
				manualMsg =
					'Voucher pribadi tidak bisa dipakai bersama voucher event. Lepas voucher event dulu (voucher ongkir tetap bisa digabung).';
				return;
			}
			const hadAutoEvent = optionOf('items') !== null;
			sel.items = null;
			personal = o;
			manualOk = hadAutoEvent
				? `Voucher pribadi ${o.code} dipasang. Voucher event dilepas karena tidak bisa digabung.`
				: `Voucher pribadi ${o.code} dipasang.`;
			manualInput = '';
			return;
		}
		if (o.kind !== 'shipping' && personal) {
			manualMsg = `Voucher event tidak bisa dipakai bersama voucher pribadi ${personal.code}. Lepas voucher pribadi dulu.`;
			return;
		}
		sel[o.kind === 'shipping' ? 'shipping' : 'items'] = o.code;
		manualOk = `Voucher ${o.code} dipasang.`;
		manualInput = '';
	}

	let mounted = false;
	onMount(() => {
		mounted = true;
		void refresh();
		return () => {
			controller?.abort();
			clearTimeout(timer);
		};
	});
	// ongkir berubah (pilih kurir / alamat) → nilai voucher ongkir dihitung ulang
	// svelte-ignore state_referenced_locally
	let lastShip = shippingCost;
	$effect(() => {
		const ship = shippingCost;
		if (!mounted || ship === lastShip) return;
		lastShip = ship;
		clearTimeout(timer);
		timer = setTimeout(() => void refresh(), 250);
	});

	/* ---------- kode manual (voucher pribadi / kode khusus) ---------- */
	let manualInput = $state('');
	let manualMsg = $state('');
	let manualOk = $state('');
	async function applyManual() {
		const c = manualInput.trim();
		if (!c) return;
		manualMsg = '';
		manualOk = '';
		await refresh(c);
	}
	function releasePersonal() {
		personal = null;
		sel.items = undefined; // kembali ke pilihan otomatis voucher event
		manualOk = '';
		manualMsg = '';
	}

	const total = $derived(choices.items.length + choices.shipping.length);
</script>

<div class="mt-5 space-y-4" data-testid="voucher-picker">
	<input type="hidden" name="voucherItems" value={itemsApplied?.code ?? ''} />
	<input type="hidden" name="voucherShipping" value={effShipping?.code ?? ''} />

	{#if total > 0}
		<VoucherDropdown {groups} onselect={pick} />
	{:else}
		<p class="text-xs text-smoke" data-testid="voucher-none">
			Belum ada voucher event yang tersedia saat ini.
		</p>
	{/if}

	<div>
		<label for="voucher-input" class="label">Punya kode voucher?</label>
		<div class="flex gap-2">
			<input
				id="voucher-input"
				type="text"
				bind:value={manualInput}
				placeholder="Kode voucher pribadi / kode khusus"
				maxlength="30"
				autocomplete="off"
				class="min-w-0 flex-1 uppercase"
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						void applyManual();
					}
				}}
			/>
			<button
				type="button"
				class="btn btn-sm"
				disabled={loading || !manualInput.trim()}
				onclick={applyManual}
			>
				{loading && manualInput ? '…' : 'Pakai'}
			</button>
		</div>
		<p class="hint">
			Voucher pribadi (di halaman Voucher saya) dipakai dengan mengetik kodenya. Tidak bisa digabung
			dengan voucher event, tetapi voucher gratis ongkir tetap bisa.
		</p>
		{#if manualMsg}<p class="field-error" role="alert">{manualMsg}</p>{/if}
		{#if manualOk}<p class="mt-1 text-xs text-ok" role="status">{manualOk}</p>{/if}
	</div>

	{#if personal}
		<div
			class="flex items-center justify-between gap-3 border border-ink bg-mist/50 px-3 py-2 text-sm"
			data-testid="personal-applied"
		>
			<span>
				<span class="badge badge-outline">Voucher pribadi</span>
				<strong class="ml-1 font-mono">{personal.code}</strong>
				<span class="text-smoke"> · hemat {formatRupiah(personal.discount ?? 0)}</span>
			</span>
			<button type="button" class="text-xs underline" onclick={releasePersonal}>Lepas</button>
		</div>
	{/if}

	{#if itemsApplied || effShipping}
		<p class="text-xs text-smoke" data-testid="voucher-summary">
			Terpasang:
			{#if itemsApplied}
				<strong class="text-ink">{itemsApplied.code}</strong> (hemat {formatRupiah(
					itemsApplied.discount ?? 0
				)}){/if}{#if itemsApplied && effShipping},
			{/if}{#if effShipping}
				<strong class="text-ink">{effShipping.code}</strong> (ongkir −{formatRupiah(
					effShipping.discount ?? 0
				)}){/if}
		</p>
	{/if}
</div>
