import { and, desc, eq, lt } from 'drizzle-orm';
import { error, fail } from '@sveltejs/kit';
import { afterCommit, db, transact, type Tx } from './db';
import { dbErrno } from './db/retry';
import { NOW_ISO, orders, payments, shipments, users } from './db/schema';
import { canTransition, type Status } from './order-status';
import { OrderError, expireUnpaidOrders } from './orders';
import { cancelTransaction } from './midtrans';
import { enabledMethods, reconcileGatewayPayments } from './gateway-payments';
import { getSettings } from './settings';
import { logActivity } from './activity';
import { notifyOrder, notifyVoucherGranted } from './notifications';
import { grantMilestoneVouchers, orderSpend } from './personal-vouchers';
import { notifyRestocked } from './stock-alerts';
import { PAYMENT_NOTE_GATEWAY_REPLACED } from '#lib/constants';

const notFound = () => new OrderError('Pesanan tidak ditemukan', 'not_found');

// Baris pesanan dikunci (`for update`) sebelum statusnya dibaca: transisi status bersamaan (konfirmasi ganda,
// konfirmasi vs batal, unggah bukti vs kedaluwarsa) berjalan satu per satu dan yang kedua melihat status terbaru.
const findByCode = async (tx: Tx, code: string) =>
	(await tx.select().from(orders).where(eq(orders.code, code)).limit(1).for('update'))[0];

// Dipanggil setelah baris pesanan terkunci, jadi tak ada pembayaran baru yang menyelip.
const latestPayment = async (tx: Tx, orderId: number) =>
	(
		await tx
			.select()
			.from(payments)
			.where(eq(payments.orderId, orderId))
			.orderBy(desc(payments.id))
			.limit(1)
			.for('update')
	)[0];

export function orderFail(e: unknown) {
	if (e instanceof OrderError) {
		if (e.kind === 'not_found') throw error(404, e.message);
		return fail(400, { message: e.message });
	}
	throw e;
}

/* ---------- Konsumen: unggah bukti pembayaran ---------- */
export async function submitPaymentProof(code: string, userId: number, proofUrl: string) {
	if (!enabledMethods(await getSettings()).includes('transfer_bank')) {
		throw new OrderError(
			'Transfer bank manual sedang tidak tersedia. Pilih metode pembayaran lain.'
		);
	}
	// pembayaran online yang masih terbuka dibatalkan agar pelanggan tidak membayar dua kali
	const gatewayToCancel: string[] = [];
	await transact(async (tx) => {
		gatewayToCancel.length = 0; // callback bisa diulang (deadlock): jangan menumpuk
		const o = await findByCode(tx, code);
		if (!o || o.userId !== userId) throw notFound();
		if (o.status !== 'menunggu_pembayaran') {
			throw new OrderError('Pesanan tidak dalam status menunggu pembayaran');
		}
		if (o.expiresAt && new Date(o.expiresAt).getTime() < Date.now()) {
			throw new OrderError('Batas waktu pembayaran pesanan ini sudah lewat');
		}

		// kunci baris pembayaran pesanan (urut id) sebelum menolaknya, sesudah baris pesanan
		const pays = await tx
			.select()
			.from(payments)
			.where(eq(payments.orderId, o.id))
			.orderBy(payments.id)
			.for('update');
		for (const p of pays) {
			if (!p.gatewayOrderId || p.status !== 'menunggu') continue;
			await tx
				.update(payments)
				.set({ status: 'ditolak', note: PAYMENT_NOTE_GATEWAY_REPLACED })
				.where(eq(payments.id, p.id));
			gatewayToCancel.push(p.gatewayOrderId);
		}

		await tx
			.insert(payments)
			.values({ orderId: o.id, amount: o.total, proofUrl, status: 'menunggu' });
		await tx
			.update(orders)
			.set({ status: 'menunggu_konfirmasi', updatedAt: NOW_ISO })
			.where(eq(orders.id, o.id));

		await logActivity(
			userId,
			'payment.proof',
			'order',
			o.id,
			`Bukti bayar pesanan ${o.code} diunggah oleh konsumen`,
			tx
		);
	});
	await Promise.all(gatewayToCancel.map(cancelTransaction));
}

