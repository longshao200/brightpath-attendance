import { getDb, requireUser } from '@/lib/server-auth';
import { recordTeacherAccess } from '@/lib/account-activity';

export async function POST(request: Request) {
  try {
    const user = await requireUser(request, 'TEACHER');
    if (user.actorRole !== 'TEACHER' || user.viewingAsTeacher) return Response.json({ error: 'Teacher account required.' }, { status: 403 });
    if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({ error: 'Same-origin activity required.' }, { status: 403 });
    const body = await request.json().catch(() => null);
    if (!['foreground', 'interaction'].includes(body?.kind)) return Response.json({ error: 'Invalid activity.' }, { status: 400 });
    await recordTeacherAccess(getDb(), user);
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { if (error instanceof Response) return error; throw error; }
}

export async function GET(request: Request) {
  try {
    await requireUser(request, 'MAIN_ADMIN');
    const rows = await getDb().prepare(`SELECT a.teacher_id, MAX(x.last_access_at) AS last_access_at FROM accounts a
      LEFT JOIN account_activity x ON x.account_id = a.id WHERE a.role = 'TEACHER' AND a.teacher_id IS NOT NULL GROUP BY a.teacher_id`).all();
    return Response.json({ activity: rows.results }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { if (error instanceof Response) return error; throw error; }
}
