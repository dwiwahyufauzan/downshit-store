import { fail } from '@sveltejs/kit';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { db, transact } from '#lib/server/db';
import { voucherRules, vouchers } from '#lib/server/db/schema';
import { requireRole } from '#lib/server/guards';
import { logActivity } from '#lib/server/activity';
import { idParam } from '#lib/server/sql';
import { voucherRuleSchema } from '#lib/schemas/voucher-rule';
import { DEFAULT_VOUCHER_RULES } from '#lib/server/voucher-rule-defaults';
import type { Actions, PageServerLoad } from './$types';

const FIELDS = [
	'name',
	'kind',
	'thresholdAmount',
	'type',
	'value',
	'minSubtotal',
	'maxDiscount',
	'validDays'
] as const;

export const load: PageServerLoad = async ({ locals, url }) => {
	requireRole(locals, 'admin');

	// berapa voucher yang sudah diterbitkan / sudah dipakai per aturan
	const stats = new Map(
		db
			.select({
				ruleId: vouchers.ruleId,
				granted: sql<number>`COUNT(*)`,
				used: sql<number>`COALESCE(SUM(CASE WHEN ${vouchers.usedCount} > 0 THEN 1 ELSE 0 END), 0)`
			})
			.from(vouchers)
			.where(sql`${vouchers.ruleId} IS NOT NULL`)
			.groupBy(vouchers.ruleId)
			.all()
			.map((r) => [r.ruleId, { granted: Number(r.granted), used: Number(r.used) }])
	);
	const rules = db
		.select()
		.from(voucherRules)
		.orderBy(asc(voucherRules.kind), asc(voucherRules.thresholdAmount), asc(voucherRules.id))
		.all()
		.map((r) => ({ ...r, ...(stats.get(r.id) ?? { granted: 0, used: 0 }) }));

	const editId = idParam(url.searchParams.get('ubah') ?? undefined);
	return {
		rules,
		editing: editId ? (rules.find((r) => r.id === editId) ?? null) : null,
		canInstallDefaults: rules.length === 0
	};
};

const readForm = (fd: FormData) => {
	const raw: Record<string, FormDataEntryValue | boolean | undefined> = Object.fromEntries(
		FIELDS.map((f) => [f, fd.get(f) ?? undefined])
	);
	raw.repeat = fd.get('repeat') === 'on';
	raw.isActive = fd.get('isActive') === 'on';
	return raw;
};

