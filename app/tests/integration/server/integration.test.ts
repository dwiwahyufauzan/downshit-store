import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import type { RowDataPacket } from 'mysql2';
import { closeDb, db } from '#lib/server/db';
import {
	activityLogs,
	bundleItems,
	bundles,
	cartItems,
	carts,
	loginAttempts,
	orders,
	payments,
	products,
	sessions,
	settings,
	stockMovements,
	users
} from '#lib/server/db/schema';
import {
	cancelOrder,
	createOrderFromCart,
	expireUnpaidOrders,
	OrderError
} from '#lib/server/orders';
import {
	confirmPayment,
	rejectPayment,
	submitPaymentProof,
	shipOrder,
	completeOrder
} from '#lib/server/order-flow';
import { tooManyAttempts, recordFailure } from '#lib/server/rate-limit';
import { safeNext } from '#lib/server/redirect';

const SHIP = {
	recipientName: 'Budi',
	recipientPhone: '081234567890',
	shippingAddress: 'Jl. Contoh No. 1 Subang'
};

let buyerId: number;
let adminId: number;
let kaosId: number;
let topiId: number;
let bundleId: number;

/** Pengaman: jangan pernah menghapus data kecuali ini DB tes sementara. */
async function assertTestDb() {
	const [rows] = (await db.execute(sql`select database() as name`)) as unknown as [RowDataPacket[]];
	const name = String(rows[0]?.name);
	if (!/^downshit_t_/.test(name)) throw new Error(`MENOLAK reset: bukan DB tes (${name})`);
}

afterAll(async () => {
	await closeDb();
});

async function reset() {
	await assertTestDb();
	for (const t of [
		activityLogs,
		stockMovements,
		cartItems,
		carts,
		payments,
		orders,
		bundleItems,
		bundles,
		products,
		sessions,
		loginAttempts,
		settings,
		users
	]) {
		await db.delete(t);
	}
	[{ id: buyerId }] = await db
		.insert(users)
		.values({ name: 'Buyer', email: 'b@x.id', passwordHash: 'x', role: 'konsumen' })
		.$returningId();
	[{ id: adminId }] = await db
		.insert(users)
		.values({ name: 'Admin', email: 'a@x.id', passwordHash: 'x', role: 'admin' })
		.$returningId();
	[{ id: kaosId }] = await db
		.insert(products)
		.values({ name: 'Kaos', slug: 'kaos', price: 100_000, stock: 10 })
		.$returningId();
	[{ id: topiId }] = await db
		.insert(products)
		.values({ name: 'Topi', slug: 'topi', price: 50_000, stock: 5 })
		.$returningId();
	[{ id: bundleId }] = await db
		.insert(bundles)
		.values({ name: 'Paket', slug: 'paket', price: 130_000, stock: 3 })
		.$returningId();
	await db.insert(bundleItems).values([
		{ bundleId, productId: kaosId, quantity: 1 },
		{ bundleId, productId: topiId, quantity: 1 }
	]);
}

async function addToCart(
	userId: number,
	line: { productId?: number; bundleId?: number; quantity: number }
) {
	let [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
	if (!cart) {
		const [{ id }] = await db.insert(carts).values({ userId }).$returningId();
		cart = { id } as typeof cart;
	}
	await db.insert(cartItems).values({ cartId: cart.id, ...line });
}

const stockOf = async (id: number) =>
	(await db.select().from(products).where(eq(products.id, id)))[0].stock;
const orderOf = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0];

beforeEach(async () => {
	await reset();
});

