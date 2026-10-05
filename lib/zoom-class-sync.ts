import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, deleteZoomMeeting, deleteZoomMeetingOccurrence, getZoomAccessToken, getZoomMeeting, listZoomUsers, updateZoomMeeting, ZOOM_ACCOUNT_1, type ZoomProviderAccountKey, ZoomApiError } from "@/lib/zoom-api";
import { validateZoomWeeklyMeeting, zoomWeeklyRecurrence } from "@/lib/zoom-recurrence.mjs";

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
    recurrence: zoomWeeklyRecurrence(classRow.weekly_day),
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
  return getDb().prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' LIMIT 1").bind(classId).first<Row>();
}

async function activeClass(classId: string) {
  return getDb().prepare("SELECT id,name,subject,weekly_day,start_date,start_time,end_time,platform_type,status FROM classes WHERE id=? LIMIT 1").bind(classId).first<Row>();
}

async function verifiedMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, classRow: Row) {
  const result = await getZoomMeeting(providerAccountKey, token, meetingId);
  const verification = validateZoomWeeklyMeeting(result.data as unknown as Record<string, unknown>, {
    startDate: String(classRow.start_date), weeklyDays: String(Number(classRow.weekly_day) + 1),
  });
  console.info("zoom_class_provider_verified", { operation: "verify", classId: String(classRow.id), zoomMeetingId: String(meetingId), providerStatus: result.status, recurrenceType: result.data.recurrence?.type ?? null, occurrenceCount: verification.occurrenceCount, reconciliationResult: verification.valid ? "MATCHED" : "INVALID" });
  if (!verification.valid) throw new Error(`zoom_recurring_meeting_invalid:${verification.errors.join(",")}`);
  return verification;
}

/** Explicit provider read. This is intentionally never called by schedule/page rendering. */
export async function inspectZoomClassMeeting(classId: string, actedByAccountId: string) {
  const db = getDb();
  const classRow = await activeClass(classId);
  const existing = await mapping(classId);
  if (!classRow || classRow.status !== "ACTIVE" || classRow.platform_type !== "ZOOM" || !existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    const verification = await verifiedMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id), classRow);
    await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
      .bind(actedByAccountId, providerAccountKey, existing.zoom_meeting_id, classId).run();
    return { status: "MATCHED" as const, meetingId: String(existing.zoom_meeting_id), occurrenceCount: verification.occurrenceCount };
  } catch (error) {
    if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) {
      await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
        .bind(actedByAccountId, providerAccountKey, existing.zoom_meeting_id, classId).run();
      console.warn("zoom_class_provider_missing", { operation: "inspect", classId, zoomMeetingId: String(existing.zoom_meeting_id), providerStatus: error.status, providerCode: error.zoomCode, reconciliationResult: "PROVIDER_MISSING" });
      return { status: "MISSING" as const, meetingId: String(existing.zoom_meeting_id) };
    }
    safeLog("inspect", classId, error);
    await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
      .bind(actedByAccountId, providerAccountKey, existing.zoom_meeting_id, classId).run();
    return { status: "FAILED" as const, meetingId: String(existing.zoom_meeting_id) };
  }
}

