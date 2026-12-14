import { and, asc, count, eq, inArray, lt } from 'drizzle-orm';
import { afterCommit, db, transact, type Tx } from './db';
import { dbErrno } from './db/retry';
import {
	NOW_ISO,
	bundleItems,
	bundles,
	cartItems,
	carts,
	orderItemComponents,
	orderItems,
	orders,
	payments,
	products,
	shipments,
	users
} from './db/schema';
import {
	decreaseBundleStock,
	decreaseProductStock,
	increaseBundleStock,
	increaseProductStock
} from './stock';
import { getSettings } from './settings';
import { checkSize } from './cart';
import { decodeSelection } from '#lib/utils/sizes';
import { addressColumns, type AddressParts } from '#lib/utils/address';
import { CANCEL_REASON_EXPIRED, PAYMENT_NOTE_ORDER_CANCELLED } from '#lib/constants';
import { logActivity } from './activity';
import { generateOrderCode } from './codes';
import { canCancel, type Status } from './order-status';
import { OrderError } from './order-error';
import { cancelTransaction } from './midtrans';
import { syncPendingForOrder } from './gateway-payments';
import { notifyOrder } from './notifications';
import { planVouchers, redeemVoucher, releaseVoucher } from './vouchers';
import { getLivePromos } from './promos';

export { OrderError };

type ShippingInfo = {
	recipientName: string;
	recipientPhone: string;
	shippingAddress: string;
	notes?: string;
	/** Simpan HP & alamat penerima sebagai default profil konsumen */
	saveToProfile?: boolean;
	/** Alamat terstruktur yang ikut disimpan ke profil; tanpa ini hanya teks alamat (kolom terstruktur dikosongkan) */
	addressParts?: AddressParts;
	/** Kode desa/kelurahan (Kemendagri) tujuan; ikut disimpan ke pesanan dan (bila diminta) profil */
	villageCode?: string | null;
	/** Kode voucher yang dipakai (satu); divalidasi ulang & kuotanya diambil di dalam transaksi pesanan */
	voucherCode?: string;
	/** Kode voucher pilihan pelanggan: maks. satu diskon barang + satu ongkir (menggantikan `voucherCode`) */
	voucherCodes?: string[];
	/** Kelompok yang dipilihkan voucher OTOMATIS bila pelanggan tidak memilih. Tanpa ini: tanpa pemilihan otomatis. */
	autoVouchers?: { items?: boolean; shipping?: boolean };
	/** Layanan kirim terpilih (harga sudah dihitung ulang server). Tanpa ini: ongkir flat pengaturan toko */
	shipping?: { cost: number; service: string | null; etd: string | null };
};

/** Kode pesanan acak bentrok dengan yang sudah ada (indeks unik uq_orders_code) — sangat jarang. */
const isCodeCollision = (e: unknown) => {
	if (dbErrno(e) !== 1062) return false;
	const x = e as { message?: string; cause?: { message?: string } };
	return /uq_orders_code/.test(`${x.message ?? ''} ${x.cause?.message ?? ''}`);
};

/**
 * Kunci baris paket & produk (urut id: bundling dulu, lalu produk; urutan yang sama di mana-mana menekan deadlock)
 * sebelum stok diubah. Komponen paket ikut terkunci.
 */
async function lockStockRows(tx: Tx, bundleIds: number[], productIds: number[]) {
	const bIds = [...new Set(bundleIds)].sort((a, b) => a - b);
	if (bIds.length > 0) {
		await tx
			.select({ id: bundles.id })
			.from(bundles)
			.where(inArray(bundles.id, bIds))
			.orderBy(bundles.id)
			.for('update');
	}
	const pIds = new Set(productIds);
	if (bIds.length > 0) {
		const comps = await tx
			.select({ productId: bundleItems.productId })
			.from(bundleItems)
			.where(inArray(bundleItems.bundleId, bIds));
		for (const c of comps) pIds.add(c.productId);
	}
	if (pIds.size > 0) {
		await tx
			.select({ id: products.id })
			.from(products)
			.where(inArray(products.id, [...pIds]))
			.orderBy(products.id)
			.for('update');
	}
}

