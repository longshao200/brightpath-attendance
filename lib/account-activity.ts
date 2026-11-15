import type { ApplicationDatabase } from '@/lib/database';
import type { AppUser } from '@/lib/server-auth';

export async function recordTeacherAccess(db: ApplicationDatabase, user: AppUser, now = new Date()) {
  if (user.role !== 'TEACHER' || user.actorRole !== 'TEACHER' || !user.teacherId || user.viewingAsTeacher) return;
  // Recheck status at the write boundary; a revoked account cannot record activity.
  await db.prepare(`INSERT INTO account_activity (account_id, last_access_at)
    SELECT a.id, ? FROM accounts a JOIN teachers t ON t.id = a.teacher_id
    WHERE a.id = ? AND a.teacher_id = ? AND a.role = 'TEACHER' AND a.status = 'ACTIVE' AND t.status = 'ACTIVE'
    ON CONFLICT (account_id) DO UPDATE SET last_access_at = excluded.last_access_at
    WHERE account_activity.last_access_at <= ?`).bind(now.toISOString(), user.id, user.teacherId, new Date(now.getTime() - 300000).toISOString()).run();
}