/* ---------- Admin: konfirmasi pembayaran ---------- */
export async function confirmPayment(code: string, adminId: number) {
	return transact(async (tx) => {
		const o = await findByCode(tx, code);
		if (!o) throw notFound();
		if (!canTransition(o.status as Status, 'diproses')) {
			throw new OrderError('Status pesanan tidak valid untuk dikonfirmasi');
		}

		const pay = await latestPayment(tx, o.id);
		if (!pay || pay.status !== 'menunggu' || !pay.proofUrl || pay.gatewayOrderId) {
			throw new OrderError('Bukti transfer pembayaran belum diunggah atau tidak ditemukan');
		}

		const now = new Date().toISOString();
		await tx
			.update(payments)
			.set({ status: 'dikonfirmasi', confirmedBy: adminId, confirmedAt: now })
			.where(eq(payments.id, pay.id));
		await tx.update(orders).set({ status: 'diproses', updatedAt: now }).where(eq(orders.id, o.id));

		await logActivity(
			adminId,
			'payment.confirm',
			'order',
			o.id,
			`Pembayaran pesanan ${o.code} dikonfirmasi oleh admin`,
			tx
		);
		afterCommit(tx, () => notifyOrder(o.id, 'dibayar'));
	});
}

/* ---------- Admin: tolak bukti pembayaran ---------- */
export async function rejectPayment(code: string, adminId: number, reason: string) {
	const why = reason.trim();
	if (why.length < 5) throw new OrderError('Alasan penolakan wajib diisi (min. 5 karakter)');
	const cfg = await getSettings();

	return transact(async (tx) => {
		const o = await findByCode(tx, code);
		if (!o) throw notFound();
		if (
			o.status !== 'menunggu_konfirmasi' ||
			!canTransition('menunggu_konfirmasi', 'menunggu_pembayaran')
		) {
			throw new OrderError('Status pesanan tidak valid untuk ditolak');
		}

		const pay = await latestPayment(tx, o.id);
		if (!pay || pay.status !== 'menunggu') {
			throw new OrderError('Tidak ada bukti pembayaran yang sedang menunggu verifikasi');
		}

		const now = new Date().toISOString();
		await tx
			.update(payments)
			.set({ status: 'ditolak', note: why.slice(0, 255), confirmedBy: adminId, confirmedAt: now })
			.where(eq(payments.id, pay.id));

		// Batas waktu bayar baru agar pesanan tidak langsung kedaluwarsa
		const newExpires = new Date(Date.now() + cfg.paymentDeadlineHours * 3_600_000).toISOString();
		await tx
			.update(orders)
			.set({ status: 'menunggu_pembayaran', expiresAt: newExpires, updatedAt: now })
			.where(eq(orders.id, o.id));

		await logActivity(
			adminId,
			'payment.reject',
			'order',
			o.id,
			`Bukti transfer ${o.code} ditolak: ${why}`,
			tx
		);
		afterCommit(tx, () => notifyOrder(o.id, 'ditolak'));
	});
}

/* ---------- Admin: input pengiriman & nomor resi ---------- */
export type ShipmentInput = { courier: string; trackingNumber: string; note?: string };

export async function shipOrder(code: string, adminId: number, d: ShipmentInput) {
	return transact(async (tx) => {
		const o = await findByCode(tx, code);
		if (!o) throw notFound();
		if (!canTransition(o.status as Status, 'dikirim')) {
			throw new OrderError('Pesanan belum dapat dikirim (status harus sudah berstatus diproses)');
		}

		const now = new Date().toISOString();
		const values = {
			courier: d.courier,
			trackingNumber: d.trackingNumber,
			note: d.note ?? null,
			status: 'dikirim' as const,
			shippedAt: now
		};
		// baris pesanan sudah terkunci, jadi cek-lalu-tulis pengiriman ini tidak bisa diselip proses lain
		const [existing] = await tx
			.select()
			.from(shipments)
			.where(eq(shipments.orderId, o.id))
			.limit(1);
		if (existing) {
			await tx
				.update(shipments)
				.set({ ...values, updatedAt: now })
				.where(eq(shipments.orderId, o.id));
		} else {
			await tx.insert(shipments).values({ orderId: o.id, ...values });
		}

		await tx.update(orders).set({ status: 'dikirim', updatedAt: now }).where(eq(orders.id, o.id));

		await logActivity(
			adminId,
			'shipment.send',
			'order',
			o.id,
			`Pesanan ${o.code} dikirim via ${d.courier} (Resi: ${d.trackingNumber})`,
			tx
		);
		afterCommit(tx, () => notifyOrder(o.id, 'dikirim'));
	});
}

