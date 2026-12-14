/**
 * Voucher PRIBADI: berasal dari `voucher_rules` dan hanya bisa dipakai pemiliknya.
 *  - welcome   → DIKLAIM sendiri oleh pengguna baru (belum pernah berbelanja) lewat tombol "Klaim", satu kali
 *  - milestone → diterbitkan otomatis saat TOTAL BELANJA (Rp) pada pesanan SELESAI milik pengguna MELEWATI ambang
 *                aturan (sekali, atau berulang dengan target yang makin tinggi bila `repeat`, lihat `milestoneTarget`). Hanya pesanan yang melewati ambang yang memicu hadiah, jadi
 *                pelanggan lama tidak mendadak menerima banyak voucher ketika aturan baru dibuat.
 * Penerbitan idempoten: indeks unik (rule, pemilik, tahap) di tabel vouchers membuat satu pencapaian tidak
 * pernah menerbitkan dua voucher, bahkan bila dipanggil berulang.
 *
 * Fungsi penerbitan (klaim & milestone) dipanggil di dalam `transact()` agar atomik dengan peristiwa pemicunya.
 * Konkurensi: penerbitan ganda dicegah INDEKS UNIK (insert langsung, galat 1062 = sudah terbit), bukan cek-lalu-tulis;
 * hadiah milestone juga mengunci baris pengguna agar hitungan total belanja dua pesanan serentak tidak saling luput.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { dbErrno } from './db/retry';
import { orders, users, voucherRules, vouchers } from './db/schema';
import { formatRupiah } from '#lib/utils/format';
import { logActivity } from './activity';
import { voucherStatus } from './vouchers';

type Exec = typeof db | Tx;
export type VoucherRow = typeof vouchers.$inferSelect;
export type VoucherRuleRow = typeof voucherRules.$inferSelect;

const DAY = 86_400_000;
/** Batas pengaman: satu pesanan tidak menerbitkan lebih dari ini walau ambang sangat kecil. */
const MAX_GRANTS_PER_RULE = 20;
// tanpa huruf/angka yang mudah tertukar (0/O, 1/I)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PREFIX = { welcome: 'WELCOME', milestone: 'LOYAL' } as const;

const randomSuffix = (n = 6) =>
	Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join('');

/** Nilai belanja sebuah pesanan untuk hitungan pencapaian: produk setelah diskon voucher, TANPA ongkos kirim. */
export const orderSpend = (o: { subtotal: number; discount: number }) =>
	Math.max(0, o.subtotal - o.discount);

/** Total belanja (Rp) pada pesanan SELESAI milik pengguna (nilai produk setelah diskon, tanpa ongkir). */
export async function sumCompletedSpend(ex: Exec, userId: number): Promise<number> {
	const [r] = await ex
		.select({ n: sql<number>`COALESCE(SUM(${orders.subtotal} - ${orders.discount}), 0)` })
		.from(orders)
		.where(and(eq(orders.userId, userId), eq(orders.status, 'selesai')));
	return Number(r?.n ?? 0);
}

/**
 * Target total belanja (Rp) untuk hadiah ke-`k` aturan berulang. Setelah pelanggan memenuhi satu target, target
 * berikutnya LEBIH TINGGI dari sebelumnya: celahnya melebar tiap tahap (t, 2t, 3t, ...), jadi target t = 500.000
 * berjalan 500.000 → 1.500.000 → 3.000.000 → 5.000.000. Aturan sekali pakai tetap satu target (`t`).
 */
export const milestoneTarget = (t: number, k: number) => (t * k * (k + 1)) / 2;

/** Jumlah hadiah (tahap) aturan berulang yang sudah tercapai pada total belanja `total`. */
export function milestonesReached(t: number, total: number): number {
	if (t < 1 || total < t) return 0;
	let k = Math.floor((Math.sqrt(1 + (8 * total) / t) - 1) / 2);
	// koreksi galat pembulatan desimal di sekitar batas tahap
	while (milestoneTarget(t, k + 1) <= total) k++;
	while (k > 0 && milestoneTarget(t, k) > total) k--;
	return k;
}

/**
 * Terbitkan satu voucher dari aturan; null bila tahap itu sudah pernah diterbitkan untuk pengguna ini.
 * Insert langsung dengan indeks unik `uq_voucher_grant` sebagai penjaga: permintaan serentak yang sama-sama lolos
 * cek awal akan menunggu yang pertama commit lalu mendapat 1062, sehingga voucher tidak pernah terbit dua kali.
 */
