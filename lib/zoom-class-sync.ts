import { zoomRestoreFailureReason } from "@/lib/class-lifecycle-feedback.mjs";
import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, deleteZoomMeeting, deleteZoomMeetingOccurrence, getZoomAccessToken, getZoomMeeting, listZoomUsers, updateZoomMeeting, ZOOM_ACCOUNT_1, type ZoomProviderAccountKey, ZoomApiError } from "@/lib/zoom-api";
import { validateZoomWeeklyMeeting, zoomWeeklyRecurrence } from "@/lib/zoom-recurrence.mjs";
import { isZoomResourceAbsent, restoreExactZoomOccurrence, removeExactZoomOccurrence, removeOwnedZoomMappings, removeFutureZoomOccurrences, zoomCleanupErrorCode, selectOccurrenceMapping } from "@/lib/zoom-class-lifecycle.mjs";
import { shouldReconcileZoomSlot } from "@/lib/zoom-slot-reconciliation.mjs";
import { currentMalaysiaDate, futureRegularDates } from "@/lib/regular-lesson-dates.mjs";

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
  const meetingId = Number(row.zoom_meeting_id);
  try {
    const token = await getZoomAccessToken(providerAccountKey);
    console.info("zoom_class_provider_request", { operation: "delete_meeting", providerAccountKey, zoomMeetingId: String(row.zoom_meeting_id), classId: String(row.class_id ?? ""), classSlotId: String(row.class_slot_id ?? "legacy") });
    const response = await deleteZoomMeeting(providerAccountKey, token, meetingId);
    console.info("zoom_class_provider_response", { operation: "delete_meeting", providerAccountKey, zoomMeetingId: String(row.zoom_meeting_id), providerStatus: response.status });
    return response.status;
  } catch (error) {
    if (error instanceof ZoomApiError && isZoomResourceAbsent(error)) {
      console.info("zoom_class_provider_response", { operation: "delete_meeting", providerAccountKey, zoomMeetingId: String(row.zoom_meeting_id), providerStatus: error.status, providerCode: error.zoomCode, reconciliationResult: "ALREADY_ABSENT" });
      return error.status;
    }
    throw error;
  }
}

/** Rename a reused meeting without rewriting its recurrence, host or identity. */
async function updateMappedMeetingName(mapping: Row, topic: string, actedByAccountId: string) {
  const account = String(mapping.provider_account_key) as ZoomProviderAccountKey;
  const meetingId = Number(mapping.zoom_meeting_id);
  if (!["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"].includes(account) || !/^\d+$/.test(String(mapping.zoom_meeting_id)) || !Number.isSafeInteger(meetingId) || meetingId <= 0) throw new Error("zoom_meeting_identity_invalid");
  const token = await getZoomAccessToken(account);
  await updateZoomMeeting(account, token, meetingId, { topic });
  const verified = await getZoomMeeting(account, token, meetingId);
  if (Number(verified.data.id) !== meetingId || verified.data.topic !== topic) throw new Error("zoom_meeting_name_not_confirmed");
  await getDb().prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=?")
    .bind(topic, actedByAccountId, mapping.class_id, account, String(mapping.zoom_meeting_id)).run();
}

/** Import has already committed the Class and mapping. Never create a meeting
 * or change the imported recurrence merely to synchronize the reviewed name. */
export async function syncZoomClassMeetingNames(classId: string, actedByAccountId: string) {
  const rows = await getDb().prepare(`SELECT m.*,c.name,c.subject FROM zoom_class_mappings m
    JOIN classes c ON c.id=m.class_id WHERE m.class_id=? AND m.disposition='LINKED' AND c.status='ACTIVE'`).bind(classId).all<Row>();
  const results = await Promise.all(rows.results.map(async (row) => {
    const topic = `${String(row.name)} · ${String(row.subject)}`;
    if (row.zoom_topic_snapshot === topic) return true;
    try { await updateMappedMeetingName(row, topic, actedByAccountId); return true; }
    catch (error) { safeLog("meeting_name", `${classId}:${String(row.class_slot_id ?? "legacy")}`, error); return false; }
  }));
  return { status: results.some((ok) => !ok) ? "FAILED" as const : "MATCHED" as const, meetingId: rows.results[0]?.zoom_meeting_id as string | undefined };
}

