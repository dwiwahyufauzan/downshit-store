/**
 * Fixture bersama tes integrasi pesanan/katalog (berkas orders.*.int.test.ts dan catalog.int.test.ts).
 * Dimuat SETELAH `vi.mock('$app/env/private')` di tiap berkas tes, jadi `db` menunjuk database MySQL sementara
 * milik berkas tes tersebut (dibuat `cloneTestDb()` dari tests/setup/mysql.ts; namanya `downshit_t_<pid>_<acak>`).
 */
import { afterAll, beforeEach } from 'vitest';
import { rmSync } from 'node:fs';
import { DATABASE_URL, UPLOAD_DIR } from '$app/env/private';
import { and, eq } from 'drizzle-orm';
import { closeDb, db } from '#lib/server/db';
import {
	activityLogs,
	bundleItems,
	bundles,
	cartItems,
	carts,
	categories,
	orderItems,
	orders,
	paymentSimulations,
	payments,
	products,
	settings,
	shipments,
	stockMovements,
	users,
	voucherRedemptions,
	voucherRules,
	vouchers
} from '#lib/server/db/schema';
import { addToCart } from '#lib/server/cart';
import { createOrderFromCart } from '#lib/server/orders';
import { confirmPayment, submitPaymentProof } from '#lib/server/order-flow';

export const SHIP = {
	recipientName: 'Budi Santoso',
	recipientPhone: '081234567890',
	shippingAddress: 'Jl. Contoh No. 1 Subang'
};

export const dayMs = 86_400_000;
// PNG 1x1 yang valid (upload.ts meng-encode ulang gambar, jadi berkas palsu ditolak)
export const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64'
);

export let buyerId: number;
export let buyer2Id: number;
export let adminId: number;
export let ownerId: number;
export let catId: number;
export let kaosId: number;
export let topiId: number;
export let hoodieId: number;
export let bundleId: number;

/** Pengaman: jangan pernah menghapus data kecuali ini DB tes sementara milik berkas ini. */
export function assertTestDb() {
	if (!/\/downshit_t_/.test(DATABASE_URL)) throw new Error('MENOLAK reset: bukan DB tes sementara');
}

export async function reset() {
	assertTestDb();
	for (const t of [
		activityLogs,
		stockMovements,
		cartItems,
		carts,
		paymentSimulations,
		payments,
		shipments,
		orderItems,
		voucherRedemptions,
		vouchers,
		voucherRules,
		orders,
		bundleItems,
		bundles,
		products,
		categories,
		settings,
		users
	]) {
		await db.delete(t);
	}
	const mkUser = async (name: string, role: 'konsumen' | 'admin' | 'owner', email: string) =>
		(await db.insert(users).values({ name, email, passwordHash: 'x', role }))[0].insertId;
	buyerId = await mkUser('Buyer', 'konsumen', 'b@x.id');
	buyer2Id = await mkUser('Buyer Dua', 'konsumen', 'b2@x.id');
	adminId = await mkUser('Admin', 'admin', 'a@x.id');
	ownerId = await mkUser('Owner', 'owner', 'o@x.id');
	catId = (await db.insert(categories).values({ name: 'Kaos', slug: 'kaos' }))[0].insertId;
	const mkProd = async (
		name: string,
		slug: string,
		price: number,
		stock: number,
		categoryId?: number
	) => (await db.insert(products).values({ name, slug, price, stock, categoryId }))[0].insertId;
	kaosId = await mkProd('Kaos Classic - L', 'kaos-classic-l', 100_000, 10, catId);
	topiId = await mkProd('Topi', 'topi', 50_000, 5);
	hoodieId = await mkProd('Hoodie', 'hoodie', 250_000, 4);
	bundleId = (
		await db
			.insert(bundles)
			.values({ name: 'Paket Hemat', slug: 'paket-hemat', price: 130_000, stock: 3 })
	)[0].insertId;
	await db.insert(bundleItems).values([
		{ bundleId, productId: kaosId, quantity: 1 },
		{ bundleId, productId: topiId, quantity: 1 }
	]);
}

export const stockOf = async (id: number) =>
	(await db.select().from(products).where(eq(products.id, id)))[0].stock;
export const bundleStock = async () => (await db.select().from(bundles))[0].stock;
export const orderOf = async (id: number) =>
	(await db.select().from(orders).where(eq(orders.id, id)))[0];
export const paysOf = (orderId: number) =>
	db.select().from(payments).where(eq(payments.orderId, orderId)).orderBy(payments.id);
export const logsOf = (orderId: number) =>
	db
		.select()
		.from(activityLogs)
		.where(and(eq(activityLogs.entity, 'order'), eq(activityLogs.entityId, orderId)));
export const U = (id: number, role: 'konsumen' | 'admin' | 'owner' = 'konsumen') =>
	({
		user: { id, role, name: 'x', email: 'x@x.id', mustChangePassword: false },
		sessionId: 's'
	}) as never;
export const GUEST = { user: null, sessionId: null } as never;

export async function cartAdd(userId: number, kind: 'product' | 'bundle', id: number, qty: number) {
	const r = await addToCart(userId, kind, id, qty);
	if (!r.ok) throw new Error(r.message);
}

export async function newOrder(userId = buyerId, product = kaosId, qty = 1) {
	await cartAdd(userId, 'product', product, qty);
	return createOrderFromCart(userId, SHIP);
}

/** Pesanan sampai status `diproses` */
export async function paidOrder() {
	const o = await newOrder();
	await submitPaymentProof(o.code, buyerId, '/uploads/proofs/a.png');
	await confirmPayment(o.code, adminId);
	return o;
}

export const expireNow = async (orderId: number) => {
	await db
		.update(orders)
		.set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
		.where(eq(orders.id, orderId));
};

export async function catchResult<T>(fn: () => Promise<T> | T) {
	try {
		return { ok: true as const, value: await fn() };
	} catch (e) {
		return { ok: false as const, error: e as { status?: number; kind?: string; message?: string } };
	}
}

/** Pasang di tingkat berkas tes: reset data sebelum tiap tes, bersihkan DB & unggahan sementara di akhir. */
export function useOrdersFixture() {
	beforeEach(reset);

	afterAll(async () => {
		assertTestDb();
		await closeDb(); // database sementara dihapus oleh tests/setup/global-setup.ts di akhir seluruh tes
		rmSync(UPLOAD_DIR!, { recursive: true, force: true });
	});
}