async function issue(
	tx: Tx,
	rule: VoucherRuleRow,
	userId: number,
	milestone: number
): Promise<VoucherRow | null> {
	const grantExists = async () => {
		const [row] = await tx
			.select({ id: vouchers.id })
			.from(vouchers)
			.where(
				and(
					eq(vouchers.ruleId, rule.id),
					eq(vouchers.ownerUserId, userId),
					eq(vouchers.milestone, milestone)
				)
			)
			.limit(1);
		return row !== undefined;
	};
	if (await grantExists()) return null;

	for (let attempt = 0; attempt < 6; attempt++) {
		const code = `${PREFIX[rule.kind]}-${randomSuffix()}`;
		let id: number;
		try {
			const [res] = await tx.insert(vouchers).values({
				code,
				description:
					rule.kind === 'welcome'
						? 'Voucher selamat datang (diklaim)'
						: `Hadiah belanja ${formatRupiah(rule.thresholdAmount ?? 0)}`,
				type: rule.type,
				value: rule.value,
				minSubtotal: rule.minSubtotal,
				maxDiscount: rule.type === 'percent' ? rule.maxDiscount : null,
				endsAt: new Date(Date.now() + rule.validDays * DAY).toISOString(),
				usageLimit: 1,
				perUserLimit: 1,
				isActive: true,
				showOnHome: false,
				ownerUserId: userId,
				ruleId: rule.id,
				milestone
			});
			id = res.insertId;
		} catch (e) {
			if (dbErrno(e) !== 1062) throw e;
			// duplikat: tahap ini baru saja diterbitkan transaksi lain (selesai commit), atau hanya kode acak yang bentrok
			if (await grantExists()) return null;
			continue;
		}
		const [row] = await tx.select().from(vouchers).where(eq(vouchers.id, id));
		await logActivity(
			null,
			'voucher.grant',
			'voucher',
			row.id,
			`Voucher pribadi ${row.code} diterbitkan (${rule.name}) untuk pengguna #${userId}`,
			tx
		);
		return row;
	}
	throw new Error('Gagal membuat kode voucher unik');
}

const activeRules = (ex: Exec, kind: 'welcome' | 'milestone') =>
	ex
		.select()
		.from(voucherRules)
		.where(and(eq(voucherRules.kind, kind), eq(voucherRules.isActive, true)))
		.orderBy(asc(voucherRules.id));

/**
 * "Pengguna baru" = belum punya pesanan yang berjalan/selesai (pesanan yang dibatalkan tidak dihitung), jadi
 * voucher selamat datang menjadi dorongan untuk pembelian pertama.
 */
export async function isNewBuyer(ex: Exec, userId: number): Promise<boolean> {
	const [r] = await ex
		.select({ id: orders.id })
		.from(orders)
		.where(and(eq(orders.userId, userId), ne(orders.status, 'dibatalkan')))
		.limit(1);
	return !r;
}

/** Aturan selamat datang yang BISA diklaim pengguna ini sekarang (aktif, belum diklaim, masih pengguna baru). */
export async function claimableWelcomeRules(ex: Exec, userId: number): Promise<VoucherRuleRow[]> {
	if (!(await isNewBuyer(ex, userId))) return [];
	const out: VoucherRuleRow[] = [];
	for (const r of await activeRules(ex, 'welcome')) {
		const [claimed] = await ex
			.select({ id: vouchers.id })
			.from(vouchers)
			.where(
				and(eq(vouchers.ruleId, r.id), eq(vouchers.ownerUserId, userId), eq(vouchers.milestone, 0))
			)
			.limit(1);
		if (!claimed) out.push(r);
	}
	return out;
}

export type ClaimResult =
	| { ok: true; voucher: VoucherRow }
	| { ok: false; reason: 'tidak_tersedia' | 'sudah_diklaim' | 'bukan_pengguna_baru' };

/** Klaim voucher selamat datang dari satu aturan. Idempoten: klaim kedua → `sudah_diklaim`, tanpa voucher baru. */
export async function claimWelcomeVoucher(
	tx: Tx,
	userId: number,
	ruleId: number
): Promise<ClaimResult> {
	const [rule] = await tx
		.select()
		.from(voucherRules)
		.where(
			and(
				eq(voucherRules.id, ruleId),
				eq(voucherRules.kind, 'welcome'),
				eq(voucherRules.isActive, true)
			)
		)
		.limit(1);
	if (!rule) return { ok: false, reason: 'tidak_tersedia' };
	const [already] = await tx
		.select({ id: vouchers.id })
		.from(vouchers)
		.where(
			and(eq(vouchers.ruleId, rule.id), eq(vouchers.ownerUserId, userId), eq(vouchers.milestone, 0))
		)
		.limit(1);
	if (already) return { ok: false, reason: 'sudah_diklaim' };
	if (!(await isNewBuyer(tx, userId))) return { ok: false, reason: 'bukan_pengguna_baru' };
	// klaim serentak oleh pengguna yang sama: `issue` mengandalkan indeks unik, yang kalah mendapat null → sudah_diklaim
	const voucher = await issue(tx, rule, userId, 0);
	return voucher ? { ok: true, voucher } : { ok: false, reason: 'sudah_diklaim' };
}

/**
 * Dipanggil tepat setelah sebuah pesanan berstatus `selesai` (status sudah diubah di transaksi yang sama).
 * `spend` = nilai belanja pesanan itu (lihat `orderSpend`); total sebelum pesanan = total sekarang − spend.
 */
