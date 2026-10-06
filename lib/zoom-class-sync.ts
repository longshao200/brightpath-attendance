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

function slotProviderInput(classRow: Row) {
  const start = minutes(classRow.start_time);
  let end = minutes(classRow.end_time);
  if (end <= start) end += 24 * 60;
  return {
    topic: `${String(classRow.name)} · ${String(classRow.subject)}`,
    startTime: `${String(classRow.start_date)}T${String(classRow.start_time).slice(0, 5)}:00`,
    duration: end - start,
    timezone: MALAYSIA_TIMEZONE,
    recurrence: zoomWeeklyRecurrence(classRow.weekday),
  };
}

async function deleteSlotMeeting(row: Row) {
  const providerAccountKey = String(row.provider_account_key) as ZoomProviderAccountKey;
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    await deleteZoomMeeting(providerAccountKey, token, Number(row.zoom_meeting_id));
  } catch (error) {
    if (!(error instanceof ZoomApiError) || (error.status !== 404 && error.zoomCode !== 3001)) throw error;
  }
}

/** Reconcile every V2 Weekly Schedule independently. Class data is already
 * committed when this runs; a provider failure therefore remains visible as a
 * disabled slot projection and can safely be retried with the same slot ID. */
export async function reconcileZoomClassSlots(classId: string, actedByAccountId: string) {
  const db = getDb();
  const desired = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.platform_type,ws.status,
    c.id AS class_id,c.name,c.subject,pm.provider_account_key,pm.external_resource_id
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND pm.provider_account_key IS NOT NULL
    ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>();
  const existing = await db.prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Row>();
  const wantedIds = new Set(desired.results.map((row) => String(row.class_slot_id)));
  for (const mapping of existing.results) {
    if (wantedIds.has(String(mapping.class_slot_id))) continue;
    const survivingImportedSlot = desired.results.find((slot) => slot.provider_account_key === mapping.provider_account_key && String(slot.external_resource_id ?? "") === String(mapping.zoom_meeting_id));
    if (!survivingImportedSlot) continue;
    await db.prepare("UPDATE zoom_class_mappings SET class_slot_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
      .bind(survivingImportedSlot.class_slot_id, mapping.provider_account_key, mapping.zoom_meeting_id, classId).run();
    mapping.class_slot_id = survivingImportedSlot.class_slot_id;
  }
  const staleResults = await Promise.all(existing.results.filter((row) => !wantedIds.has(String(row.class_slot_id))).map(async (stale) => {
    try {
      await deleteSlotMeeting(stale);
      await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
        .bind(stale.provider_account_key, stale.zoom_meeting_id, classId, stale.class_slot_id).run();
    } catch (error) {
      safeLog("retire_slot", classId, error);
      await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=?")
        .bind(stale.provider_account_key, stale.zoom_meeting_id).run().catch(() => undefined);
      return false;
    }
    return true;
  }));

  const slotResults = await Promise.all(desired.results.map(async (slot) => {
    const slotId = String(slot.class_slot_id);
    const account = String(slot.provider_account_key) as ZoomProviderAccountKey;
    let current = existing.results.find((row) => String(row.class_slot_id) === slotId);
    const importedSeriesSlotCount = slot.external_resource_id ? desired.results.filter((candidate) => candidate.provider_account_key === account && String(candidate.external_resource_id) === String(slot.external_resource_id)).length : 0;
    const prelinkedImportedSeries = current && importedSeriesSlotCount > 1 && current.provider_account_key === account && String(current.zoom_meeting_id) === String(slot.external_resource_id);
    const sharedImportedSeries = !current && slot.external_resource_id && existing.results.find((row) => row.provider_account_key === account && String(row.zoom_meeting_id) === String(slot.external_resource_id));
    try {
      // One imported recurring provider series may legitimately project more
      // than one BrightPath Weekly Slot. Its account-qualified external ID is
      // already authoritative; never create a duplicate meeting for siblings.
      const importedMeeting = prelinkedImportedSeries ? current : sharedImportedSeries;
      if (importedMeeting) {
        await db.prepare("UPDATE class_slot_provider_mappings SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=?")
          .bind(slotId, account, importedMeeting.zoom_meeting_id).run();
        return { ok: true, meetingId: String(importedMeeting.zoom_meeting_id) };
      }
      if (current && current.provider_account_key !== account) {
        await deleteSlotMeeting(current);
        await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
          .bind(current.provider_account_key, current.zoom_meeting_id, classId, slotId).run();
        current = undefined;
      }
      const token = await getZoomAccessToken(account);
      const input = slotProviderInput(slot);
      if (current?.zoom_meeting_id && current.reconciliation_state !== "PROVIDER_MISSING") {
        await updateZoomMeeting(account, token, Number(current.zoom_meeting_id), input);
        await verifiedMeeting(account, token, Number(current.zoom_meeting_id), { ...slot, id: classId, weekly_day: slot.weekday });
        await db.prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_slot_id=?")
          .bind(input.topic, actedByAccountId, account, current.zoom_meeting_id, slotId).run();
        await db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
          .bind(account, current.zoom_meeting_id, slotId).run();
        return { ok: true, meetingId: String(current.zoom_meeting_id) };
      }
      const users = (await listZoomUsers(account, token)).data.users;
      const host = users.find((user) => user.type === 2) || users.at(0);
      if (!host) throw new Error("zoom_host_unavailable");
      const created = await createZoomMeeting(account, token, host.id, input);
      try {
        await verifiedMeeting(account, token, created.data.id, { ...slot, id: classId, weekly_day: slot.weekday });
        if (current?.zoom_meeting_id) {
          await db.prepare("UPDATE zoom_class_mappings SET zoom_meeting_id=?,zoom_host_id=?,zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
            .bind(String(created.data.id), host.id, input.topic, actedByAccountId, account, current.zoom_meeting_id, classId, slotId).run();
        } else {
          await db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)")
            .bind(account, String(created.data.id), classId, slotId, host.id, input.topic, actedByAccountId).run();
        }
        await db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
          .bind(account, String(created.data.id), slotId).run();
        return { ok: true, meetingId: String(created.data.id) };
      } catch (error) {
        await deleteZoomMeeting(account, token, created.data.id).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      safeLog("reconcile_slot", `${classId}:${slotId}`, error);
      await db.prepare("UPDATE class_slot_provider_mappings SET status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'").bind(slotId).run().catch(() => undefined);
      if (current?.zoom_meeting_id) await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=?")
        .bind(actedByAccountId, current.provider_account_key, current.zoom_meeting_id).run().catch(() => undefined);
      return { ok: false, providerAccountKey: account, classSlotId: slotId };
    }
  }));
  const failed = staleResults.some((ok) => !ok) || slotResults.some((result) => !result.ok);
  const meetingIds = slotResults.flatMap((result) => result.meetingId ? [result.meetingId] : []);
  return { status: failed ? "FAILED" as const : meetingIds.length ? "MATCHED" as const : "SKIPPED" as const, meetingId: meetingIds[0], meetingIds,
    failures: slotResults.filter((result) => !result.ok).map((result) => ({ providerAccountKey: result.providerAccountKey, classSlotId: result.classSlotId })) };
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

async function mappings(classId: string) {
  return getDb().prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' ORDER BY class_slot_id,provider_account_key,zoom_meeting_id").bind(classId).all<Row>();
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
  const owned = (await mappings(classId)).results.filter((row) => row.zoom_meeting_id);
  if (!owned.length) return { status: "SKIPPED" as const, removed: 0, failed: 0 };
  const results = await Promise.all(owned.map(async (existing) => {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    try {
      const token = await getZoomAccessToken(providerAccountKey);
      await deleteZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
      if (operation === "archive") {
        await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING',updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
      } else {
        await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
      }
      return { ok: true, providerAccountKey, classSlotId: String(existing.class_slot_id ?? "legacy") };
    } catch (error) {
      if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) {
        try {
          if (operation === "archive") await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING',updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
          else await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
          return { ok: true, providerAccountKey, classSlotId: String(existing.class_slot_id ?? "legacy") };
        } catch (mappingError) {
          safeLog(`${operation}_mapping`, `${classId}:${String(existing.class_slot_id ?? "legacy")}`, mappingError);
        }
      } else {
        safeLog(operation, `${classId}:${String(existing.class_slot_id ?? "legacy")}`, error);
      }
      return { ok: false, providerAccountKey, classSlotId: String(existing.class_slot_id ?? "legacy") };
    }
  }));
  const removed = results.filter((result) => result.ok).length;
  const failed = results.length - removed;
  return { status: failed ? "FAILED" as const : "REMOVED" as const, removed, failed, failures: results.filter((result) => !result.ok).map(({ providerAccountKey, classSlotId }) => ({ providerAccountKey, classSlotId })) };
}

function occurrenceAt(meeting: Awaited<ReturnType<typeof getZoomMeeting>>["data"], lessonDate: string, startTime: string) {
  return meeting.occurrences?.find((item) => {
    if (!item.start_time) return false;
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: MALAYSIA_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(item.start_time));
    const value = (type: string) => parts.find((part) => part.type === type)?.value;
    return `${value("year")}-${value("month")}-${value("day")}` === lessonDate && `${value("hour")}:${value("minute")}` === startTime.slice(0, 5);
  });
}

async function occurrenceMapping(classId: string, classSlotId?: string) {
  if (classSlotId) {
    const slotMapping = await getDb().prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND class_slot_id=? AND disposition='LINKED' LIMIT 1").bind(classId, classSlotId).first<Row>();
    if (slotMapping) return slotMapping;
  }
  return mapping(classId);
}

/** Exact occurrence cleanup; never deletes the recurring meeting. */
export async function removeZoomClassOccurrence(classId: string, lessonDate: string, startTime: string, classSlotId?: string) {
  const existing = await occurrenceMapping(classId, classSlotId);
  if (!existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  try {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    const token = await getZoomAccessToken(providerAccountKey);
    const meeting = (await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id))).data;
    const occurrence = occurrenceAt(meeting, lessonDate, startTime);
    if (!occurrence?.occurrence_id) return { status: "SKIPPED" as const };
    await deleteZoomMeetingOccurrence(providerAccountKey, token, Number(existing.zoom_meeting_id), occurrence.occurrence_id);
    return { status: "REMOVED" as const };
  } catch (error) {
    safeLog("cancel_occurrence", classId, error);
    return { status: "FAILED" as const };
  }
}

