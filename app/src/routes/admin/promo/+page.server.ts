import { fail } from '@sveltejs/kit';
import { and, asc, desc, eq, isNull, notInArray } from 'drizzle-orm';
import { db, transact } from '#lib/server/db';
import { bundleItems, bundles, categories, productPromos, products } from '#lib/server/db/schema';
import { requireRole } from '#lib/server/guards';
import { logActivity } from '#lib/server/activity';
import { idParam } from '#lib/server/sql';
import { wibEnd, wibStart } from '#lib/server/time';
import { productPromoSchema } from '#lib/schemas/promo';
import { MIN_PROMO_PRICE, bundlesContaining, promoPriceOf } from '#lib/server/promos';
import type { Actions, PageServerLoad } from './$types';

const FIELDS = ['type', 'value', 'startsOn', 'endsOn'] as const;
/** Batas produk per sekali simpan (cukup untuk satu kampanye; mencegah form raksasa). */
const MAX_BATCH = 100;

export type PromoStatus = 'aktif' | 'terjadwal' | 'berakhir' | 'nonaktif';
const statusOf = (
	p: { isActive: boolean; startsAt: string | null; endsAt: string | null },
	now = new Date()
): PromoStatus => {
	if (!p.isActive) return 'nonaktif';
	const t = now.toISOString();
	if (p.endsAt && p.endsAt <= t) return 'berakhir';
	if (p.startsAt && p.startsAt > t) return 'terjadwal';
	return 'aktif';
};

/** Produk yang isi paket bundling (belum dihapus): tidak boleh dipromo. */
const inBundleIds = () =>
	db
		.selectDistinct({ id: bundleItems.productId })
		.from(bundleItems)
		.innerJoin(bundles, eq(bundles.id, bundleItems.bundleId))
		.where(isNull(bundles.deletedAt))
		.all()
		.map((r) => r.id);

export const load: PageServerLoad = async ({ locals, url }) => {
	requireRole(locals, 'admin');
	const now = new Date();

	const rows = db
		.select({
			promo: productPromos,
			name: products.name,
			price: products.price,
			slug: products.slug
		})
		.from(productPromos)
		.innerJoin(products, eq(products.id, productPromos.productId))
		.orderBy(desc(productPromos.id))
		.all();
	const promos = rows.map(({ promo, name, price, slug }) => ({
		...promo,
		productName: name,
		productSlug: slug,
		normalPrice: price,
		promoPrice: promoPriceOf(price, promo),
		status: statusOf(promo, now)
	}));

	// Pilihan produk: aktif, belum dihapus, belum punya promo, dan BUKAN isi paket bundling
	const bundled = inBundleIds();
	const promoted = rows.map((r) => r.promo.productId);
	const blocked = [...new Set([...bundled, ...promoted])];
	const eligible = db
		.select({
			id: products.id,
			name: products.name,
			price: products.price,
			stock: products.stock,
			imageUrl: products.imageUrl,
			categoryName: categories.name
		})
		.from(products)
		.leftJoin(categories, eq(categories.id, products.categoryId))
		.where(
			and(
				eq(products.isActive, true),
				isNull(products.deletedAt),
				blocked.length ? notInArray(products.id, blocked) : undefined
			)
		)
		.orderBy(asc(products.name))
		.all();

	const editId = idParam(url.searchParams.get('ubah') ?? undefined);
	return {
		promos,
		eligible,
		editing: editId ? (promos.find((p) => p.id === editId) ?? null) : null,
		/** jumlah produk aktif yang tidak bisa dipromo karena menjadi isi paket bundling */
		bundledCount: bundled.length,
		stats: {
			aktif: promos.filter((p) => p.status === 'aktif').length,
			terjadwal: promos.filter((p) => p.status === 'terjadwal').length,
			total: promos.length
		}
	};
};

const readForm = (fd: FormData) => {
	const raw: Record<string, FormDataEntryValue | boolean | undefined> = Object.fromEntries(
		FIELDS.map((f) => [f, fd.get(f) ?? undefined])
	);
	raw.isActive = fd.get('isActive') === 'on';
	return raw;
};
/** Id produk terpilih (kartu produk): unik, bilangan bulat positif. */
const readProductIds = (fd: FormData) => [
	...new Set(
		fd
			.getAll('productIds')
			.map((v) => Number(v))
			.filter((n) => Number.isInteger(n) && n > 0)
	)
];

type Problem = { field: string; message: string } | 'NOT_FOUND' | null;