export async function grantMilestoneVouchers(
	tx: Tx,
	userId: number,
	spend: number
): Promise<VoucherRow[]> {
	const rules = await activeRules(tx, 'milestone');
	if (rules.length === 0) return [];
	// Kunci baris pengguna: dua pesanan selesai serentak membaca total belanja bergantian (bukan bersamaan), sehingga
	// pelintasan ambang oleh gabungan keduanya tidak luput dari kedua transaksi (READ COMMITTED tak melihat yang belum commit)
	await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
	const total = await sumCompletedSpend(tx, userId);
	const before = Math.max(0, total - spend);
	const out: VoucherRow[] = [];
	for (const rule of rules) {
		const t = rule.thresholdAmount;
		if (!t || t < 1) continue;
		const from = rule.repeat ? milestonesReached(t, before) + 1 : 1;
		const to = rule.repeat ? milestonesReached(t, total) : before < t && total >= t ? 1 : 0;
		for (let k = from; k <= Math.min(to, from + MAX_GRANTS_PER_RULE - 1); k++) {
			const v = await issue(tx, rule, userId, k);
			if (v) out.push(v);
		}
	}
	return out;
}

/* ---------------------------------------------------------------- tampilan pelanggan */

export type PersonalVoucherState = 'aktif' | 'terpakai' | 'kedaluwarsa' | 'nonaktif';
export type PersonalVoucher = VoucherRow & { state: PersonalVoucherState };

/** Status voucher pribadi dari sudut pandang pemilik. */
export function personalState(
	v: Pick<VoucherRow, 'isActive' | 'endsAt' | 'startsAt' | 'usageLimit' | 'usedCount'>,
	now = new Date()
): PersonalVoucherState {
	const s = voucherStatus(v, now);
	if (s === 'aktif') return 'aktif';
	if (s === 'habis') return 'terpakai';
	if (s === 'kedaluwarsa') return 'kedaluwarsa';
	return 'nonaktif'; // nonaktif / belum_mulai (tidak dipakai voucher pribadi)
}

/** Voucher pribadi milik pengguna: yang masih bisa dipakai lebih dulu (paling cepat berakhir), lalu riwayat. */
export async function listPersonalVouchers(
	ex: Exec,
	userId: number,
	now = new Date()
): Promise<PersonalVoucher[]> {
	const rows = (
		await ex
			.select()
			.from(vouchers)
			.where(eq(vouchers.ownerUserId, userId))
			.orderBy(desc(vouchers.createdAt), desc(vouchers.id))
	).map((v) => ({ ...v, state: personalState(v, now) }));
	const rank = (s: PersonalVoucherState) => (s === 'aktif' ? 0 : 1);
	return rows.sort(
		(a, b) =>
			rank(a.state) - rank(b.state) ||
			(a.state === 'aktif' ? (a.endsAt ?? '9999').localeCompare(b.endsAt ?? '9999') : 0)
	);
}

export type MilestoneProgress = {
	ruleId: number;
	name: string;
	thresholdAmount: number;
	repeat: boolean;
	type: 'percent' | 'fixed';
	value: number;
	minSubtotal: number;
	maxDiscount: number | null;
	validDays: number;
	/** hadiah tahap ini sudah diterima (aturan sekali pakai) */
	received: boolean;
	/** target total belanja (Rp) berikutnya */
	nextAt: number;
	/** target yang baru saja terlewati (awal putaran berjalan; 0 bila belum ada), untuk bilah kemajuan */
	prevAt: number;
	/** sisa belanja (Rp) menuju target (0 bila sudah diterima) */
	remaining: number;
};

/**
 * Kemajuan menuju hadiah pencapaian. Aturan sekali-pakai yang ambangnya sudah terlewati SEBELUM aturan itu ada
 * (tanpa hadiah) tidak ditampilkan, agar tidak menjanjikan hadiah yang tidak akan datang.
 */
export async function milestoneProgress(
	ex: Exec,
	userId: number
): Promise<{ totalSpend: number; rules: MilestoneProgress[] }> {
	const totalSpend = await sumCompletedSpend(ex, userId);
	const rules: MilestoneProgress[] = [];
	for (const r of await activeRules(ex, 'milestone')) {
		const t = r.thresholdAmount;
		if (!t || t < 1) continue;
		const received =
			!r.repeat &&
			(
				await ex
					.select({ id: vouchers.id })
					.from(vouchers)
					.where(and(eq(vouchers.ruleId, r.id), eq(vouchers.ownerUserId, userId)))
					.limit(1)
			).length > 0;
		if (!r.repeat && !received && totalSpend >= t) continue;
		const reached = r.repeat ? milestonesReached(t, totalSpend) : 0;
		const nextAt = r.repeat ? milestoneTarget(t, reached + 1) : t;
		const prevAt = r.repeat ? milestoneTarget(t, reached) : 0;
		rules.push({
			ruleId: r.id,
			name: r.name,
			thresholdAmount: t,
			repeat: r.repeat,
			type: r.type,
			value: r.value,
			minSubtotal: r.minSubtotal,
			maxDiscount: r.maxDiscount,
			validDays: r.validDays,
			received,
			nextAt,
			prevAt,
			remaining: received ? 0 : Math.max(0, nextAt - totalSpend)
		});
	}
	rules.sort((a, b) => a.thresholdAmount - b.thresholdAmount);
	return { totalSpend, rules };
}