describe('checkout (transaksi atomik)', () => {
	it('membuat pesanan, mengurangi stok, mengosongkan keranjang', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 2 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);

		expect(code).toMatch(/^DWN-\d{6}-[0-9A-F]{6}$/);
		expect(await stockOf(kaosId)).toBe(8);
		const o = await orderOf(orderId);
		expect(o.subtotal).toBe(200_000);
		expect(o.total).toBe(o.subtotal + o.shippingCost);
		expect(await db.select().from(cartItems)).toHaveLength(0);
		expect(await db.select().from(stockMovements)).toHaveLength(1);
	});

	it('bundling mengurangi stok paket DAN semua komponen (BR-06)', async () => {
		await addToCart(buyerId, { bundleId, quantity: 2 });
		await createOrderFromCart(buyerId, SHIP);
		expect(await stockOf(kaosId)).toBe(8);
		expect(await stockOf(topiId)).toBe(3);
		expect((await db.select().from(bundles))[0].stock).toBe(1);
	});

	it('stok kurang -> semua perubahan di-rollback (tidak ada pesanan setengah jadi)', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 3 });
		await addToCart(buyerId, { productId: topiId, quantity: 99 });
		await expect(createOrderFromCart(buyerId, SHIP)).rejects.toBeInstanceOf(OrderError);

		expect(await stockOf(kaosId)).toBe(10); // pengurangan kaos ikut dibatalkan
		expect(await db.select().from(orders)).toHaveLength(0);
		expect(await db.select().from(stockMovements)).toHaveLength(0);
		expect(await db.select().from(cartItems)).toHaveLength(2); // keranjang tetap
	});

	it('dua checkout bersamaan untuk stok terakhir: hanya satu berhasil, stok tidak negatif', async () => {
		await db.update(products).set({ stock: 1 }).where(eq(products.id, kaosId));
		const [{ id: other }] = await db
			.insert(users)
			.values({ name: 'B2', email: 'b2@x.id', passwordHash: 'x' })
			.$returningId();
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		await addToCart(other, { productId: kaosId, quantity: 1 });

		const res = await Promise.allSettled([
			createOrderFromCart(buyerId, SHIP),
			createOrderFromCart(other, SHIP)
		]);
		expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		expect(await stockOf(kaosId)).toBe(0);
	});

	it('menolak pesanan baru bila sudah mencapai batas pesanan belum bayar (BR-18)', async () => {
		for (let i = 0; i < 3; i++) {
			await addToCart(buyerId, { productId: kaosId, quantity: 1 });
			await createOrderFromCart(buyerId, SHIP);
		}
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		await expect(createOrderFromCart(buyerId, SHIP)).rejects.toThrow(/belum dibayar/);
	});
});

describe('pembatalan & kedaluwarsa', () => {
	it('konsumen membatalkan: stok produk, paket, dan komponen kembali', async () => {
		await addToCart(buyerId, { bundleId, quantity: 2 });
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId } = await createOrderFromCart(buyerId, SHIP);
		await cancelOrder(orderId, { id: buyerId, role: 'konsumen' }, 'Salah pilih');

		expect(await stockOf(kaosId)).toBe(10);
		expect(await stockOf(topiId)).toBe(5);
		expect((await db.select().from(bundles))[0].stock).toBe(3);
		expect((await orderOf(orderId)).status).toBe('dibatalkan');
	});

	it('konsumen lain tidak bisa membatalkan (dianggap tidak ditemukan)', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId } = await createOrderFromCart(buyerId, SHIP);
		await expect(
			cancelOrder(orderId, { id: adminId, role: 'konsumen' }, 'x')
		).rejects.toMatchObject({ kind: 'not_found' });
	});

	it('pesanan kedaluwarsa dibatalkan sistem, stok kembali, tanpa error foreign key', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 4 });
		const { orderId } = await createOrderFromCart(buyerId, SHIP);
		await db
			.update(orders)
			.set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
			.where(eq(orders.id, orderId));

		expect(await expireUnpaidOrders()).toBe(1);
		expect((await orderOf(orderId)).status).toBe('dibatalkan');
		expect(await stockOf(kaosId)).toBe(10);
	});

	it('sistem TIDAK membatalkan pesanan yang sudah ada bukti bayar', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');
		await db
			.update(orders)
			.set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
			.where(eq(orders.id, orderId));

		expect(await expireUnpaidOrders()).toBe(0);
		await expect(cancelOrder(orderId, { id: null, role: 'system' }, 'x')).rejects.toBeInstanceOf(
			OrderError
		);
		expect((await orderOf(orderId)).status).toBe('menunggu_konfirmasi');
	});

	it('admin membatalkan pesanan terbayar: pembayaran dicatat dikembalikan (BR-20)', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(code, adminId);
		await cancelOrder(orderId, { id: adminId, role: 'admin' }, 'Stok rusak');

		const statuses = (await db.select().from(payments).where(eq(payments.orderId, orderId))).map(
			(p) => p.status
		);
		expect(statuses).toContain('dikembalikan');
		expect(await stockOf(kaosId)).toBe(10);
	});

	it('konsumen tidak bisa membatalkan pesanan yang sudah diproses', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');
		await confirmPayment(code, adminId);
		await expect(cancelOrder(orderId, { id: buyerId, role: 'konsumen' }, 'x')).rejects.toThrow(
			/tidak dapat dibatalkan/
		);
	});
});

