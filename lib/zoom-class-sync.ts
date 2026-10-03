import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, deleteZoomMeeting, getZoomAccessToken, listZoomUsers, updateZoomMeeting, ZoomApiError } from "@/lib/zoom-api";

type Row = Record<string, unknown>;
const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";

function minutes(value: unknown) {
  const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/);
  if (!match) throw new Error("zoom_class_schedule_invalid");
  return Number(match[1]) * 60 + Number(match[2]);
}

function providerInput(classRow: Row) {
  const start = minutes(classRow.start_time);
  let end = minutes(classRow.end_time);
  if (end <= start) end += 24 * 60;
  return {
    topic: `${String(classRow.name)} · ${String(classRow.subject)}`,
    startTime: `${String(classRow.start_date)}T${String(classRow.start_time).slice(0, 5)}:00`,
    duration: end - start,
    timezone: MALAYSIA_TIMEZONE,
    recurrence: { type: 2 as const, repeatInterval: 1, weeklyDays: String(Number(classRow.weekly_day) + 1) },
  };
}

function safeLog(operation: string, classId: string, error: unknown) {
  console.error("zoom_class_sync_failed", {
    operation,
    classId,
    errorName: error instanceof Error ? error.name : typeof error,
    ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}),
  });
}

async function mapping(classId: string) {
  return getDb().prepare("SELECT zoom_meeting_id,zoom_host_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' LIMIT 1").bind(classId).first<Row>();
}

async function activeClass(classId: string) {
  return getDb().prepare("SELECT id,name,subject,weekly_day,start_date,start_time,end_time,platform_type,status FROM classes WHERE id=? LIMIT 1").bind(classId).first<Row>();
}

export async function reconcileZoomClassMeeting(classId: string, actedByAccountId: string) {
  const db = getDb();
  const classRow = await activeClass(classId);
  if (!classRow || classRow.status !== "ACTIVE" || classRow.platform_type !== "ZOOM") return { status: "SKIPPED" as const };
  const existing = await mapping(classId);
  const token = await getZoomAccessToken();
  if (existing?.zoom_meeting_id) {
    try {
      await updateZoomMeeting(token, Number(existing.zoom_meeting_id), providerInput(classRow));
      await db.prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE zoom_meeting_id=?")
        .bind(providerInput(classRow).topic, actedByAccountId, existing.zoom_meeting_id).run();
      return { status: "UPDATED" as const, meetingId: String(existing.zoom_meeting_id) };
    } catch (error) {
      if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) throw error;
      await db.prepare("DELETE FROM zoom_class_mappings WHERE zoom_meeting_id=? AND class_id=?").bind(existing.zoom_meeting_id, classId).run();
    }
  }
  const users = (await listZoomUsers(token)).data.users;
  const host = users.find((user) => user.id === existing?.zoom_host_id) ?? users[0];
  if (!host) throw new Error("zoom_no_active_host");
  const created = await createZoomMeeting(token, host.id, providerInput(classRow));
  try {
    await db.prepare("INSERT INTO zoom_class_mappings (zoom_meeting_id,class_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?, 'LINKED','MATCHED',?)")
      .bind(String(created.data.id), classId, host.id, providerInput(classRow).topic, actedByAccountId).run();
  } catch (error) {
    await deleteZoomMeeting(token, created.data.id).catch(() => undefined);
    throw error;
  }
  return { status: "CREATED" as const, meetingId: String(created.data.id) };
}

export async function safeReconcileZoomClassMeeting(classId: string, actedByAccountId: string) {
  try { return await reconcileZoomClassMeeting(classId, actedByAccountId); }
  catch (error) {
    safeLog("reconcile", classId, error);
    await getDb().prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND disposition='LINKED'").bind(actedByAccountId, classId).run().catch(() => undefined);
    return { status: "FAILED" as const };
  }
}

export async function removeZoomClassMeeting(classId: string, operation: "archive" | "permanent_delete") {
  const db = getDb();
  const existing = await mapping(classId);
  if (!existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  try {
    const token = await getZoomAccessToken();
    await deleteZoomMeeting(token, Number(existing.zoom_meeting_id));
  } catch (error) {
    if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) {
      safeLog(operation, classId, error);
      return { status: "FAILED" as const };
    }
  }
  await db.prepare("DELETE FROM zoom_class_mappings WHERE zoom_meeting_id=? AND class_id=?").bind(existing.zoom_meeting_id, classId).run();
  return { status: "REMOVED" as const };
}
