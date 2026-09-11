import { getDb, hashPassword, sha256 } from "@/lib/server-auth";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { token?: string; password?: string };
    const token = body.token ?? "";
    const password = body.password ?? "";
    if (!token || password.length < 6) {
      return Response.json({ error: "A valid reset link and password of at least 6 characters are required." }, { status: 400 });
    }

    const db = getDb();
    const record = await db.prepare(
      `SELECT at.id AS token_id, at.teacher_id, a.id AS account_id, a.username
       FROM activation_tokens at
       JOIN teachers t ON t.id=at.teacher_id
       JOIN accounts a ON a.teacher_id=t.id
       WHERE at.token_hash=? AND at.used_at IS NULL AND at.expires_at>CURRENT_TIMESTAMP
       AND t.status='ACTIVE' AND a.role='TEACHER' AND a.status='ACTIVE'
       LIMIT 1`,
    ).bind(await sha256(token)).first<Record<string, unknown>>();
    if (!record) return Response.json({ error: "This password reset link is invalid or expired." }, { status: 400 });

    const secured = await hashPassword(password);
    await db.batch([
      db.prepare("UPDATE accounts SET password_hash=?, password_salt=?, session_version=session_version+1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND role='TEACHER'").bind(secured.hash, secured.salt, record.account_id),
      db.prepare("DELETE FROM auth_sessions WHERE account_id=?").bind(record.account_id),
      db.prepare("UPDATE activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE teacher_id=? AND used_at IS NULL").bind(record.teacher_id),
      db.prepare("INSERT INTO audit_logs (id, account_id, action, entity_type, entity_id) VALUES (?, ?, 'TEACHER_PASSWORD_RESET', 'ACCOUNT', ?)").bind(crypto.randomUUID(), record.account_id, record.account_id),
    ]);
    return Response.json({ ok: true, username: record.username });
  } catch {
    return Response.json({ error: "Unable to reset the Teacher password." }, { status: 500 });
  }
}