/* ---------- Admin: koreksi nomor resi ---------- */
export async function updateShipment(code: string, adminId: number, d: ShipmentInput) {
	return transact(async (tx) => {
		const o = await findByCode(tx, code);
		if (!o) throw notFound();
		if (o.status !== 'dikirim') {
			throw new OrderError('Resi hanya dapat dikoreksi saat pesanan berstatus dikirim');
		}

		await tx
			.update(shipments)
			.set({
				courier: d.courier,
				trackingNumber: d.trackingNumber,
				note: d.note ?? null,
				updatedAt: NOW_ISO
			})
			.where(eq(shipments.orderId, o.id));

		await logActivity(
			adminId,
			'shipment.update',
			'order',
			o.id,
			`Nomor resi pesanan ${o.code} dikoreksi menjadi ${d.trackingNumber} (${d.courier})`,
			tx
		);
	});
}

/* ---------- Konsumen / Sistem: tandai selesai ---------- */
type Actor = { id: number | null; role: 'konsumen' | 'system' };

export async function completeOrder(code: string, actor: Actor) {
	return transact(async (tx) => {
		const o = await findByCode(tx, code);
		if (!o) throw notFound();
		if (actor.role === 'konsumen' && o.userId !== actor.id) throw notFound();
		if (!canTransition(o.status as Status, 'selesai')) {
			throw new OrderError('Pesanan belum dalam status dikirim untuk diselesaikan');
		}

		const now = new Date().toISOString();
		await tx
			.update(shipments)
			.set({ status: 'diterima', deliveredAt: now, updatedAt: now })
			.where(eq(shipments.orderId, o.id));
		await tx.update(orders).set({ status: 'selesai', updatedAt: now }).where(eq(orders.id, o.id));

		await logActivity(
			actor.id,
			'order.complete',
			'order',
			o.id,
			`Pesanan ${o.code} diselesaikan oleh ${actor.role}`,
			tx
		);
		// ajak pelanggan memberi ulasan, baik diselesaikan sendiri maupun otomatis oleh sistem
		afterCommit(tx, () => notifyOrder(o.id, 'selesai'));

		// Hadiah pencapaian: total belanja (nilai produk setelah diskon, tanpa ongkir) pada pesanan selesai melewati
		// ambang aturan voucher pribadi. Kegagalan di sini tidak boleh membatalkan penyelesaian pesanan.
		// kunci baris pelanggan: dua pesanannya yang selesai bersamaan tidak menerbitkan hadiah pencapaian yang sama dua kali
		await tx.select({ id: users.id }).from(users).where(eq(users.id, o.userId)).for('update');
		try {
			const granted = await grantMilestoneVouchers(tx, o.userId, orderSpend(o));
			if (granted.length > 0) {
				afterCommit(tx, () =>
					notifyVoucherGranted(
						o.userId,
						granted.map((g) => g.id)
					)
				);
			}
		} catch (e) {
			// deadlock/lock timeout sudah me-rollback transaksi di MySQL: biarkan `transact` mengulang, jangan ditelan
			if (dbErrno(e) === 1213 || dbErrno(e) === 1205) throw e;
			console.error('[order] gagal menerbitkan voucher pencapaian', o.code, e);
		}
	});
}

/* ---------- Auto-complete pesanan terkirim (BR-22) ---------- */
export async function autoCompleteShippedOrders(limit = 200): Promise<number> {
	const { autoCompleteDays } = await getSettings();
	const cutoff = new Date(Date.now() - autoCompleteDays * 86_400_000).toISOString();

	const due = await db
		.select({ code: orders.code })
		.from(orders)
		.innerJoin(shipments, eq(shipments.orderId, orders.id))
		.where(and(eq(orders.status, 'dikirim'), lt(shipments.shippedAt, cutoff)))
		.limit(limit);

	let done = 0;
	for (const { code } of due) {
		try {
			await completeOrder(code, { id: null, role: 'system' });
			done++;
		} catch (e) {
			if (e instanceof OrderError) continue;
			console.error('[auto-complete] gagal:', code, e);
		}
	}
	return done;
}

/* ---------- Pemeliharaan Otomatis Ringan (cadangan bila cron belum dipasang) ---------- */
let lastLightRun = 0;
export async function runLightMaintenance() {
	if (Date.now() - lastLightRun < 300_000) return; // maks 1x per 5 menit
	lastLightRun = Date.now();
	const jobs = [
		expireUnpaidOrders(),
		autoCompleteShippedOrders(),
		reconcileGatewayPayments(),
		notifyRestocked()
	];
	for (const r of await Promise.allSettled(jobs)) {
		if (r.status === 'rejected') console.error('[maintenance error]:', r.reason);
	}
}
