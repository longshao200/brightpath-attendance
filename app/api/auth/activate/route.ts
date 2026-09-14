import { getDb, hashPassword, normalizeUsername, sha256 } from "@/lib/server-auth";

export async function POST(request: Request) {
  try {
    const body = await request.json() as { token?: string; username?: string; password?: string };
    const token = body.token ?? "";
    const username = body.username?.trim() ?? "";
    const password = body.password ?? "";
    if (!token || !username || password.length < 6) return Response.json({ error: "A valid link, username, and password of at least 6 characters are required." }, { status: 400 });
    const db = getDb();
    const record = await db.prepare(
      `SELECT at.id, at.teacher_id FROM activation_tokens at
       JOIN teachers t ON t.id = at.teacher_id
       WHERE at.token_hash = ? AND at.used_at IS NULL AND at.expires_at > CURRENT_TIMESTAMP AND t.status = 'PENDING_ACTIVATION' LIMIT 1`,
    ).bind(await sha256(token)).first<Record<string, unknown>>();
    if (!record) return Response.json({ error: "This activation link is invalid or expired." }, { status: 400 });
    const normalized = normalizeUsername(username);
    const usernameOwner = await db.prepare("SELECT id, teacher_id FROM accounts WHERE username_normalized = ? LIMIT 1").bind(normalized).first<Record<string, unknown>>();
    if (usernameOwner && usernameOwner.teacher_id !== record.teacher_id) {
      return Response.json({ error: "That username is already in use." }, { status: 409 });
    }
    const existingAccount = await db.prepare("SELECT id FROM accounts WHERE teacher_id = ? LIMIT 1").bind(record.teacher_id).first<Record<string, unknown>>();
    const secured = await hashPassword(password);
    const accountStatement = existingAccount
      ? db.prepare(`UPDATE accounts SET username=?, username_normalized=?, password_hash=?, password_salt=?,
          role='TEACHER', status='ACTIVE', teacher_id=?, session_version=session_version+1, updated_at=CURRENT_TIMESTAMP
          WHERE id=?`).bind(username, normalized, secured.hash, secured.salt, record.teacher_id, existingAccount.id)
      : db.prepare(`INSERT INTO accounts (id, username, username_normalized, password_hash, password_salt, role, status, teacher_id, session_version)
          VALUES (?, ?, ?, ?, ?, 'TEACHER', 'ACTIVE', ?, 1)`).bind(crypto.randomUUID(), username, normalized, secured.hash, secured.salt, record.teacher_id);
    await db.batch([
      accountStatement,
      db.prepare("UPDATE teachers SET status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(record.teacher_id),
      db.prepare(`UPDATE classes SET teacher_id=?, previous_teacher_id=NULL, updated_at=CURRENT_TIMESTAMP
        WHERE status='ACTIVE' AND teacher_id IS NULL AND previous_teacher_id=?`).bind(record.teacher_id, record.teacher_id),
      db.prepare("UPDATE activation_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?").bind(record.id),
    ]);
    return Response.json({ ok: true, teacherStatus: "ACTIVE", accountStatus: "ACTIVE", role: "TEACHER" });
  } catch (error) {
    const message = error instanceof Error && error.message.includes("UNIQUE") ? "That username is already in use." : "Unable to activate this account.";
    return Response.json({ error: message }, { status: 400 });
  }
}