export const actions: Actions = {
	/**
	 * Baru: masukkan SATU ATAU BANYAK produk (`productIds`) ke promo dengan potongan & periode yang sama, atomik
	 * (satu produk bermasalah = tidak ada yang tersimpan, dengan pesan yang menyebut produknya).
	 * Ubah (`id`): ubah satu promo yang ada.
	 */
	simpan: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString()); // kosong = promo baru
		const raw = { ...readForm(fd), productIds: readProductIds(fd).map(String) };
		const productIds = readProductIds(fd);

		const parsed = productPromoSchema.safeParse(raw);
		if (!parsed.success) {
			return fail(400, { id, errors: parsed.error.flatten().fieldErrors, values: raw });
		}
		const d = parsed.data;
		if (!id && productIds.length === 0) {
			return fail(400, {
				id,
				errors: { productId: ['Tambahkan minimal satu produk'] },
				values: raw
			});
		}
		if (productIds.length > MAX_BATCH) {
			return fail(400, {
				id,
				errors: { productId: [`Maksimal ${MAX_BATCH} produk sekali simpan`] },
				values: raw
			});
		}

		const values = {
			type: d.type,
			value: d.value,
			startsAt: d.startsOn ? wibStart(d.startsOn).toISOString() : null,
			endsAt: d.endsOn ? wibEnd(d.endsOn).toISOString() : null,
			isActive: d.isActive
		};

		/** Alasan satu produk tidak bisa dipromo dengan nilai ini (null = boleh). */
		const blocker = (
			tx: Parameters<Parameters<typeof transact>[0]>[0],
			productId: number,
			isNew: boolean
		) => {
			const prod = tx.select().from(products).where(eq(products.id, productId)).get();
			if (!prod || prod.deletedAt || (isNew && !prod.isActive))
				return 'produk tidak ditemukan atau tidak aktif';
			if (isNew) {
				const dup = tx
					.select({ id: productPromos.id })
					.from(productPromos)
					.where(eq(productPromos.productId, productId))
					.get();
				if (dup) return 'sudah ada di daftar promo (ubah promonya)';
			}
			// Produk isi paket bundling tidak boleh dipromo (harga paket harus konsisten dengan harga normal isinya)
			const inBundles = bundlesContaining(tx, productId);
			if (inBundles.length > 0) return `menjadi isi paket bundling (${inBundles.join(', ')})`;
			// harga promo harus benar-benar lebih murah dan tidak di bawah batas minimal
			if (promoPriceOf(prod.price, values) === null) {
				return `potongan ini tidak menghasilkan harga promo yang valid (harga promo harus lebih rendah dari Rp ${prod.price.toLocaleString('id-ID')} dan minimal Rp ${MIN_PROMO_PRICE.toLocaleString('id-ID')})`;
			}
			if (values.type === 'fixed' && prod.price - values.value < MIN_PROMO_PRICE) {
				return `potongan terlalu besar (harga promo minimal Rp ${MIN_PROMO_PRICE.toLocaleString('id-ID')})`;
			}
			return null;
		};

		const result = await transact((tx): { problem: Problem; created: number } => {
			if (id) {
				const cur = tx.select().from(productPromos).where(eq(productPromos.id, id)).get();
				if (!cur) return { problem: 'NOT_FOUND', created: 0 };
				const why = blocker(tx, cur.productId, false);
				if (why)
					return {
						problem: { field: 'value', message: `Promo tidak bisa disimpan: ${why}.` },
						created: 0
					};
				const prod = tx
					.select({ name: products.name })
					.from(products)
					.where(eq(products.id, cur.productId))
					.get();
				tx.update(productPromos)
					.set({ ...values, updatedAt: new Date().toISOString() })
					.where(eq(productPromos.id, id))
					.run();
				logActivity(
					admin.id,
					'promo.update',
					'product',
					cur.productId,
					`Promo ${prod?.name ?? ''} diubah`,
					tx
				);
				return { problem: null, created: 0 };
			}

			// periksa SEMUA produk dulu; satu saja bermasalah → tidak ada yang disimpan
			const problems: string[] = [];
			for (const pid of productIds) {
				const why = blocker(tx, pid, true);
				if (why) {
					const name = tx
						.select({ name: products.name })
						.from(products)
						.where(eq(products.id, pid))
						.get()?.name;
					problems.push(`${name ?? `Produk #${pid}`}: ${why}`);
				}
			}
			if (problems.length > 0) {
				return { problem: { field: 'productId', message: problems.join(' · ') }, created: 0 };
			}
			for (const pid of productIds) {
				tx.insert(productPromos)
					.values({ productId: pid, ...values })
					.run();
				const name = tx
					.select({ name: products.name })
					.from(products)
					.where(eq(products.id, pid))
					.get()?.name;
				logActivity(admin.id, 'promo.create', 'product', pid, `Promo ${name ?? ''} dibuat`, tx);
			}
			return { problem: null, created: productIds.length };
		});

		const { problem, created } = result;
		if (problem === 'NOT_FOUND') return fail(404, { message: 'Promo tidak ditemukan.' });
		if (problem)
			return fail(400, { id, errors: { [problem.field]: [problem.message] }, values: raw });
		return {
			success: true,
			message: id ? 'Promo diperbarui.' : `${created} produk ditambahkan ke promo.`
		};
	},

	toggle: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString());
		if (!id) return fail(400, { message: 'ID promo tidak valid.' });
		const active = fd.get('active') === '1';
		const row = db
			.select({ promo: productPromos, name: products.name })
			.from(productPromos)
			.innerJoin(products, eq(products.id, productPromos.productId))
			.where(eq(productPromos.id, id))
			.get();
		if (!row) return fail(404, { message: 'Promo tidak ditemukan.' });
		db.update(productPromos)
			.set({ isActive: active, updatedAt: new Date().toISOString() })
			.where(eq(productPromos.id, id))
			.run();
		logActivity(
			admin.id,
			'promo.update',
			'product',
			row.promo.productId,
			`Promo ${row.name} ${active ? 'diaktifkan' : 'dinonaktifkan'}`
		);
		return { success: true, message: active ? 'Promo diaktifkan.' : 'Promo dinonaktifkan.' };
	},

	hapus: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString());
		if (!id) return fail(400, { message: 'ID promo tidak valid.' });
		const row = db
			.select({ promo: productPromos, name: products.name })
			.from(productPromos)
			.innerJoin(products, eq(products.id, productPromos.productId))
			.where(eq(productPromos.id, id))
			.get();
		if (!row) return fail(404, { message: 'Promo tidak ditemukan.' });
		db.delete(productPromos).where(eq(productPromos.id, id)).run();
		logActivity(
			admin.id,
			'promo.delete',
			'product',
			row.promo.productId,
			`Promo ${row.name} dihapus`
		);
		return { success: true, message: 'Promo dihapus. Harga produk kembali normal.' };
	}
};
