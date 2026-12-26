import { getDb, requireUser } from "@/lib/server-auth";
import { parseSnapshot, restoreSnapshot } from "@/lib/recovery";
import { syncLessonToGoogle } from "@/lib/google-calendar-sync";
import { resumeZoomAfterReset } from "@/lib/zoom-class-sync";
import { waitUntil } from "cloudflare:workers";

async function requireMainAdmin(request: Request) {
  const user = await requireUser(request);
  if (user.role !== "MAIN_ADMIN" || user.actorRole !== "MAIN_ADMIN") {
    throw new Response(JSON.stringify({ error: "Main Admin access required." }), { status: 403, headers: { "content-type": "application/json" } });
  }
  return user;
}

export async function GET(request: Request) {
  try {
    await requireMainAdmin(request);
    const rows = await getDb().prepare(`SELECT r.id,r.entity_type,r.entity_id,r.snapshot_version,r.snapshot_json,r.deleted_at,r.expires_at,
      r.restore_status,r.restored_at,r.calendar_cleanup_status,r.deleted_by_account_id,a.username AS deleted_by_name
      FROM recovery_snapshots r LEFT JOIN accounts a ON a.id=r.deleted_by_account_id
      WHERE r.restore_status IN ('AVAILABLE','RESTORED') AND r.expires_at>CURRENT_TIMESTAMP
      ORDER BY r.deleted_at DESC`).all<Record<string, unknown>>();
    const snapshots = rows.results.map((row) => {
      const value = parseSnapshot(row.snapshot_json);
      const snapshot = value as { entity?: Record<string, unknown>; enrolments?: unknown[]; futureLessons?: unknown[] };
      const entity = snapshot.entity ?? {};
      return {
        id: row.id, entityType: row.entity_type, entityId: row.entity_id, deletedAt: row.deleted_at,
        expiresAt: row.expires_at, restoreStatus: row.restore_status, restoredAt: row.restored_at,
        calendarCleanupStatus: row.calendar_cleanup_status, deletedBy: row.deleted_by_name ?? "Unknown account",
        summary: row.entity_type === "CLASS" ? {
          name: entity.name, subject: entity.subject, teacherId: entity.teacher_id, schedule: `${String(entity.start_date)} · ${String(entity.start_time)}–${String(entity.end_time)}`,
          platform: entity.platform_type, enrolmentCount: snapshot.enrolments?.length ?? 0, futureLessonCount: snapshot.futureLessons?.length ?? 0, calendarEnabled: Boolean(entity.calendar_sync_enabled),
        } : { name: entity.english_full_name, preferredName: entity.preferred_name, level: entity.level, phone: entity.phone, guardianContact: entity.guardian_contact, enrolmentCount: snapshot.enrolments?.length ?? 0 },
      };
    });
    return Response.json({ snapshots }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof Response) return error;
    return Response.json({ error: "Unable to load the Recovery Center." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireMainAdmin(request);
    const body = await request.json() as Record<string, unknown>;
    if (body.action !== "restore" || typeof body.snapshotId !== "string") return Response.json({ error: "Invalid recovery request." }, { status: 400 });
    const result = await restoreSnapshot(body.snapshotId, user.id);
    const responseBody = result.body as Record<string, unknown>;
    // Permanent Remove put Zoom back to the Weekly Schedule; its Extras and Replacements return now.
    if (responseBody.restored && responseBody.entityType === "CLASS" && !(await resumeZoomAfterReset(String(responseBody.entityId), user.id)).ok)
      responseBody.warnings = [...(Array.isArray(responseBody.warnings) ? responseBody.warnings : []), "Zoom does not show this Class's Extra, Replacement and cancelled lessons yet. Open the Class and retry Zoom."];
    const lessonIds = Array.isArray(responseBody.reconciliationLessonIds) ? responseBody.reconciliationLessonIds.map(String) : [];
    if (lessonIds.length) waitUntil(Promise.all(lessonIds.map((lessonId) => syncLessonToGoogle(lessonId, { operation: "recovery_restore" }))).then(() => undefined).catch(() => undefined));
    const safeBody = { ...responseBody };
    delete safeBody.reconciliationLessonIds;
    return Response.json(safeBody, { status: result.status });
  } catch (error) {
    if (error instanceof Response) return error;
    console.error("recovery_restore_failed", { errorType: error instanceof Error ? error.name : "unknown" });
    return Response.json({ error: "BrightPath could not safely restore this snapshot." }, { status: 500 });
  }
}