export async function createOrderFromCart(userId: number, ship: ShippingInfo) {
	for (let attempt = 0; ; attempt++) {
		try {
			return await createOrderOnce(userId, ship);
		} catch (e) {
			if (attempt < 2 && isCodeCollision(e)) continue;
			throw e;
		}
	}
}

async function createOrderOnce(userId: number, ship: ShippingInfo) {
	const cfg = await getSettings();

	return transact(async (tx) => {
		// kunci baris pengguna: pesanan serentak milik satu pengguna berjalan satu per satu (batas BR-18 & keranjang yang sama
		// tidak bisa dipakai dua kali)
		await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

		// BR-18: batasi pesanan yang BELUM dibayar (anti-penimbunan stok)
		const [unpaid] = await tx
			.select({ n: count() })
			.from(orders)
			.where(and(eq(orders.userId, userId), eq(orders.status, 'menunggu_pembayaran')));

		if ((unpaid?.n ?? 0) >= cfg.maxUnpaidOrders) {
			throw new OrderError(
				`Anda sudah memiliki ${cfg.maxUnpaidOrders} pesanan yang belum dibayar. Bayar atau batalkan salah satunya sebelum membuat pesanan baru.`
			);
		}

		// kunci keranjang: tambah/ubah isi keranjang (addToCart) menunggu sampai pesanan ini selesai
		const [cart] = await tx
			.select()
			.from(carts)
			.where(eq(carts.userId, userId))
			.limit(1)
			.for('update');
		if (!cart) throw new OrderError('Keranjang belanja kosong');

		const all = await tx
			.select()
			.from(cartItems)
			.where(eq(cartItems.cartId, cart.id))
			.orderBy(cartItems.id);
		if (all.length === 0) throw new OrderError('Keranjang belanja kosong');
		// hanya baris yang dicentang yang dipesan; sisanya tetap di keranjang
		const lines = all.filter((ln) => ln.isSelected);
		if (lines.length === 0) throw new OrderError('Pilih minimal satu item untuk di-checkout');

		// kunci semua baris stok yang akan dikurangi (urut id) sebelum dibaca/dikurangi: tidak ada oversell antar pesanan serentak
		await lockStockRows(
			tx,
			lines.flatMap((ln) => (ln.bundleId ? [ln.bundleId] : [])),
			lines.flatMap((ln) => (ln.productId ? [ln.productId] : []))
		);

		const shippingCost = ship.shipping?.cost ?? cfg.shippingCost;
		const code = generateOrderCode();
		// BR-17: batas bayar dari pengaturan toko
		const expiresAt = new Date(Date.now() + cfg.paymentDeadlineHours * 3_600_000).toISOString();

		const [created] = await tx.insert(orders).values({
			code,
			userId,
			status: 'menunggu_pembayaran',
			subtotal: 0,
			shippingCost,
			total: 0,
			recipientName: ship.recipientName,
			recipientPhone: ship.recipientPhone,
			shippingAddress: ship.shippingAddress,
			shippingPostalCode: ship.addressParts?.postalCode ?? null,
			shippingVillageCode: ship.villageCode ?? null,
			shippingService: ship.shipping?.service ?? null,
			shippingEtd: ship.shipping?.etd ?? null,
			notes: ship.notes ?? null,
			expiresAt
		});

		const orderId = created.insertId;
		const meta = { type: 'penjualan', refType: 'order', refId: orderId, by: userId } as const;
		let subtotal = 0;
		// bagian subtotal yang berhak voucher: produk satuan non-eksklusif saja (paket bundling tidak pernah)
		let voucherBase = 0;

		for (const ln of lines) {
			if (ln.productId) {
				const [p] = await tx.select().from(products).where(eq(products.id, ln.productId)).limit(1);
				if (!p || !p.isActive || p.deletedAt) {
					throw new OrderError(`Produk "${p?.name ?? 'item'}" sudah tidak tersedia`);
				}
				const chk = await checkSize(tx, 'product', p.id, ln.size);
				if (!chk.ok) throw new OrderError(`${p.name}: ${chk.message}`);
				if (!(await decreaseProductStock(tx, p.id, ln.quantity, meta, ln.size))) {
					throw new OrderError(
						`Stok produk "${p.name}"${ln.size ? ` ukuran ${ln.size}` : ''} tidak mencukupi`
					);
				}

				// harga promo yang sedang berlaku dikunci ke pesanan (snapshot); produk promo tidak ikut voucher diskon
				const promo = (await getLivePromos(tx, [p.id])).get(p.id);
				const unitPrice = promo?.promoPrice ?? p.price;
				const lineSubtotal = unitPrice * ln.quantity;
				subtotal += lineSubtotal;
				if (p.voucherEligible && !promo) voucherBase += lineSubtotal;
				await tx.insert(orderItems).values({
					orderId,
					itemType: 'product',
					productId: p.id,
					itemName: p.name,
					unitPrice,
					quantity: ln.quantity,
					subtotal: lineSubtotal,
					size: ln.size
				});
			} else if (ln.bundleId) {
				const [b] = await tx.select().from(bundles).where(eq(bundles.id, ln.bundleId)).limit(1);
				if (!b || !b.isActive || b.deletedAt) {
					throw new OrderError(`Paket bundling "${b?.name ?? 'paket'}" sudah tidak tersedia`);
				}
				const chk = await checkSize(tx, 'bundle', b.id, ln.size);
				if (!chk.ok) throw new OrderError(`Paket "${b.name}": ${chk.message}`);
				const picked = decodeSelection(ln.size);
				if (!(await decreaseBundleStock(tx, b.id, ln.quantity, meta))) {
					throw new OrderError(`Stok paket bundling "${b.name}" tidak mencukupi`);
				}

				const lineSubtotal = b.price * ln.quantity;
				subtotal += lineSubtotal;
				const [oi] = await tx.insert(orderItems).values({
					orderId,
					itemType: 'bundle',
					bundleId: b.id,
					itemName: b.name,
					unitPrice: b.price,
					quantity: ln.quantity,
					subtotal: lineSubtotal,
					size: ln.size
				});

				// BR-06: stok tiap produk komponen ikut berkurang; simpan snapshot untuk pembatalan
				const comps = await tx
					.select()
					.from(bundleItems)
					.where(eq(bundleItems.bundleId, b.id))
					.orderBy(bundleItems.id);
				if (comps.length === 0) throw new OrderError(`Paket "${b.name}" tidak valid (tanpa isi)`);
				for (const c of comps) {
					const requiredQty = c.quantity * ln.quantity;
					const [cp] = await tx
						.select()
						.from(products)
						.where(eq(products.id, c.productId))
						.limit(1);
					if (!cp || !cp.isActive || cp.deletedAt) {
						throw new OrderError(`Komponen paket "${b.name}" sudah tidak tersedia`);
					}
					const compSize = picked[c.productId] ?? '';
					const ok = await decreaseProductStock(
						tx,
						c.productId,
						requiredQty,
						{ ...meta, note: `Komponen paket "${b.name}"` },
						compSize
					);
					if (!ok) {
						throw new OrderError(
							`Stok "${cp.name}"${compSize ? ` ukuran ${compSize}` : ''} untuk paket "${b.name}" tidak mencukupi`
						);
					}

					await tx.insert(orderItemComponents).values({
						orderItemId: oi.insertId,
						productId: c.productId,
						quantity: requiredQty,
						size: compSize
					});
				}
			}
		}

		// Voucher: maks. satu diskon barang + satu ongkir. Rencananya dihitung dengan fungsi yang SAMA dengan pratinjau
		// checkout, lalu kuota tiap voucher diambil atomik di sini (gagal = seluruh pesanan dibatalkan).
		const codes = ship.voucherCodes ?? (ship.voucherCode ? [ship.voucherCode] : []);
		const plan = await planVouchers(
			tx,
			userId,
			{ eligibleSubtotal: voucherBase, cartSubtotal: subtotal, shippingCost },
			{ codes, auto: ship.autoVouchers ?? { items: false, shipping: false } }
		);
		if (plan.error) throw new OrderError(plan.error);
		// kuota diambil urut id voucher (kunci baris berurutan menekan deadlock antar pesanan serentak)
		const picks = [plan.items, plan.shipping].flatMap((v) => (v ? [v] : []));
		picks.sort((a, b) => a.voucher.id - b.voucher.id);
		for (const picked of picks) {
			if (!(await redeemVoucher(tx, picked.voucher.id, userId, orderId))) {
				throw new OrderError('Kuota voucher ini baru saja habis.');
			}
		}
		const discount = plan.items?.discount ?? 0;
		const shippingDiscount = plan.shipping?.discount ?? 0;
		const total = subtotal - discount + shippingCost - shippingDiscount;
		await tx
			.update(orders)
			.set({
				subtotal,
				total,
				discount,
				voucherCode: plan.items?.voucher.code ?? null,
				shippingDiscount,
				shippingVoucherCode: plan.shipping?.voucher.code ?? null
			})
			.where(eq(orders.id, orderId));
		// BR-20: TIDAK ada baris payments di sini; satu baris dibuat per unggahan bukti (order-flow)
		await tx.insert(shipments).values({ orderId, status: 'belum_dikirim' });
		await tx.delete(cartItems).where(
			inArray(
				cartItems.id,
				lines.map((ln) => ln.id)
			)
		);

		if (ship.saveToProfile) {
			await tx
				.update(users)
				.set({
					phone: ship.recipientPhone,
					...addressColumns(ship.addressParts ?? null, ship.villageCode ?? null),
					...(ship.addressParts ? {} : { address: ship.shippingAddress })
				})
				.where(eq(users.id, userId));
		}

		await logActivity(
			userId,
			'order.create',
			'order',
			orderId,
			`Pesanan ${code} berhasil dibuat senilai Rp ${total.toLocaleString('id-ID')}`,
			tx
		);
		afterCommit(tx, () => notifyOrder(orderId, 'dibuat'));

		return { orderId, code };
	});
}