export async function reconcileZoomClassMeeting(classId: string, actedByAccountId: string, requestedHostId?: string) {
  const db = getDb();
  const classRow = await activeClass(classId);
  if (!classRow || classRow.status !== "ACTIVE" || classRow.platform_type !== "ZOOM") return { status: "SKIPPED" as const };
  const existing = await mapping(classId);
  const providerAccountKey = String(existing?.provider_account_key ?? ZOOM_ACCOUNT_1) as ZoomProviderAccountKey;
  const token = await getZoomAccessToken(providerAccountKey);
  if (existing?.zoom_meeting_id) {
    const missing = await db.prepare("SELECT reconciliation_state FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? LIMIT 1").bind(providerAccountKey, existing.zoom_meeting_id, classId).first<Row>();
    try {
      if (missing?.reconciliation_state === "PROVIDER_MISSING") throw new ZoomApiError(404, 3001);
      await updateZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id), providerInput(classRow));
      const verification = await verifiedMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id), classRow);
      await db.prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=?")
        .bind(providerInput(classRow).topic, actedByAccountId, providerAccountKey, existing.zoom_meeting_id).run();
      return { status: "UPDATED" as const, meetingId: String(existing.zoom_meeting_id), occurrenceCount: verification.occurrenceCount };
    } catch (error) {
      if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) throw error;
    }
  }
  const users = (await listZoomUsers(providerAccountKey, token)).data.users;
  const requiredHostId = requestedHostId?.trim() || String(existing?.zoom_host_id ?? "");
  if (!requiredHostId) throw new Error("zoom_host_required");
  const host = users.find((user) => user.id === requiredHostId);
  if (!host) throw new Error("zoom_host_unavailable");
  const created = await createZoomMeeting(providerAccountKey, token, host.id, providerInput(classRow));
  let verification;
  try {
    verification = await verifiedMeeting(providerAccountKey, token, created.data.id, classRow);
    if (existing?.zoom_meeting_id) {
      await db.prepare("UPDATE zoom_class_mappings SET zoom_meeting_id=?,zoom_host_id=?,zoom_topic_snapshot=?,disposition='LINKED',reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
        .bind(String(created.data.id), host.id, providerInput(classRow).topic, actedByAccountId, providerAccountKey, existing.zoom_meeting_id, classId).run();
    } else {
      await db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?, 'LINKED','MATCHED',?)")
        .bind(providerAccountKey, String(created.data.id), classId, host.id, providerInput(classRow).topic, actedByAccountId).run();
    }
  } catch (error) {
    await deleteZoomMeeting(providerAccountKey, token, created.data.id).catch(() => undefined);
    throw error;
  }
  return { status: "CREATED" as const, meetingId: String(created.data.id), occurrenceCount: verification.occurrenceCount };
}

export async function safeReconcileZoomClassMeeting(classId: string, actedByAccountId: string, requestedHostId?: string) {
  try { return await reconcileZoomClassMeeting(classId, actedByAccountId, requestedHostId); }
  catch (error) {
    safeLog("reconcile", classId, error);
    const existing = await mapping(classId).catch(() => null);
    if (existing?.provider_account_key && existing.zoom_meeting_id) {
      await getDb().prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
        .bind(actedByAccountId, existing.provider_account_key, existing.zoom_meeting_id, classId).run().catch(() => undefined);
    }
    return { status: "FAILED" as const };
  }
}

export async function removeZoomClassMeeting(classId: string, operation: "archive" | "permanent_delete") {
  const db = getDb();
  const existing = await mapping(classId);
  if (!existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    await deleteZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
  } catch (error) {
    if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) {
      safeLog(operation, classId, error);
      return { status: "FAILED" as const };
    }
  }
  if (operation === "archive") {
    await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING',updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
  } else {
    await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
  }
  return { status: "REMOVED" as const };
}

/** Best-effort exact occurrence cleanup; never deletes the recurring meeting. */
export async function removeZoomClassOccurrence(classId: string, lessonDate: string, startTime: string) {
  const existing = await mapping(classId);
  if (!existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  try {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    const token = await getZoomAccessToken(providerAccountKey);
    const meeting = (await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id))).data;
    const occurrence = meeting.occurrences?.find((item) => {
      if (!item.start_time) return false;
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: MALAYSIA_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(item.start_time));
      const value = (type: string) => parts.find((part) => part.type === type)?.value;
      return `${value("year")}-${value("month")}-${value("day")}` === lessonDate && `${value("hour")}:${value("minute")}` === startTime.slice(0, 5);
    });
    if (!occurrence?.occurrence_id) return { status: "SKIPPED" as const };
    await deleteZoomMeetingOccurrence(providerAccountKey, token, Number(existing.zoom_meeting_id), occurrence.occurrence_id);
    return { status: "REMOVED" as const };
  } catch (error) {
    safeLog("cancel_occurrence", classId, error);
    return { status: "FAILED" as const };
  }
}