/** Reconcile every V2 Weekly Schedule independently. Class data is already
 * committed when this runs; a provider failure therefore remains visible as a
 * disabled slot projection and can safely be retried with the same slot ID. */
export async function reconcileZoomClassSlots(classId: string, actedByAccountId: string, changedSlotIds?: string[]) {
  const db = getDb();
  await clearArchiveCleanupReceipts(classId);
  let providerRequests = 0;
  const desired = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.platform_type,ws.status,
    c.id AS class_id,c.name,c.subject,pm.provider_account_key,pm.status AS provider_mapping_status
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND pm.provider_account_key IS NOT NULL
    ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>();
  const existing = await db.prepare("SELECT class_id,provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,zoom_topic_snapshot,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Row>();
  // A reviewed import may have several Weekly Slots backed by its existing
  // recurring meeting. Renaming must not turn an unmapped sibling into a new
  // meeting, nor rewrite the imported recurrence.
  const namesOnly = changedSlotIds?.length === 0 && existing.results.length > 0
    && existing.results.every((row) => {
      const slot = desired.results.find((item) => item.class_slot_id === row.class_slot_id);
      return slot && slot.provider_account_key === row.provider_account_key && slot.provider_mapping_status === "ACTIVE" && row.reconciliation_state === "MATCHED";
    }) && existing.results.some((row) => {
      const slot = desired.results.find((item) => item.class_slot_id === row.class_slot_id)!;
      return row.zoom_topic_snapshot !== `${String(slot.name)} · ${String(slot.subject)}`;
    });
  if (namesOnly) {
    const result = await syncZoomClassMeetingNames(classId, actedByAccountId);
    return { ...result, meetingIds: existing.results.map((row) => String(row.zoom_meeting_id)) };
  }
  const wantedIds = new Set(desired.results.map((row) => String(row.class_slot_id)));
  const staleResults = await Promise.all(existing.results.filter((row) => !wantedIds.has(String(row.class_slot_id))).map(async (stale) => {
    try {
      providerRequests += 1;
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
    const topic = `${String(slot.name)} · ${String(slot.subject)}`;
    const nameOnly = Boolean(current && current.provider_account_key === account && current.reconciliation_state === "MATCHED"
      && slot.provider_mapping_status === "ACTIVE" && changedSlotIds !== undefined && !changedSlotIds.includes(slotId)
      && current.zoom_topic_snapshot !== topic);
      if (!shouldReconcileZoomSlot({ changedSlotIds, classSlotId: slotId, current, providerAccountKey: account, providerMappingStatus: slot.provider_mapping_status, desiredTopic: topic })) {
        return { ok: true, meetingId: String(current?.zoom_meeting_id), skipped: true };
      }
    try {
      if (nameOnly && current) {
        providerRequests += 2;
        await updateMappedMeetingName(current, topic, actedByAccountId);
        return { ok: true, meetingId: String(current.zoom_meeting_id) };
      }
      if (current && current.provider_account_key !== account) {
        providerRequests += 1;
        await deleteSlotMeeting(current);
        await db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
          .bind(current.provider_account_key, current.zoom_meeting_id, classId, slotId).run();
        current = undefined;
      }
      const token = await getZoomAccessToken(account);
      const input = slotProviderInput(slot);
      if (current?.zoom_meeting_id && current.reconciliation_state !== "PROVIDER_MISSING") {
        providerRequests += 1;
        await updateZoomMeeting(account, token, Number(current.zoom_meeting_id), input);
        providerRequests += 1;
        await verifiedMeeting(account, token, Number(current.zoom_meeting_id), { ...slot, id: classId, weekly_day: slot.weekday }, input.topic);
        await db.prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_slot_id=?")
          .bind(input.topic, actedByAccountId, account, current.zoom_meeting_id, slotId).run();
        await db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
          .bind(account, current.zoom_meeting_id, slotId).run();
        return { ok: true, meetingId: String(current.zoom_meeting_id) };
      }
      providerRequests += 1;
      const users = (await listZoomUsers(account, token)).data.users;
      const host = users.find((user) => user.type === 2) || users.at(0);
      if (!host) throw new Error("zoom_host_unavailable");
      providerRequests += 1;
      const created = await createZoomMeeting(account, token, host.id, input);
      try {
        providerRequests += 1;
        await verifiedMeeting(account, token, created.data.id, { ...slot, id: classId, weekly_day: slot.weekday }, input.topic);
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
      if (nameOnly) return { ok: false, providerAccountKey: account, classSlotId: slotId };
      await db.prepare("UPDATE class_slot_provider_mappings SET status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'").bind(slotId).run().catch(() => undefined);
      if (current?.zoom_meeting_id) await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=?")
        .bind(actedByAccountId, current.provider_account_key, current.zoom_meeting_id).run().catch(() => undefined);
      return { ok: false, providerAccountKey: account, classSlotId: slotId };
    }
  }));
  const failed = staleResults.some((ok) => !ok) || slotResults.some((result) => !result.ok);
  const meetingIds = slotResults.flatMap((result) => result.meetingId ? [result.meetingId] : []);
  console.info("zoom_class_slot_reconciliation", { class_id: classId, provider_requests: providerRequests, skipped_unchanged: slotResults.filter((result) => result.skipped).length, failed });
  return { status: failed ? "FAILED" as const : meetingIds.length ? "MATCHED" as const : "SKIPPED" as const, meetingId: meetingIds[0], meetingIds,
    providerRequests, failures: slotResults.filter((result) => !result.ok).map((result) => ({ providerAccountKey: result.providerAccountKey, classSlotId: result.classSlotId })) };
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
  return getDb().prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,disposition,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' ORDER BY class_slot_id,provider_account_key,zoom_meeting_id").bind(classId).all<Row>();
}

async function activeClass(classId: string) {
  return getDb().prepare("SELECT id,name,subject,weekly_day,start_date,start_time,end_time,platform_type,status FROM classes WHERE id=? LIMIT 1").bind(classId).first<Row>();
}

async function verifiedMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, classRow: Row, expectedTopic?: string) {
  const result = await getZoomMeeting(providerAccountKey, token, meetingId);
  if (expectedTopic !== undefined && (Number(result.data.id) !== meetingId || result.data.topic !== expectedTopic)) throw new Error("zoom_meeting_name_not_confirmed");
  const verification = validateZoomWeeklyMeeting(result.data as unknown as Record<string, unknown>, {
    startDate: String(classRow.start_date), weeklyDays: String(Number(classRow.weekly_day) + 1),
  });
  console.info("zoom_class_provider_verified", { operation: "verify", classId: String(classRow.id), zoomMeetingId: String(meetingId), providerStatus: result.status, recurrenceType: result.data.recurrence?.type ?? null, occurrenceCount: verification.occurrenceCount, reconciliationResult: verification.valid ? "MATCHED" : "INVALID" });
  if (!verification.valid) throw new Error(`zoom_recurring_meeting_invalid:${verification.errors.join(",")}`);
  return verification;
}

/** Restore must not use the general reconciler's series rewrite/recreation.
 * Deleted occurrences have no documented individual recovery API. Accept only
 * an already-recovered original projection, otherwise expose a blocked state. */
export async function verifyZoomClassRestore(classId: string, actedByAccountId: string) {
  const db = getDb();
  const classRow = await activeClass(classId);
  if (!classRow) throw new Error("zoom_restore_class_missing");
  const slots = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday AS weekly_day,ws.start_date,ws.start_time,ws.end_time,
    pm.provider_account_key AS expected_account,pm.external_resource_id AS expected_meeting
    FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.id`).bind(classId).all<Row>();
  const desired = slots.results.length ? slots.results : classRow.platform_type === "ZOOM" ? [{ ...classRow, class_slot_id: null }] : [];
  const owned = (await mappings(classId)).results;
  const results = await Promise.all(desired.map(async (rule) => {
    const candidates = owned.filter((row) => (row.class_slot_id ?? null) === (rule.class_slot_id ?? null));
    const existing = candidates.length === 1 ? candidates[0] : null;
    const identity = { classSlotId: String(rule.class_slot_id ?? "legacy"), providerAccountKey: String(existing?.provider_account_key ?? rule.expected_account ?? "UNKNOWN"), zoomMeetingId: existing ? String(existing.zoom_meeting_id) : null };
    const blocked = (reason: string) => ({ ...identity, status: "BLOCKED" as const, reason });
    if (!existing) return blocked("ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS");
    if (!["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"].includes(identity.providerAccountKey)
      || !/^\d+$/.test(String(existing.zoom_meeting_id)) || !Number.isSafeInteger(Number(existing.zoom_meeting_id)) || Number(existing.zoom_meeting_id) <= 0)
      return blocked("ORIGINAL_MAPPING_INVALID");
    if ((rule.expected_account && rule.expected_account !== existing.provider_account_key)
      || (rule.expected_meeting && String(rule.expected_meeting) !== String(existing.zoom_meeting_id))) return blocked("ORIGINAL_MAPPING_CHANGED");
    try {
      const account = identity.providerAccountKey as ZoomProviderAccountKey;
      const token = await getZoomAccessToken(account);
      console.info("zoom_class_provider_request", { operation: "verify_restore", classId, ...identity });
      const response = await getZoomMeeting(account, token, Number(existing.zoom_meeting_id));
      const meeting = response.data;
      if (Number(meeting.id) !== Number(existing.zoom_meeting_id) || !existing.zoom_host_id || meeting.host_id !== existing.zoom_host_id) return blocked("ORIGINAL_PROVIDER_IDENTITY_MISMATCH");
      const today = currentMalaysiaDate();
      const expectedDates = futureRegularDates(rule, today, 8).filter((date) => Date.parse(`${date}T${String(rule.start_time).slice(0,5)}:00+08:00`) >= Date.now());
      const verification = validateZoomWeeklyMeeting(meeting, { startDate: expectedDates[0] ?? String(rule.start_date), weeklyDays: String(Number(rule.weekly_day) + 1), currentDate: today }, expectedDates.length);
      const occurrences = meeting.occurrences ?? [];
      const duration = (minutes(rule.end_time) - minutes(rule.start_time) + 1440) % 1440 || 1440;
      const matches = expectedDates.every((date) => occurrences.some((row) => row.status === "available" && row.occurrence_id
        && Date.parse(String(row.start_time)) === Date.parse(`${date}T${String(rule.start_time).slice(0,5)}:00+08:00`) && row.duration === duration));
      const deletedFuture = occurrences.some((row) => row.status === "deleted" && Date.parse(String(row.start_time)) >= Date.now());
      if (!verification.valid || !matches || deletedFuture) return blocked("FUTURE_OCCURRENCES_NOT_RECOVERED");
      // A confirmed recovered mapping no longer has a valid Archive receipt.
      // Retire only this receipt, including after partial Restore verification.
      await db.prepare("UPDATE audit_logs SET action='ZOOM_ARCHIVE_CLEANED_INVALIDATED' WHERE action='ZOOM_ARCHIVE_CLEANED' AND entity_type='CLASS' AND entity_id=? AND metadata=?").bind(classId, archiveReceiptKey(classId, existing)).run();
      await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='MATCHED',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=?").bind(actedByAccountId, classId, existing.provider_account_key, existing.zoom_meeting_id).run();
      if (rule.class_slot_id) await db.prepare("UPDATE class_slot_provider_mappings SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?").bind(rule.class_slot_id, existing.provider_account_key).run();
      console.info("zoom_class_provider_response", { operation: "verify_restore", classId, ...identity, providerStatus: response.status, reconciliationResult: "MATCHED" });
      return { ...identity, status: "MATCHED" as const };
    } catch (error) {
      const reason = zoomRestoreFailureReason(error);
      if (reason === "ORIGINAL_MEETING_MISSING") return blocked(reason);
      safeLog("verify_restore", classId, error);
      return { ...identity, status: "FAILED" as const, reason, ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}) };
    }
  }));
  const failures = results.filter((result) => result.status !== "MATCHED");
  return { status: failures.some((result) => result.status === "BLOCKED") ? "BLOCKED" as const : failures.length ? "FAILED" as const : desired.length ? "MATCHED" as const : "SKIPPED" as const, failures };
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
  await clearArchiveCleanupReceipts(classId);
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
      const verification = await verifiedMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id), classRow, providerInput(classRow).topic);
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
    verification = await verifiedMeeting(providerAccountKey, token, created.data.id, classRow, providerInput(classRow).topic);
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

function archiveReceiptKey(classId: string, resource: Row) {
  return JSON.stringify([classId, resource.provider_account_key, resource.zoom_meeting_id, resource.class_slot_id ?? null]);
}

async function clearArchiveCleanupReceipts(classId: string) {
  await getDb().prepare("UPDATE audit_logs SET action='ZOOM_ARCHIVE_CLEANED_INVALIDATED' WHERE action='ZOOM_ARCHIVE_CLEANED' AND entity_type='CLASS' AND entity_id=?").bind(classId).run();
}

export async function removeZoomClassMeeting(classId: string, operation: "archive" | "permanent_delete") {
  const db = getDb();
  const result = await removeOwnedZoomMappings({
    mappings: (await mappings(classId)).results,
    operation,
    alreadyCleaned: (existing) => db.prepare("SELECT id FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED' AND entity_type='CLASS' AND entity_id=? AND metadata=? LIMIT 1").bind(classId, archiveReceiptKey(classId, existing)).first(),
    deleteMeeting: async (existing) => {
      const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
      console.info("zoom_class_provider_request", { operation, phase: "token", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), classId, classSlotId: String(existing.class_slot_id ?? "legacy") });
      const token = await getZoomAccessToken(providerAccountKey);
      if (operation === "archive") {
        const context = { operation: "archive_occurrences", classId, classSlotId: String(existing.class_slot_id ?? "legacy"), providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id) };
        await removeFutureZoomOccurrences({
          getMeeting: async () => {
            console.info("zoom_class_provider_request", { ...context, phase: "read_meeting" });
            const response = await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
            if (Number(response.data.id) !== Number(existing.zoom_meeting_id)
              || (existing.zoom_host_id && String(response.data.host_id) !== String(existing.zoom_host_id))) throw new Error("zoom_archive_mapping_identity_mismatch");
            console.info("zoom_class_provider_response", { ...context, phase: "read_meeting", providerStatus: response.status });
            return response.data;
          },
          deleteOccurrence: async (occurrenceId: string) => {
            console.info("zoom_class_provider_request", { ...context, phase: "delete_occurrence", occurrenceId });
            const response = await deleteZoomMeetingOccurrence(providerAccountKey, token, Number(existing.zoom_meeting_id), occurrenceId);
            console.info("zoom_class_provider_response", { ...context, phase: "delete_occurrence", occurrenceId, providerStatus: response.status });
          },
        });
        return;
      }
      console.info("zoom_class_provider_request", { operation: "delete_meeting", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), classId, classSlotId: String(existing.class_slot_id ?? "legacy") });
      const response = await deleteZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
      console.info("zoom_class_provider_response", { operation: "delete_meeting", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), providerStatus: response.status });
    },
    // Keep the series mapping truthful. Cleanup receipts are separate from
    // PROVIDER_MISSING and are invalidated before any schedule reconciliation.
    markMissing: async (existing) => {
      const receipt = archiveReceiptKey(classId, existing);
      if (!await db.prepare("SELECT id FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED' AND entity_type='CLASS' AND entity_id=? AND metadata=? LIMIT 1").bind(classId, receipt).first())
        await db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) VALUES (?,'ZOOM_ARCHIVE_CLEANED','CLASS',?,?)").bind(crypto.randomUUID(), classId, receipt).run();
    },
    deleteMapping: (existing) => db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?").bind(existing.provider_account_key, existing.zoom_meeting_id, classId).run(),
    isAbsent: async (error, resource) => {
      // An auth failure/timeout may accompany a committed provider mutation;
      // only an exact account/meeting GET with Zoom code 3001 proves absence.
      if (!(error instanceof ZoomApiError) && !(error instanceof Error)) return false;
      const account = String(resource.provider_account_key) as ZoomProviderAccountKey;
      const token = await getZoomAccessToken(account);
      try {
        await getZoomMeeting(account, token, Number(resource.zoom_meeting_id));
        return false;
      } catch (confirmation) {
        if (!(confirmation instanceof ZoomApiError) || confirmation.zoomCode !== 3001) throw error;
      }
      console.info("zoom_class_provider_response", { operation, providerAccountKey: String(resource.provider_account_key), zoomMeetingId: String(resource.zoom_meeting_id), classId, classSlotId: String(resource.class_slot_id ?? "legacy"), reconciliationResult: "ALREADY_ABSENT", ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}) });
      return true;
    },
    onFailure: (error, existing) => {
      console.error("zoom_class_cleanup_failed", { operation, classId, classSlotId: String(existing.class_slot_id ?? "legacy"), providerAccountKey: String(existing.provider_account_key), zoomMeetingId: String(existing.zoom_meeting_id), ...(zoomCleanupErrorCode(error) ? { cleanupErrorCode: zoomCleanupErrorCode(error) } : {}), ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : { errorName: error instanceof Error ? error.name : typeof error }) });
    },
  });
  return result;
}

async function occurrenceMapping(classId: string, classSlotId?: string) {
  const rows = classSlotId
    ? await getDb().prepare("SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id,m.class_slot_id FROM zoom_class_mappings m JOIN class_slot_provider_mappings pm ON pm.slot_id=m.class_slot_id AND pm.provider='ZOOM' AND pm.status='ACTIVE' AND pm.provider_account_key=m.provider_account_key AND (pm.external_resource_id IS NULL OR pm.external_resource_id=m.zoom_meeting_id) WHERE m.class_id=? AND m.class_slot_id=? AND m.disposition='LINKED' LIMIT 2").bind(classId,classSlotId).all<Row>()
    : await getDb().prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND class_slot_id IS NULL AND disposition='LINKED' LIMIT 2").bind(classId).all<Row>();
  // Multiple linked resources are ambiguous; never choose an arbitrary series.
  const mapping = rows.results.length === 1 ? rows.results[0] : null;
  return selectOccurrenceMapping(classSlotId,classSlotId ? mapping : null,classSlotId ? null : mapping);
}

function occurrenceReceiptKey(classId: string, classSlotId: string | undefined, lessonDate: string, startTime: string) {
  return `${classId}:${classSlotId ?? "legacy"}:${lessonDate}:${startTime.slice(0, 5)}`;
}

async function occurrenceReceipt(key: string) {
  const receipt = await getDb().prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_OCCURRENCE_CANCEL_TARGET' AND entity_type='ZOOM_OCCURRENCE' AND entity_id=? LIMIT 1").bind(key).first<Row>();
  return receipt ? JSON.parse(String(receipt.metadata)) as Row : null;
}

async function missingOccurrenceMapping(classId: string, classSlotId?: string) {
  const expected = classSlotId
    ? await getDb().prepare("SELECT 1 FROM class_weekly_slots WHERE id=? AND class_id=? AND platform_type='ZOOM' LIMIT 1").bind(classSlotId, classId).first()
    : await getDb().prepare("SELECT 1 FROM classes WHERE id=? AND platform_type='ZOOM' LIMIT 1").bind(classId).first();
  return expected ? { status: "FAILED" as const, error: "The exact Zoom slot/account mapping is missing. The lesson was not changed; reconcile the mapping before retrying." } : { status: "SKIPPED" as const };
}

/** Exact occurrence cleanup; never deletes the recurring meeting. */
export async function removeZoomClassOccurrence(classId: string, lessonDate: string, startTime: string, classSlotId?: string) {
  const existing = await occurrenceMapping(classId, classSlotId);
  if (!existing?.zoom_meeting_id) return missingOccurrenceMapping(classId, classSlotId);
  try {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    const token = await getZoomAccessToken(providerAccountKey);
    const result = await removeExactZoomOccurrence({
      lessonDate,
      startTime,
      getMeeting: async () => {
        console.info("zoom_class_provider_request", { operation: "get_occurrences", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), classId, classSlotId: String(existing.class_slot_id ?? "legacy"), lessonDate, startTime });
        const response = await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
        console.info("zoom_class_provider_response", { operation: "get_occurrences", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), providerStatus: response.status, occurrenceCount: response.data.occurrences?.length ?? 0 });
        return response.data;
      },
      beforeDelete: async (occurrenceId: string) => {
        // Capture the provider target before DELETE, including timeout retries.
        // This immutable receipt prevents Restore from accepting a new occurrence
        // or a different account/series at the same date and time.
        const key = occurrenceReceiptKey(classId, classSlotId, lessonDate, startTime);
        const metadata = { providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), occurrenceId };
        await getDb().prepare(`INSERT INTO audit_logs (id,action,entity_type,entity_id,metadata)
          VALUES (?,'ZOOM_OCCURRENCE_CANCEL_TARGET','ZOOM_OCCURRENCE',?,?) ON CONFLICT(id) DO NOTHING`)
          .bind(`zoom-cancel:${key}`, key, JSON.stringify(metadata)).run();
        const receipt = await occurrenceReceipt(key);
        if (receipt?.providerAccountKey !== providerAccountKey || receipt?.zoomMeetingId !== metadata.zoomMeetingId || receipt?.occurrenceId !== occurrenceId) throw new Error("zoom_occurrence_identity_mismatch");
      },
      deleteOccurrence: async (occurrenceId) => {
        console.info("zoom_class_provider_request", { operation: "delete_occurrence", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), classId, classSlotId: String(existing.class_slot_id ?? "legacy"), occurrenceId, lessonDate, startTime });
        const response = await deleteZoomMeetingOccurrence(providerAccountKey, token, Number(existing.zoom_meeting_id), occurrenceId);
        console.info("zoom_class_provider_response", { operation: "delete_occurrence", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), occurrenceId, providerStatus: response.status });
      },
      isAbsent: (error) => {
        if (!(error instanceof ZoomApiError) || !isZoomResourceAbsent(error)) return false;
        console.info("zoom_class_provider_response", { operation: "occurrence_reconciliation", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), classId, classSlotId: String(existing.class_slot_id ?? "legacy"), lessonDate, startTime, providerStatus: error.status, providerCode: error.zoomCode, reconciliationResult: "ALREADY_ABSENT" });
        return true;
      },
    }).catch((error) => {
      safeLog("cancel_occurrence", classId, error);
      return "FAILED" as const;
    });
    return { status: result === "FAILED" ? "FAILED" as const : result === "REMOVED" ? "REMOVED" as const : "SKIPPED" as const };
  } catch (error) {
    safeLog("cancel_occurrence", classId, error);
    return { status: "FAILED" as const };
  }
}

/** Restore one provider occurrence without creating another provider series. */
export async function restoreZoomClassOccurrence(classId: string, lessonDate: string, startTime: string, classSlotId?: string, endTime?: string) {
  const existing = await occurrenceMapping(classId, classSlotId);
  if (!existing?.zoom_meeting_id) return missingOccurrenceMapping(classId, classSlotId);
  try {
    const providerAccountKey = String(existing.provider_account_key) as ZoomProviderAccountKey;
    const token = await getZoomAccessToken(providerAccountKey);
    const identity = { classId, classSlotId: classSlotId ?? "legacy", providerAccountKey, zoomMeetingId: String(existing.zoom_meeting_id), lessonDate, startTime };
    const receipt = await occurrenceReceipt(occurrenceReceiptKey(classId, classSlotId, lessonDate, startTime));
    if (endTime && !receipt?.occurrenceId) return {status:"FAILED" as const,error:"The original Zoom occurrence identity was not recorded. The lesson was not restored; review the cancellation evidence before retrying."};
    if (receipt && (receipt.providerAccountKey !== providerAccountKey || receipt.zoomMeetingId !== String(existing.zoom_meeting_id))) return { status: "FAILED" as const, error: "The Zoom account or meeting identity changed since cancellation. The lesson remains cancelled; verify the original target before retrying." };
    const result = await restoreExactZoomOccurrence({
      lessonDate, startTime, endTime, expectedOccurrenceId: receipt?.occurrenceId,
      getMeeting: async () => {
        console.info("zoom_class_provider_request", { operation: "verify_restore_occurrence", ...identity });
        const response = await getZoomMeeting(providerAccountKey, token, Number(existing.zoom_meeting_id));
        console.info("zoom_class_provider_response", { operation: "verify_restore_occurrence", ...identity, providerStatus: response.status });
        if (endTime && (String(response.data.id) !== String(existing.zoom_meeting_id)
          || response.data.type !== 8 || !existing.zoom_host_id || response.data.host_id !== existing.zoom_host_id)) throw new Error("zoom_restore_meeting_identity_mismatch");
        return response.data;
      },
    });
    const currentMapping = await occurrenceMapping(classId,classSlotId);
    if (!currentMapping || ["provider_account_key","zoom_meeting_id","zoom_host_id","class_slot_id"].some(key => String(currentMapping[key] ?? "") !== String(existing[key] ?? ""))) return {status:"FAILED" as const,error:"The Zoom mapping changed during verification. Refresh the exact lesson before retrying."};
    if (result === "TARGET_MISSING") return { status: "FAILED" as const, error: "The exact Zoom occurrence is absent. Automatic single-occurrence recovery is unavailable; the lesson remains cancelled. Verify the original target in Zoom before retrying.", ...identity };
    if (result === "TIMING_MISMATCH") return { status: "FAILED" as const, error: "The exact Zoom occurrence duration no longer matches this lesson. The lesson remains cancelled; verify its schedule before retrying.", ...identity };
    if (result === "IDENTITY_MISMATCH") return { status: "FAILED" as const, error: "A different Zoom occurrence now occupies this time. The lesson remains cancelled; verify the original target before retrying.", ...identity };
    return { status: "MATCHED" as const, ...identity, zoomHostId: String(existing.zoom_host_id) };
  } catch (error) {
    safeLog("restore_occurrence", `${classId}:${classSlotId ?? "legacy"}`, error);
    return { status: "FAILED" as const, error: error instanceof ZoomApiError
      ? `Zoom could not verify this occurrence (HTTP ${error.status}${error.zoomCode ? `, code ${error.zoomCode}` : ""}). The lesson remains cancelled; retry safely.`
      : "Zoom could not verify this occurrence. The lesson remains cancelled; retry safely." };
  }
}