/** Restore one provider occurrence without creating another provider series. */
export async function restoreZoomClassOccurrence(classId: string, lessonDate: string, startTime: string, classSlotId?: string) {
  const existing = await occurrenceMapping(classId, classSlotId);
  if (!existing?.zoom_meeting_id) return { status: "SKIPPED" as const };
  try {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    const token = await getZoomAccessToken(providerAccountKey);
    let meeting = (await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id))).data;
    if (occurrenceAt(meeting, lessonDate, startTime)) return { status: "MATCHED" as const };
    const slot = classSlotId ? await getDb().prepare(`SELECT ws.weekday,ws.start_date,ws.start_time,ws.end_time,c.name,c.subject
      FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id WHERE ws.id=? AND ws.class_id=? LIMIT 1`).bind(classSlotId, classId).first<Row>() : null;
    const classRow = slot ?? await activeClass(classId);
    if (!classRow) return { status: "FAILED" as const };
    await updateZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id), slot ? slotProviderInput(slot) : providerInput(classRow));
    meeting = (await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id))).data;
    return { status: occurrenceAt(meeting, lessonDate, startTime) ? "RESTORED" as const : "FAILED" as const };
  } catch (error) {
    safeLog("restore_occurrence", `${classId}:${classSlotId ?? "legacy"}`, error);
    return { status: "FAILED" as const };
  }
}
