import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import { afterCommit, db, transact } from './db';
import { passwordResets, sessions, users } from './db/schema';
import { hashPassword } from './auth';
import { logActivity } from './activity';
import { envVar } from './config';
import { mailEnabled, sendMail, textToHtml } from './mail';
import { getSettings } from './settings';

/** Masa berlaku tautan reset. */
export const RESET_TTL_MS = 60 * 60_000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const nowIso = () => new Date().toISOString();

/**
 * Minta tautan reset untuk email KONSUMEN aktif. Hasilnya sengaja tidak membedakan "email tidak ada"
 * (pemanggil selalu menampilkan pesan yang sama) agar daftar akun tidak bisa ditebak.
 * Akun staf tidak bisa direset lewat jalur ini (diatur Owner/CLI).
 */
export async function requestPasswordReset(rawEmail: string): Promise<boolean> {
	if (!mailEnabled()) return false;
	const email = rawEmail.trim().toLowerCase();
	const [user] = await db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(and(eq(users.email, email), eq(users.role, 'konsumen'), eq(users.isActive, true)))
		.limit(1);
	if (!user) return false;

	const token = randomBytes(32).toString('base64url');
	const cfg = await getSettings();
	const link = `${(envVar('ORIGIN') ?? '').replace(/\/$/, '')}/reset-password/${token}`;

	await transact(async (tx) => {
		// kunci baris akun: dua permintaan serentak tidak boleh sama-sama menyisakan tautan aktif (satu tautan per akun)
		await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');
		// satu tautan aktif per akun: yang lama dibuang
		await tx
			.delete(passwordResets)
			.where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
		await tx.insert(passwordResets).values({
			userId: user.id,
			tokenHash: hashToken(token),
			expiresAt: new Date(Date.now() + RESET_TTL_MS).toISOString()
		});
		await logActivity(
			user.id,
			'auth.reset_request',
			'user',
			user.id,
			'Permintaan reset password',
			tx
		);

		const text = [
			`Halo ${user.name},`,
			`Kami menerima permintaan mengatur ulang password akun ${cfg.storeName} milikmu. Buka tautan berikut (berlaku 1 jam, sekali pakai):`,
			link,
			'Jika bukan kamu yang meminta, abaikan email ini; password lamamu tetap aman.'
		].join('\n\n');
		afterCommit(tx, async () => {
			await sendMail({
				to: user.email,
				subject: `[${cfg.storeName}] Atur ulang password`,
				text,
				html: textToHtml(text)
			});
		});
	});
	return true;
}

/** Tautan masih berlaku (belum dipakai, belum kedaluwarsa, akun aktif)? */
export async function isResetTokenValid(token: string): Promise<boolean> {
	return Boolean(await findValid(token));
}

async function findValid(token: string) {
	const [row] = await db
		.select({ id: passwordResets.id, userId: passwordResets.userId })
		.from(passwordResets)
		.innerJoin(users, eq(users.id, passwordResets.userId))
		.where(
			and(
				eq(passwordResets.tokenHash, hashToken(token)),
				isNull(passwordResets.usedAt),
				gt(passwordResets.expiresAt, nowIso()),
				eq(users.isActive, true),
				eq(users.role, 'konsumen')
			)
		)
		.limit(1);
	return row;
}

/**
 * Tetapkan password baru lewat tautan. Sekali pakai; semua sesi lama akun dihapus (perangkat yang
 * mungkin dikuasai orang lain ikut keluar). false = tautan tidak valid / kedaluwarsa / sudah dipakai.
 */
export async function resetPasswordWithToken(token: string, newPassword: string): Promise<boolean> {
	if (!(await findValid(token))) return false;
	const passwordHash = await hashPassword(newPassword);

	return transact(async (tx) => {
		const [row] = await tx
			.select({ id: passwordResets.id, userId: passwordResets.userId })
			.from(passwordResets)
			.where(eq(passwordResets.tokenHash, hashToken(token)))
			.limit(1);
		if (!row) return false;

		const now = nowIso();
		// kunci akun lebih dulu (urutan sama dengan requestPasswordReset) agar dua alur ini tidak saling deadlock
		await tx.select({ id: users.id }).from(users).where(eq(users.id, row.userId)).for('update');
		// klaim token lewat UPDATE kondisional atomik: dua permintaan serentak tidak boleh sama-sama berhasil
		const [claim] = await tx
			.update(passwordResets)
			.set({ usedAt: now })
			.where(
				and(
					eq(passwordResets.id, row.id),
					isNull(passwordResets.usedAt),
					gt(passwordResets.expiresAt, now)
				)
			);
		if (claim.affectedRows === 0) return false;

		await tx
			.update(users)
			.set({ passwordHash, mustChangePassword: false, updatedAt: now })
			.where(eq(users.id, row.userId));
		await tx.delete(sessions).where(eq(sessions.userId, row.userId));
		await logActivity(
			row.userId,
			'auth.reset_password',
			'user',
			row.userId,
			'Password diatur ulang lewat email',
			tx
		);
		return true;
	});
}

/** Hapus token kedaluwarsa/terpakai yang sudah lewat 1 hari (dipanggil job pemeliharaan). */
export async function purgePasswordResets(): Promise<number> {
	const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
	const [res] = await db.delete(passwordResets).where(lt(passwordResets.expiresAt, cutoff));
	return res.affectedRows;
}
