import { createSession, ensureInitialAdmin, getDb, normalizeUsername, verifyPassword } from "@/lib/server-auth";
import { currentPortalAudience, PORTAL_ACCOUNT_ROLE } from "@/lib/portal-audience";

export async function POST(request: Request) {
  try {
    const body = await request.json() as { username?: string; password?: string };
    const username = body.username?.trim() ?? "";
    const password = body.password ?? "";
    if (!username || !password) return Response.json({ error: "Username and password are required." }, { status: 400 });
    await ensureInitialAdmin(username, password);
    const account = await getDb().prepare(
      "SELECT a.id, a.username, a.password_hash, a.password_salt, a.role, a.status, a.teacher_id, a.session_version, t.status AS teacher_status, t.zoom_scheduling_enabled FROM accounts a LEFT JOIN teachers t ON t.id=a.teacher_id WHERE a.username_normalized = ? LIMIT 1",
    ).bind(normalizeUsername(username)).first<Record<string, unknown>>();
    const valid = account && account.status === "ACTIVE" && await verifyPassword(password, String(account.password_salt), String(account.password_hash));
    if (!valid) return Response.json({ error: "Incorrect username or password." }, { status: 401 });
    // Shared API portal login (no effect on the legacy Worker): only the account role the
    // portal serves may sign in there. Checked after password verification and before any
    // write, so a rejected login creates no session and changes nothing.
    const portal = currentPortalAudience();
    if (portal && account.role !== PORTAL_ACCOUNT_ROLE[portal]) return Response.json({ error: "This account cannot sign in to this portal." }, { status: 403 });
    if (account.role === "TEACHER" && (!account.teacher_id || !["ACTIVE", "PENDING_ACTIVATION"].includes(String(account.teacher_status)))) return Response.json({ error: "This Teacher account is unavailable. Contact the Main Admin." }, { status: 403 });
    if (account.role === "TEACHER" && account.teacher_id) {
      await getDb().batch([
        // This route is the only place that records a real Teacher authentication.
        // Enter Teacher View creates no password-authenticated Teacher session and never reaches this update.
        getDb().prepare("UPDATE teachers SET status=CASE WHEN status='PENDING_ACTIVATION' THEN 'ACTIVE' ELSE status END, last_login_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(account.teacher_id),
        getDb().prepare(`UPDATE classes SET teacher_id=?, previous_teacher_id=NULL, updated_at=CURRENT_TIMESTAMP
          WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id=?`).bind(account.teacher_id, account.teacher_id),
        getDb().prepare(`UPDATE classes SET teacher_id=?, updated_at=CURRENT_TIMESTAMP
          WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id IS NULL
          AND updated_at < (SELECT updated_at FROM accounts WHERE id=? LIMIT 1)
          AND EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.class_id=classes.id AND s.teacher_id=?)`).bind(account.teacher_id, account.id, account.teacher_id),
      ]);
    }
    const cookie = await createSession({ id: String(account.id), session_version: Number(account.session_version) });
    return Response.json({ user: { id: account.id, username: account.username, role: account.role, teacherId: account.teacher_id ?? null, actorRole: account.role, zoomSchedulingEnabled: account.role === "MAIN_ADMIN" || Number(account.zoom_scheduling_enabled) === 1, viewingAsTeacher: null } }, { headers: { "Set-Cookie": cookie } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to sign in." }, { status: 500 });
  }
}