export const actions: Actions = {
	simpan: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString()); // kosong = aturan baru
		const raw = readForm(fd);

		const parsed = voucherRuleSchema.safeParse(raw);
		if (!parsed.success) {
			return fail(400, {
				id,
				errors: parsed.error.flatten().fieldErrors,
				values: raw
			});
		}
		const d = parsed.data;
		const values = {
			name: d.name,
			kind: d.kind,
			thresholdAmount: d.thresholdAmount,
			repeat: d.repeat,
			type: d.type,
			value: d.value,
			minSubtotal: d.minSubtotal,
			maxDiscount: d.maxDiscount,
			validDays: d.validDays,
			isActive: d.isActive
		};

		const problem = await transact(
			(tx): { field: string; message: string } | 'NOT_FOUND' | null => {
				if (d.kind === 'welcome') {
					const other = tx
						.select({ id: voucherRules.id })
						.from(voucherRules)
						.where(and(eq(voucherRules.kind, 'welcome'), id ? ne(voucherRules.id, id) : undefined))
						.get();
					if (other) {
						return {
							field: 'kind',
							message:
								'Aturan selamat datang sudah ada. Ubah aturan yang ada, jangan buat yang kedua.'
						};
					}
				}
				if (id) {
					const cur = tx.select().from(voucherRules).where(eq(voucherRules.id, id)).get();
					if (!cur) return 'NOT_FOUND';
					const granted = tx
						.select({ n: sql<number>`COUNT(*)` })
						.from(vouchers)
						.where(eq(vouchers.ruleId, id))
						.get();
					if (cur.kind !== d.kind && Number(granted?.n ?? 0) > 0) {
						return {
							field: 'kind',
							message: 'Jenis aturan tidak bisa diubah karena sudah menerbitkan voucher.'
						};
					}
					tx.update(voucherRules)
						.set({ ...values, updatedAt: new Date().toISOString() })
						.where(eq(voucherRules.id, id))
						.run();
					logActivity(
						admin.id,
						'voucher_rule.update',
						'voucher_rule',
						id,
						`Aturan voucher pribadi "${d.name}" diubah`,
						tx
					);
				} else {
					const res = tx
						.insert(voucherRules)
						.values(values)
						.returning({ id: voucherRules.id })
						.get();
					logActivity(
						admin.id,
						'voucher_rule.create',
						'voucher_rule',
						res.id,
						`Aturan voucher pribadi "${d.name}" dibuat`,
						tx
					);
				}
				return null;
			}
		);

		if (problem === 'NOT_FOUND') return fail(404, { message: 'Aturan tidak ditemukan.' });
		if (problem) {
			return fail(400, { id, errors: { [problem.field]: [problem.message] }, values: raw });
		}
		return { success: true, message: id ? 'Aturan diperbarui.' : 'Aturan dibuat.' };
	},

	toggle: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString());
		if (!id) return fail(400, { message: 'ID aturan tidak valid.' });
		const active = fd.get('active') === '1';
		const row = db.select().from(voucherRules).where(eq(voucherRules.id, id)).get();
		if (!row) return fail(404, { message: 'Aturan tidak ditemukan.' });
		db.update(voucherRules)
			.set({ isActive: active, updatedAt: new Date().toISOString() })
			.where(eq(voucherRules.id, id))
			.run();
		logActivity(
			admin.id,
			'voucher_rule.update',
			'voucher_rule',
			id,
			`Aturan voucher pribadi "${row.name}" ${active ? 'diaktifkan' : 'dinonaktifkan'}`
		);
		return { success: true, message: active ? 'Aturan diaktifkan.' : 'Aturan dinonaktifkan.' };
	},

	hapus: async ({ request, locals }) => {
		const admin = requireRole(locals, 'admin');
		const fd = await request.formData();
		const id = idParam(fd.get('id')?.toString());
		if (!id) return fail(400, { message: 'ID aturan tidak valid.' });
		const row = db.select().from(voucherRules).where(eq(voucherRules.id, id)).get();
		if (!row) return fail(404, { message: 'Aturan tidak ditemukan.' });
		const granted = db
			.select({ n: sql<number>`COUNT(*)` })
			.from(vouchers)
			.where(eq(vouchers.ruleId, id))
			.get();
		if (Number(granted?.n ?? 0) > 0) {
			return fail(400, {
				message: 'Aturan ini sudah menerbitkan voucher dan tidak bisa dihapus. Nonaktifkan saja.'
			});
		}
		db.delete(voucherRules).where(eq(voucherRules.id, id)).run();
		logActivity(
			admin.id,
			'voucher_rule.delete',
			'voucher_rule',
			id,
			`Aturan voucher pribadi "${row.name}" dihapus`
		);
		return { success: true, message: 'Aturan dihapus.' };
	},

	/** Hanya saat belum ada aturan sama sekali (instalasi lama/baru tanpa seed). */
	pasangBawaan: async ({ locals }) => {
		const admin = requireRole(locals, 'admin');
		const n = await transact((tx) => {
			const any = tx.select({ id: voucherRules.id }).from(voucherRules).limit(1).get();
			if (any) return 0;
			for (const r of DEFAULT_VOUCHER_RULES) tx.insert(voucherRules).values(r).run();
			logActivity(
				admin.id,
				'voucher_rule.create',
				'voucher_rule',
				null,
				`${DEFAULT_VOUCHER_RULES.length} aturan voucher pribadi bawaan dipasang`,
				tx
			);
			return DEFAULT_VOUCHER_RULES.length;
		});
		if (n === 0) return fail(400, { message: 'Sudah ada aturan; aturan bawaan tidak dipasang.' });
		return { success: true, message: `${n} aturan bawaan dipasang.` };
	}
};