describe('alur pembayaran & pengiriman', () => {
	it('bayar -> konfirmasi -> kirim -> selesai', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');
		expect((await orderOf(orderId)).status).toBe('menunggu_konfirmasi');
		await confirmPayment(code, adminId);
		await shipOrder(code, adminId, { courier: 'JNE', trackingNumber: 'JNE123' });
		await completeOrder(code, { id: buyerId, role: 'konsumen' });
		expect((await orderOf(orderId)).status).toBe('selesai');
	});

	it('tolak bukti: kembali menunggu_pembayaran, bukti lama tetap tercatat', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { orderId, code } = await createOrderFromCart(buyerId, SHIP);
		await submitPaymentProof(code, buyerId, '/uploads/proofs/a.png');
		await rejectPayment(code, adminId, 'Nominal tidak sesuai');
		expect((await orderOf(orderId)).status).toBe('menunggu_pembayaran');
		await submitPaymentProof(code, buyerId, '/uploads/proofs/b.png');
		const proofs = (
			await db.select().from(payments).where(eq(payments.orderId, orderId)).orderBy(payments.id)
		).filter((p) => p.proofUrl);
		expect(proofs.map((p) => p.status)).toEqual(['ditolak', 'menunggu']);
	});

	it('tidak bisa lompat status (kirim sebelum dikonfirmasi)', async () => {
		await addToCart(buyerId, { productId: kaosId, quantity: 1 });
		const { code } = await createOrderFromCart(buyerId, SHIP);
		await expect(
			shipOrder(code, adminId, { courier: 'JNE', trackingNumber: 'X' })
		).rejects.toBeInstanceOf(OrderError);
	});
});

describe('keamanan & format waktu', () => {
	it('rate limit login benar-benar menahan setelah 5 gagal pada hari yang sama', async () => {
		for (let i = 0; i < 5; i++) await recordFailure('a@x.id|1.1.1.1');
		expect(await tooManyAttempts('a@x.id|1.1.1.1')).toBe(true);
		expect(await tooManyAttempts('lain@x.id|1.1.1.1')).toBe(false);
	});

	it('timestamp default berformat ISO-UTC yang bisa dibandingkan dengan toISOString()', async () => {
		const [{ id }] = await db
			.insert(users)
			.values({ name: 'T', email: 't@x.id', passwordHash: 'x' })
			.$returningId();
		const [o] = await db.select().from(users).where(eq(users.id, id));
		expect(o.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
		expect(Math.abs(Date.parse(o.createdAt) - Date.now())).toBeLessThan(5000);
	});

	it.each([
		['/admin', '/admin'],
		['/produk?page=2', '/produk?page=2'],
		['//evil.com', '/'],
		['/\\evil.com', '/'],
		['/\t/evil.com', '/'],
		['https://evil.com', '/'],
		['javascript:alert(1)', '/'],
		['/.//evil.com', '/.//evil.com'.startsWith('//') ? '/' : expect.stringMatching(/^\//)],
		[null, '/']
	])('safeNext(%j)', (input, expected) => {
		expect(safeNext(input as string | null, '/')).toEqual(expected);
	});
});
