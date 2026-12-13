import { env } from "cloudflare:workers";
import { getDb, requireUser } from "@/lib/server-auth";
import type { TeacherUpdates } from "@/lib/teacher-updates-object";

function presence() {
  type Binding = { getByName(name: string): Pick<TeacherUpdates, "recordPresence" | "recentStaff"> };
  return (env as unknown as { TEACHER_UPDATES: Binding }).TEACHER_UPDATES.getByName("staff-presence:v1");
}

function failure(error: unknown) {
  return error instanceof Response ? error : Response.json({ error: "Activity unavailable" }, { status: 503 });
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    if (user.viewingAsTeacher || user.actorRole !== user.role || request.headers.get("origin") !== new URL(request.url).origin) {
      return new Response(null, { status: 403 });
    }
    const body = await request.json().catch(() => null);
    if (body?.accountId !== user.id || !Number.isInteger(body.ageMs) || body.ageMs < 0 || body.ageMs >= 300_000) {
      return new Response(null, { status: 400 });
    }
    await presence().recordPresence(user.id, body.ageMs);
    return new Response(null, { status: 204 });
  } catch (error) {
    return failure(error);
  }
}

export async function GET(request: Request) {
  try {
    await requireUser(request, "MAIN_ADMIN");
    const recent = await presence().recentStaff();
    const users = [];
    if (recent.length) {
      const { results } = await getDb().prepare(`
        SELECT a.id, a.role, CASE WHEN a.role='TEACHER' THEN t.english_name ELSE a.username END AS name
        FROM accounts a LEFT JOIN teachers t ON t.id=a.teacher_id
        WHERE a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR (a.role='TEACHER' AND t.status='ACTIVE'))
      `).all<{ id: string; role: string; name: string }>();
      const staff = new Map(results.map(row => [row.id, row]));
      for (const { account, expires } of recent) {
        const row = staff.get(account);
        if (row && expires > Date.now()) users.push({ ...row, expires });
      }
    }
    return Response.json({ users, now: Date.now() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return failure(error);
  }
}
