import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { db, transact, type Tx } from './db';
import { dbErrno } from './db/retry';
import {
	orderItemComponents,
	orderItems,
	orders,
	products,
	reviewImages,
	reviews,
	users
} from './db/schema';
import { thumbOf } from '#lib/utils/image';
import { logActivity } from './activity';

type Exec = typeof db | Tx;

/** Pelanggaran aturan ulasan (bukan galat sistem): pesan aman ditampilkan ke pengguna. */
export class ReviewError extends Error {}

export const REVIEW_MAX_COMMENT = 500;
/** Foto per ulasan */
export const REVIEW_MAX_PHOTOS = 3;

export type ReviewPhoto = { url: string; thumbUrl: string };

/** Foto ulasan per id ulasan (urut sesuai unggahan). */
export async function photosOf(ex: Exec, reviewIds: number[]): Promise<Map<number, ReviewPhoto[]>> {
	const out = new Map<number, ReviewPhoto[]>();
	if (reviewIds.length === 0) return out;
	for (const r of await ex
		.select()
		.from(reviewImages)
		.where(inArray(reviewImages.reviewId, reviewIds))
		.orderBy(asc(reviewImages.sortOrder), asc(reviewImages.id))) {
		const list = out.get(r.reviewId) ?? [];
		list.push({ url: r.imageUrl, thumbUrl: thumbOf(r.imageUrl) ?? r.imageUrl });
		out.set(r.reviewId, list);
	}
	return out;
}

export type ReviewableProduct = {
	productId: number;
	name: string;
	slug: string;
	imageUrl: string | null;
	review: {
		rating: number;
		comment: string | null;
		createdAt: string;
		photos: ReviewPhoto[];
	} | null;
};

/** Produk dalam satu pesanan (produk langsung + komponen bundling), unik per produk. */
export async function orderProducts(ex: Exec, orderId: number) {
	const direct = await ex
		.select({
			productId: products.id,
			name: products.name,
			slug: products.slug,
			imageUrl: products.imageUrl
		})
		.from(orderItems)
		.innerJoin(products, eq(products.id, orderItems.productId))
		.where(and(eq(orderItems.orderId, orderId), eq(orderItems.itemType, 'product')));
	const comps = await ex
		.select({
			productId: products.id,
			name: products.name,
			slug: products.slug,
			imageUrl: products.imageUrl
		})
		.from(orderItemComponents)
		.innerJoin(orderItems, eq(orderItems.id, orderItemComponents.orderItemId))
		.innerJoin(products, eq(products.id, orderItemComponents.productId))
		.where(eq(orderItems.orderId, orderId));
	const seen = new Map<number, (typeof direct)[number]>();
	for (const p of [...direct, ...comps]) if (!seen.has(p.productId)) seen.set(p.productId, p);
	return [...seen.values()];
}

/** Produk pada pesanan + ulasan yang sudah ditulis pembeli (null = belum). */
export async function getOrderReviewables(ex: Exec, orderId: number): Promise<ReviewableProduct[]> {
	const mine = new Map(
		(
			await ex
				.select({
					id: reviews.id,
					productId: reviews.productId,
					rating: reviews.rating,
					comment: reviews.comment,
					createdAt: reviews.createdAt
				})
				.from(reviews)
				.where(eq(reviews.orderId, orderId))
		).map((r) => [r.productId, r])
	);
	const photos = await photosOf(
		ex,
		[...mine.values()].map((r) => r.id)
	);
	return (await orderProducts(ex, orderId)).map((p) => {
		const r = mine.get(p.productId);
		return {
			...p,
			review: r
				? {
						rating: r.rating,
						comment: r.comment,
						createdAt: r.createdAt,
						photos: photos.get(r.id) ?? []
					}
				: null
		};
	});
}

/**
 * Tulis ulasan. Aturan: pesanan milik pengguna, berstatus `selesai`, produk memang ada di pesanan itu,
 * dan belum pernah diulas untuk pesanan yang sama (indeks unik uq_review_order_product jadi pengaman akhir).
 */
