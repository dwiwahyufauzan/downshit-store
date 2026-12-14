import { and, count, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { db } from '#lib/server/db';
import { bundleItems, bundles, categories, productPromos, products } from '#lib/server/db/schema';
import { effectiveBundleStock } from '#lib/utils/bundle';
import { getProductStats } from '#lib/server/recommendations';
import { listHomeVouchers } from '#lib/server/vouchers';
import { attachPromos } from '#lib/server/promos';

export const load = async ({ locals }) => {
	const latestProducts = await db
		.select({
			id: products.id,
			name: products.name,
			slug: products.slug,
			price: products.price,
			stock: products.stock,
			imageUrl: products.imageUrl,
			description: products.description,
			categoryName: categories.name
		})
		.from(products)
		.leftJoin(categories, eq(categories.id, products.categoryId))
		.where(and(eq(products.isActive, true), isNull(products.deletedAt)))
		.orderBy(desc(products.id))
		.limit(8);

	const featuredBundles = await db
		.select({
			id: bundles.id,
			name: bundles.name,
			slug: bundles.slug,
			price: bundles.price,
			stock: bundles.stock,
			imageUrl: bundles.imageUrl,
			description: bundles.description
		})
		.from(bundles)
		.where(and(eq(bundles.isActive, true), isNull(bundles.deletedAt)))
		.orderBy(desc(bundles.id))
		.limit(4);

	const bundlesWithDetails = await Promise.all(
		featuredBundles.map(async (b) => {
			const items = await db
				.select({
					productId: bundleItems.productId,
					quantity: bundleItems.quantity,
					productPrice: products.price,
					productStock: products.stock,
					productActive: products.isActive,
					productDeleted: products.deletedAt
				})
				.from(bundleItems)
				.innerJoin(products, eq(products.id, bundleItems.productId))
				.where(eq(bundleItems.bundleId, b.id));

			const normalPrice = items.reduce((sum, it) => sum + it.productPrice * it.quantity, 0);
			const effectiveStock = effectiveBundleStock(
				b.stock,
				items.map((it) => ({
					stock: it.productActive && !it.productDeleted ? it.productStock : 0,
					qty: it.quantity
				}))
			);

			return {
				...b,
				itemCount: items.length,
				normalPrice,
				savings: normalPrice - b.price,
				effectiveStock
			};
		})
	);

	// produk yang sedang diskon untuk section promo (promo yang belum mulai / sudah lewat disaring oleh attachPromos)
	const promoCandidates = await db
		.select({
			id: products.id,
			name: products.name,
			slug: products.slug,
			price: products.price,
			stock: products.stock,
			imageUrl: products.imageUrl,
			categoryName: categories.name
		})
		.from(productPromos)
		.innerJoin(products, eq(products.id, productPromos.productId))
		.leftJoin(categories, eq(categories.id, products.categoryId))
		.where(
			and(
				eq(productPromos.isActive, true),
				// promo yang sudah lewat tidak ikut memakai jatah 24 baris (yang belum mulai disaring attachPromos)
				or(isNull(productPromos.endsAt), gt(productPromos.endsAt, new Date().toISOString())),
				eq(products.isActive, true),
				isNull(products.deletedAt)
			)
		)
		.orderBy(desc(productPromos.id))
		.limit(24);
	const promoProducts = (await attachPromos(db, promoCandidates))
		.filter((p) => p.promoPrice !== null)
		.slice(0, 8);

	const stats = await getProductStats(latestProducts.map((p) => p.id));

	const allCategories = await db
		.select({
			id: categories.id,
			name: categories.name,
			slug: categories.slug,
			total: count(products.id)
		})
		.from(categories)
		.leftJoin(
			products,
			and(
				eq(products.categoryId, categories.id),
				eq(products.isActive, true),
				isNull(products.deletedAt)
			)
		)
		.groupBy(categories.id)
		.orderBy(categories.name);

	return {
		products: (await attachPromos(db, latestProducts)).map((p) => ({
			...p,
			rating: stats.get(p.id)?.rating ?? null,
			reviewCount: stats.get(p.id)?.reviewCount ?? 0
		})),
		promoProducts,
		bundles: bundlesWithDetails,
		categories: allCategories,
		// banner promo: voucher aktif yang ditandai admin; pelanggan yang jatahnya habis tidak melihatnya
		promos: await listHomeVouchers(db, locals.user?.role === 'konsumen' ? locals.user.id : null)
	};
};
