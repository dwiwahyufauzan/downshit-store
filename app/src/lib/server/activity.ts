import { db, type Tx } from './db';
import { activityLogs } from './db/schema';

/** Tulis log aktivitas; WAJIB di-`await`. Di dalam `transact` teruskan `tx` sebagai `executor`. `userId` null = aksi sistem. */
export async function logActivity(
	userId: number | null,
	action: string,
	entity: string | null,
	entityId: number | null,
	description: string,
	executor: typeof db | Tx = db
): Promise<void> {
	await executor.insert(activityLogs).values({
		userId,
		action,
		entity,
		entityId,
		description: description.slice(0, 255)
	});
}