export async function createReview(input: {
	userId: number;
	orderCode: string;
	productId: number;
	rating: number;
	comment?: string | null;
	/** URL foto yang SUDAH tersimpan (saveImage 'reviews'); maks. REVIEW_MAX_PHOTOS */
	images?: string[];
}) {
	const { userId, orderCode, productId, rating } = input;
	if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
		throw new ReviewError('Rating harus 1 sampai 5 bintang.');
	}
	const images = input.images ?? [];
	if (images.length > REVIEW_MAX_PHOTOS) {
		throw new ReviewError(`Maksimal ${REVIEW_MAX_PHOTOS} foto per ulasan.`);
	}
	const comment = (input.comment ?? '').trim();
	if (comment.length > REVIEW_MAX_COMMENT) {
		throw new ReviewError(`Ulasan maksimal ${REVIEW_MAX_COMMENT} karakter.`);
	}

	return transact(async (tx) => {
		// Kunci baris pesanan: dua ulasan serentak untuk pesanan yang sama berjalan satu per satu, jadi cek
		// "sudah diulas" tidak bisa disalip (indeks unik uq_review_order_product tetap jadi pengaman akhir)
		const [order] = await tx
			.select()
			.from(orders)
			.where(eq(orders.code, orderCode))
			.limit(1)
			.for('update');
		if (!order || order.userId !== userId) throw new ReviewError('Pesanan tidak ditemukan.');
		if (order.status !== 'selesai') {
			throw new ReviewError('Ulasan hanya bisa ditulis setelah pesanan selesai.');
		}
		const prod = (await orderProducts(tx, order.id)).find((p) => p.productId === productId);
		if (!prod) throw new ReviewError('Produk ini tidak ada di pesanan tersebut.');

		const [exists] = await tx
			.select({ id: reviews.id })
			.from(reviews)
			.where(and(eq(reviews.orderId, order.id), eq(reviews.productId, productId)))
			.limit(1);
		if (exists) throw new ReviewError('Kamu sudah mengulas produk ini untuk pesanan ini.');

		let reviewId: number;
		try {
			const [res] = await tx
				.insert(reviews)
				.values({ productId, userId, orderId: order.id, rating, comment: comment || null });
			reviewId = res.insertId;
		} catch (e) {
			if (dbErrno(e) === 1062)
				throw new ReviewError('Kamu sudah mengulas produk ini untuk pesanan ini.');
			throw e;
		}
		if (images.length > 0) {
			await tx
				.insert(reviewImages)
				.values(images.map((imageUrl, i) => ({ reviewId, imageUrl, sortOrder: i })));
		}
		await logActivity(
			userId,
			'review.create',
			'product',
			productId,
			`Ulasan ${rating} bintang untuk ${prod.name} (pesanan ${order.code})`,
			tx
		);
		return { id: reviewId, productName: prod.name };
	});
}

export type ReviewSummary = {
	count: number;
	avg: number | null;
	/** jumlah ulasan per bintang, indeks 0 = 1 bintang … indeks 4 = 5 bintang */
	dist: [number, number, number, number, number];
};

/** Ringkasan rating produk (hanya ulasan yang tampil). */
export async function getReviewSummary(ex: Exec, productId: number): Promise<ReviewSummary> {
	const rows = await ex
		.select({ rating: reviews.rating, n: count() })
		.from(reviews)
		.where(and(eq(reviews.productId, productId), eq(reviews.isVisible, true)))
		.groupBy(reviews.rating);
	const dist: ReviewSummary['dist'] = [0, 0, 0, 0, 0];
	let sum = 0;
	let total = 0;
	for (const r of rows) {
		if (r.rating >= 1 && r.rating <= 5) {
			dist[r.rating - 1] = r.n;
			sum += r.rating * r.n;
			total += r.n;
		}
	}
	return { count: total, avg: total > 0 ? Math.round((sum / total) * 10) / 10 : null, dist };
}

/** "Budi Santoso" → "Budi S." (nama tidak ditampilkan penuh demi privasi). */
export function maskName(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return 'Pembeli';
	if (parts.length === 1) return parts[0];
	return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

export async function listReviews(ex: Exec, productId: number, limit: number, offset = 0) {
	const rows = await ex
		.select({
			id: reviews.id,
			rating: reviews.rating,
			comment: reviews.comment,
			createdAt: reviews.createdAt,
			name: users.name
		})
		.from(reviews)
		.innerJoin(users, eq(users.id, reviews.userId))
		.where(and(eq(reviews.productId, productId), eq(reviews.isVisible, true)))
		.orderBy(desc(reviews.createdAt), desc(reviews.id))
		.limit(limit)
		.offset(offset);
	const photos = await photosOf(
		ex,
		rows.map((r) => r.id)
	);
	return rows.map((r) => ({ ...r, name: maskName(r.name), photos: photos.get(r.id) ?? [] }));
}