const CANT_CANCEL_MSG = {
	konsumen: 'Pesanan sudah diproses dan tidak dapat dibatalkan',
	admin: 'Pesanan dengan status ini tidak dapat dibatalkan',
	system: 'Pesanan tidak dapat dibatalkan otomatis'
} as const;

/** `actor.id` null = sistem (kedaluwarsa). Aturan siapa-boleh-batal-apa ada di `CANCELLABLE_BY`. */
export async function cancelOrder(
	orderId: number,
	actor: { id: number | null; role: 'konsumen' | 'admin' | 'system' },
	reason: string
) {
	// transaksi online yang belum dibayar ikut dibatalkan di Midtrans (VA/kode bayar langsung tidak berlaku)
	const gatewayToCancel: string[] = [];
	await transact(async (tx) => {
		gatewayToCancel.length = 0; // callback bisa diulang (deadlock): jangan menumpuk
		// kunci baris pesanan: dua pembatalan serentak (atau batal vs konfirmasi bayar) berurutan, jadi stok & kuota voucher
		// tidak pernah dikembalikan dua kali; status dibaca SETELAH terkunci
		const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1).for('update');
		if (!o) throw new OrderError('Pesanan tidak ditemukan', 'not_found');

		if (actor.role === 'konsumen' && o.userId !== actor.id) {
			throw new OrderError('Pesanan tidak ditemukan', 'not_found');
		}
		if (!canCancel(actor.role, o.status as Status)) {
			throw new OrderError(CANT_CANCEL_MSG[actor.role]);
		}
		if (actor.role === 'admin' && reason.trim().length < 5) {
			throw new OrderError('Alasan pembatalan wajib diisi (min. 5 karakter)');
		}
		// pengaman: job otomatis tidak boleh membatalkan pesanan yang batas bayarnya belum lewat
		if (actor.role === 'system' && o.expiresAt && new Date(o.expiresAt).getTime() > Date.now()) {
			throw new OrderError('Belum melewati batas waktu pembayaran');
		}

		const meta = { type: 'pembatalan', refType: 'order', refId: orderId, by: actor.id } as const;
		const items = await tx
			.select()
			.from(orderItems)
			.where(eq(orderItems.orderId, orderId))
			.orderBy(orderItems.id);

		// komponen paket dari snapshot pesanan (bukan komposisi paket saat ini)
		const compsOf = new Map<number, (typeof orderItemComponents.$inferSelect)[]>();
		for (const it of items) {
			if (it.itemType !== 'bundle') continue;
			compsOf.set(
				it.id,
				await tx
					.select()
					.from(orderItemComponents)
					.where(eq(orderItemComponents.orderItemId, it.id))
					.orderBy(orderItemComponents.id)
			);
		}

		// kunci baris stok (urut id) sebelum dikembalikan, urutan yang sama dengan createOrder
		await lockStockRows(
			tx,
			items.flatMap((it) => (it.itemType === 'bundle' && it.bundleId ? [it.bundleId] : [])),
			items.flatMap((it) => [
				...(it.itemType === 'product' && it.productId ? [it.productId] : []),
				...(compsOf.get(it.id) ?? []).map((c) => c.productId)
			])
		);

		for (const it of items) {
			if (it.itemType === 'product' && it.productId) {
				await increaseProductStock(tx, it.productId, it.quantity, meta, it.size);
			} else if (it.itemType === 'bundle' && it.bundleId) {
				await increaseBundleStock(tx, it.bundleId, it.quantity, meta);
				for (const c of compsOf.get(it.id) ?? []) {
					await increaseProductStock(tx, c.productId, c.quantity, meta, c.size);
				}
			}
		}

		// BR-20: pembayaran sudah dikonfirmasi → refund manual dicatat; bukti yang menunggu → ditolak
		// (baris pembayaran dikunci setelah baris pesanan: urutan yang sama dengan konfirmasi/penolakan bayar)
		const pays = await tx
			.select()
			.from(payments)
			.where(eq(payments.orderId, orderId))
			.orderBy(payments.id)
			.for('update');
		for (const p of pays) {
			if (p.status === 'dikonfirmasi') {
				await tx
					.update(payments)
					.set({ status: 'dikembalikan', note: `Pesanan dibatalkan: ${reason}`.slice(0, 255) })
					.where(eq(payments.id, p.id));
			} else if (p.status === 'menunggu') {
				await tx
					.update(payments)
					.set({ status: 'ditolak', note: PAYMENT_NOTE_ORDER_CANCELLED })
					.where(eq(payments.id, p.id));
				if (p.gatewayOrderId) gatewayToCancel.push(p.gatewayOrderId);
			}
		}

		await releaseVoucher(tx, orderId); // kuota voucher kembali (juga untuk pesanan kedaluwarsa)

		await tx
			.update(orders)
			.set({
				status: 'dibatalkan',
				cancelReason: reason.slice(0, 255),
				cancelledAt: new Date().toISOString(),
				updatedAt: NOW_ISO
			})
			.where(eq(orders.id, orderId));

		await logActivity(
			actor.id,
			'order.cancel',
			'order',
			orderId,
			`Pesanan ${o.code} dibatalkan (${reason})`,
			tx
		);
		afterCommit(tx, () => notifyOrder(orderId, 'dibatalkan'));
	});
	await Promise.all(gatewayToCancel.map(cancelTransaction));
}

/** Batalkan semua pesanan menunggu_pembayaran yang melewati batas bayar. */
export async function expireUnpaidOrders(limit = 200): Promise<number> {
	const now = new Date().toISOString();
	const due = await db
		.select({ id: orders.id })
		.from(orders)
		.where(and(eq(orders.status, 'menunggu_pembayaran'), lt(orders.expiresAt, now)))
		.orderBy(asc(orders.expiresAt))
		.limit(limit);

	let done = 0;
	for (const { id } of due) {
		try {
			// pembayaran online yang lunas persis di batas waktu (notifikasi telat) jangan sampai dibatalkan
			// Status transaksi online tak bisa dipastikan (Midtrans timeout/5xx): jangan batalkan, coba lagi di putaran cron berikutnya
			if (!(await syncPendingForOrder(id))) continue;
			await cancelOrder(id, { id: null, role: 'system' }, CANCEL_REASON_EXPIRED);
			done++;
		} catch (e) {
			// OrderError = status sudah berubah (mis. bukti baru diunggah): wajar dilewati
			if (!(e instanceof OrderError)) console.error('[expire] gagal membatalkan pesanan', id, e);
		}
	}
	return done;
}
