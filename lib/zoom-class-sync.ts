import { normalizeZoomMeeting, zoomImportMutationId } from "@/lib/zoom-import.mjs";
import {createFreshZoomRestoreMeeting,cancelRestoredZoomProvider} from "@/lib/zoom-restore-provider";
import { zoomRestoreFailureReason } from "@/lib/class-lifecycle-feedback.mjs";
import { getDb } from "@/lib/server-auth";
import { createZoomMeeting, deleteZoomMeeting, deleteZoomMeetingOccurrence, getZoomAccessToken, getZoomMeeting, listZoomUsers, updateZoomMeeting, ZOOM_ACCOUNT_1, type ZoomProviderAccountKey, ZoomApiError } from "@/lib/zoom-api";
import { validateZoomWeeklyMeeting, zoomSlotSeriesExpiry, zoomWeeklyRecurrence } from "@/lib/zoom-recurrence.mjs";
import { isZoomResourceAbsent, removeExactZoomOccurrence, removeOwnedZoomMappings, removeFutureZoomOccurrences, zoomCleanupErrorCode, selectOccurrenceMapping } from "@/lib/zoom-class-lifecycle.mjs";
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
async function updateMappedMeetingName(mapping: Row, topic: string, actedByAccountId: string, onRequest = () => {}) {
  const account = String(mapping.provider_account_key) as ZoomProviderAccountKey;
  const meetingId = Number(mapping.zoom_meeting_id);
  if (!["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"].includes(account) || !/^\d+$/.test(String(mapping.zoom_meeting_id)) || !Number.isSafeInteger(meetingId) || meetingId <= 0) throw new Error("zoom_meeting_identity_invalid");
  const token = await getZoomAccessToken(account);
  onRequest();
  const original = (await getZoomMeeting(account, token, meetingId)).data;
  if (String(original.id) !== String(mapping.zoom_meeting_id) || original.host_id !== mapping.zoom_host_id) throw new Error("zoom_meeting_identity_changed");
  onRequest();
  await updateZoomMeeting(account, token, meetingId, { topic });
  onRequest();
  const verified = await getZoomMeeting(account, token, meetingId);
  if (Number(verified.data.id) !== meetingId || verified.data.host_id !== mapping.zoom_host_id || verified.data.topic !== topic) throw new Error("zoom_meeting_name_not_confirmed");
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

function slotReferencesMeeting(reference: unknown, meetingId: unknown, slotId: unknown) {
  return String(reference) === String(meetingId) || reference === `zoom-series:${String(meetingId)}:slot:${String(slotId)}`;
}

/** The review's source identity is authoritative; schedules alone never identify a meeting. */
export async function prepareZoomClassImport(source: Row, slots: Row[]) {
  const account = String(source.providerAccountKey) as ZoomProviderAccountKey;
  const meetingId = String(source.meetingId);
  const token = await getZoomAccessToken(account);
  const meeting = (await getZoomMeeting(account, token, Number(meetingId))).data;
  if (String(meeting.id) !== meetingId || (source.hostId && source.hostId !== meeting.host_id)) throw new Error("The imported Zoom meeting identity changed. Refresh Import from Zoom before retrying.");
  const preview = normalizeZoomMeeting(meeting, "", account);
  const candidates = slots.filter(slot => slot.status === "ACTIVE" && slot.platformType === "ZOOM" && slot.providerAccountKey === account);
  const imported = candidates.filter(slot => preview.supported && preview.weeklyDays.includes(Number(slot.weekday))
    && preview.startTime === slot.startTime && preview.endTime === slot.endTime && String(slot.startDate) >= String(preview.startDate));
  if (!imported.length || imported.length !== candidates.length) throw new Error("The imported Zoom schedules no longer match the selected meeting. Refresh Import from Zoom and review its schedules.");
  return { account, meetingId, meeting, slots: imported };
}

/** Only allowlisted diagnostics leave the provider boundary. Never expose URLs or credentials. */
function syncFailure(error: unknown) {
  if (error instanceof ZoomApiError) {
    if (error.status === 404 || error.zoomCode === 3001) return { code: "PROVIDER_MISSING", message: "The original meeting is unavailable on its saved Zoom account. No replacement meeting was created." };
    if (error.status === 401 || error.status === 403) return { code: "PROVIDER_ACCESS_DENIED", message: "Zoom denied access to the saved meeting account. Check the account authorization." };
    if (error.status === 429) return { code: "PROVIDER_RATE_LIMITED", message: "Zoom is rate limiting requests. The original association is retained; retry later." };
    return { code: "PROVIDER_REQUEST_FAILED", message: "Zoom could not complete the request. The original association is retained; retry after checking the account connection." };
  }
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("zoom_shared_meeting_not_confirmed:")) {
    const fields = message.slice("zoom_shared_meeting_not_confirmed:".length).split(",").filter(field => ["identity", "host", "topic", "duration", "start_time", "meeting_type", "timezone", "recurrence_type", "repeat_interval", "weekly_days", "occurrence_count", "occurrence_dates"].includes(field));
    return { code: "PROVIDER_VERIFICATION_FAILED", message: `Zoom returned a meeting that does not match the saved schedule (${fields.join(", ") || "schedule"}). The original association is retained.` };
  }
  if (message === "zoom_shared_meeting_schedule_conflict") return { code: "SHARED_SCHEDULE_CONFLICT", message: "Slots sharing one Zoom meeting must have the same start and end time. Review the Weekly Slots before retrying." };
  if (message === "zoom_meeting_identity_changed" || message.startsWith("The imported Zoom meeting identity changed")) return { code: "IDENTITY_CHANGED", message: "The original Zoom meeting identity or host changed. Review the saved account and meeting before retrying." };
  return { code: "UNCONFIRMED", message: "Zoom setup could not be verified. The original association is retained; review the saved account and meeting before retrying." };
}

type SlotSyncResult = { ok: boolean; meetingId?: string; providerAccountKey?: string; classSlotId?: string; skipped?: boolean; failureReason?: string };

/** One shared provider resource is reconciled once, with all of its proven slots. */
async function reconcileSharedZoomSlots(mapping: Row, slots: Row[], actorId: string, changedSlotIds: string[] | undefined, onRequest: () => void) {
  const account = String(mapping.provider_account_key) as ZoomProviderAccountKey;
  const topic = `${String(slots[0].name)} · ${String(slots[0].subject)}`;
  const scheduleChanged = slots.some(slot => slot.provider_mapping_status !== "ACTIVE" || changedSlotIds?.includes(String(slot.class_slot_id)));
  if (!scheduleChanged && mapping.reconciliation_state === "MATCHED") {
    if (mapping.zoom_topic_snapshot !== topic) await updateMappedMeetingName(mapping, topic, actorId, onRequest);
    return;
  }
  const token = await getZoomAccessToken(account);
  const meetingId = Number(mapping.zoom_meeting_id);
  onRequest();
  const before = (await getZoomMeeting(account, token, meetingId)).data;
  if (String(before.id) !== String(mapping.zoom_meeting_id) || before.host_id !== mapping.zoom_host_id) throw new Error("The imported Zoom meeting identity changed. Refresh Import from Zoom before retrying.");
  // A multi-day series has one wall-clock time. Do not split it implicitly.
  if (slots.some(slot => String(slot.start_time).slice(0,5) !== String(slots[0].start_time).slice(0,5)
    || String(slot.end_time).slice(0,5) !== String(slots[0].end_time).slice(0,5))) throw new Error("zoom_shared_meeting_schedule_conflict");
  const input = slotProviderInput([...slots].sort((a,b) => String(a.start_date).localeCompare(String(b.start_date)))[0]);
  input.recurrence.weeklyDays = [...new Set(slots.map(slot => Number(slot.weekday) + 1))].sort((a,b) => a-b).join(",");
  onRequest();
  await updateZoomMeeting(account, token, meetingId, input);
  onRequest();
  const verified = (await getZoomMeeting(account, token, meetingId)).data;
  const issues = [
    ...(String(verified.id) !== String(mapping.zoom_meeting_id) ? ["identity"] : []),
    ...(verified.host_id !== mapping.zoom_host_id ? ["host"] : []),
    ...(verified.topic !== topic ? ["topic"] : []),
    ...(verified.duration !== input.duration ? ["duration"] : []),
    ...(normalizeZoomMeeting(verified, "", account).startTime !== String(slots[0].start_time).slice(0,5) ? ["start_time"] : []),
    ...slots.flatMap(slot => validateZoomWeeklyMeeting(verified, {startDate: String(slot.start_date), weeklyDays: input.recurrence.weeklyDays}).errors),
  ];
  if (issues.length) throw new Error(`zoom_shared_meeting_not_confirmed:${[...new Set(issues)].join(",")}`);
  await getDb().batch([
    getDb().prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'")
      .bind(topic, actorId, mapping.class_id, account, String(mapping.zoom_meeting_id)),
    ...slots.map(slot => getDb().prepare("UPDATE class_slot_provider_mappings SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=?")
      .bind(slot.class_slot_id, account, slot.external_resource_id)),
  ]);
}

/** Reconcile every V2 Weekly Schedule independently. Class data is already
 * committed when this runs; a provider failure therefore remains visible as a
 * disabled slot projection and can safely be retried with the same slot ID. */
export async function reconcileZoomClassSlots(classId: string, actedByAccountId: string, changedSlotIds?: string[]) {
  const db = getDb();
  await clearArchiveCleanupReceipts(classId);
  let providerRequests = 0;
  const desired = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.platform_type,ws.status,
    c.id AS class_id,c.name,c.subject,pm.provider_account_key,pm.status AS provider_mapping_status,pm.external_resource_id
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
    ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>();
  const existing = await db.prepare("SELECT class_id,provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,zoom_topic_snapshot,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Row>();
  const importReceipt = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_IMPORT' AND entity_id=?")
    .bind(`zoom-class-import:${classId}`, classId).first<Row>();
  const imported = importReceipt ? JSON.parse(String(importReceipt.metadata)) as {slotIds: string[]} : null;
  const sharedResults = new Map<string, SlotSyncResult>();
  const sharedMappings = new Set<Row>();
  for (const mapping of existing.results) {
    const members = desired.results.filter(slot => slot.provider_account_key === mapping.provider_account_key && slotReferencesMeeting(slot.external_resource_id, mapping.zoom_meeting_id, slot.class_slot_id));
    if (members.length < 2 && !members.some(slot => imported?.slotIds.includes(String(slot.class_slot_id)))) continue;
    sharedMappings.add(mapping);
    try {
      await reconcileSharedZoomSlots(mapping, members, actedByAccountId, changedSlotIds, () => { providerRequests += 1; });
      // The representative is only an ownership anchor, not the sole member.
      if (!members.some(slot => slot.class_slot_id === mapping.class_slot_id)) {
        await db.prepare("UPDATE zoom_class_mappings SET class_slot_id=?,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND class_slot_id=?")
          .bind(members[0].class_slot_id, classId, mapping.provider_account_key, mapping.zoom_meeting_id, mapping.class_slot_id).run();
      }
      for (const slot of members) sharedResults.set(String(slot.class_slot_id), {ok: true, meetingId: String(mapping.zoom_meeting_id)});
    } catch (error) {
      safeLog("reconcile_shared_slots", classId, error);
      for (const slot of members) sharedResults.set(String(slot.class_slot_id), {ok: false, providerAccountKey: String(mapping.provider_account_key), classSlotId: String(slot.class_slot_id), failureReason: syncFailure(error).message});
    }
  }
  const wantedIds = new Set(desired.results.map((row) => String(row.class_slot_id)));
  const staleResults = await Promise.all(existing.results.filter((row) => !sharedMappings.has(row) && !wantedIds.has(String(row.class_slot_id))).map(async (stale) => {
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

  const slotResults = await Promise.all(desired.results.map(async (slot): Promise<SlotSyncResult> => {
    const slotId = String(slot.class_slot_id);
    const account = String(slot.provider_account_key) as ZoomProviderAccountKey;
    const shared = sharedResults.get(slotId);
    if (shared) return shared;
    let current = existing.results.find((row) => String(row.class_slot_id) === slotId);
    // A saved imported member or numeric provider pointer is never permission
    // to POST a replacement resource when its ownership mapping is missing.
    // Older imports have no receipt: their deterministic mutation identity is
    // only a reason to stop for missing linkage, never to guess sibling identity.
    const legacyImport = !imported && existing.results.some(row => classId === zoomImportMutationId(row.provider_account_key, row.zoom_meeting_id));
    if ((!current && (/^(?:\d+$|zoom-series:)/.test(String(slot.external_resource_id)) || legacyImport))
      || (legacyImport && current?.reconciliation_state === "PROVIDER_MISSING")
      || (imported?.slotIds.includes(slotId) && (!current || current.provider_account_key !== account))) {
      return {ok: false, providerAccountKey: account, classSlotId: slotId, failureReason: "The original meeting mapping is incomplete. Review its account and slot linkage; no replacement meeting was created."};
    }
    const topic = `${String(slot.name)} · ${String(slot.subject)}`;
    const nameOnly = Boolean(current && current.provider_account_key === account && current.reconciliation_state === "MATCHED"
      && slot.provider_mapping_status === "ACTIVE" && changedSlotIds !== undefined && !changedSlotIds.includes(slotId)
      && current.zoom_topic_snapshot !== topic);
      if (!shouldReconcileZoomSlot({ changedSlotIds, classSlotId: slotId, current, providerAccountKey: account, providerMappingStatus: slot.provider_mapping_status, desiredTopic: topic })) {
        return { ok: true, meetingId: String(current?.zoom_meeting_id), skipped: true };
      }
    try {
      if (nameOnly && current) {
        await updateMappedMeetingName(current, topic, actedByAccountId, () => { providerRequests += 1; });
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
      if (!current && !imported) {
        // Pre-receipt imports may have arbitrary Class IDs. A linked multi-day
        // parent makes an unmapped sibling ambiguous; never infer a new resource
        // from the missing row, or adopt a meeting by matching its title/time.
        for (const candidate of existing.results.filter(row => row.provider_account_key === account)) {
          providerRequests += 1;
          const parent = (await getZoomMeeting(account, token, Number(candidate.zoom_meeting_id))).data;
          if (String(parent.id) !== String(candidate.zoom_meeting_id)
            || normalizeZoomMeeting(parent, "", account).weeklyDays.length > 1) throw new Error("zoom_import_slot_linkage_unconfirmed");
        }
      }
      if (current?.zoom_meeting_id) {
        // A Retry is not permission to replace an existing resource, including
        // one previously labelled missing. Verify its exact account/ID/host first.
        providerRequests += 1;
        const original = (await getZoomMeeting(account, token, Number(current.zoom_meeting_id))).data;
        if (String(original.id) !== String(current.zoom_meeting_id) || original.host_id !== current.zoom_host_id) throw new Error("zoom_meeting_identity_changed");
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
      // A transient read/PATCH error is not evidence that a saved pointer was
      // lost or the provider schedule differs. Changed slots were disabled by
      // the Class save; retain all existing mapping state until verified.
      return { ok: false, providerAccountKey: account, classSlotId: slotId, failureReason: syncFailure(error).message };
    }
  }));
  const failed = staleResults.some((ok) => !ok) || slotResults.some((result) => !result.ok);
  const meetingIds = slotResults.flatMap((result) => result.meetingId ? [result.meetingId] : []);
  console.info("zoom_class_slot_reconciliation", { class_id: classId, provider_requests: providerRequests, skipped_unchanged: slotResults.filter((result) => result.skipped).length, failed });
  return { status: failed ? "FAILED" as const : meetingIds.length ? "MATCHED" as const : "SKIPPED" as const, meetingId: meetingIds[0], meetingIds,
    providerRequests, failureReason: slotResults.find(result => !result.ok)?.failureReason, failures: slotResults.filter((result) => !result.ok).map((result) => ({ providerAccountKey: result.providerAccountKey, classSlotId: result.classSlotId })) };
}

function safeLog(operation: string, classId: string, error: unknown) {
  console.error("zoom_class_sync_failed", {
    operation,
    classId,
    errorName: error instanceof Error ? error.name : typeof error,
    ...(["reconcile_shared_slots", "reconcile_slot", "meeting_name"].includes(operation) ? { reason: syncFailure(error) } : {}),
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
  return getDb().prepare("SELECT id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,status FROM classes WHERE id=? LIMIT 1").bind(classId).first<Row>();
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

async function excludedRestoreDates(classId:string,slotId:unknown){
  const result=await getDb().prepare("SELECT li.lesson_date FROM lesson_instances li WHERE li.class_id=? AND (li.class_slot_id=? OR (li.class_slot_id IS NULL AND ? IS NULL)) AND li.type='REGULAR' AND (li.status IN ('CANCELLED','REPLACED','COMPLETED') OR EXISTS(SELECT 1 FROM audit_logs a WHERE a.action='ZOOM_RESTORE_PROVIDER' AND a.entity_type='LESSON_INSTANCE' AND a.entity_id=li.id))").bind(classId,slotId??null,slotId??null).all<Row>();
  return new Set(result.results.map(row=>String(row.lesson_date)));
}

/** Replace an unusable archived series with a newly-created identity. Old
 * mappings remain retained as IGNORED; historical Lesson identities are unchanged. */
async function renewArchivedZoomSeries(classRow:Row,rule:Row,existing:Row,actorId:string,cycle:Row){
  const db=getDb(),classId=String(classRow.id),slotId=rule.class_slot_id?String(rule.class_slot_id):null;
  const today=currentMalaysiaDate();
  const excluded=await excludedRestoreDates(classId,slotId);
  const dates=futureRegularDates(rule,today,8).filter(date=>!excluded.has(date)).filter(date=>Date.parse(`${date}T${String(rule.start_time).slice(0,5)}:00+08:00`)>=Date.now());
  if(!dates.length)throw new Error('No eligible future Zoom schedule is available for Restore.');
  const key=`zoom-restored-series:${classId}:${slotId??'legacy'}:cycle:${String(cycle.generation)}`;
  const restoreTarget={classId,slotId,name:classRow.name,subject:classRow.subject,teacherId:classRow.teacher_id??null,startDate:rule.start_date,startTime:rule.start_time,endTime:rule.end_time,weekday:rule.weekly_day,account:existing.provider_account_key,oldMeetingId:String(existing.zoom_meeting_id),hostId:existing.zoom_host_id};
  let prior=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(key).first<Row>();
  const currentInput=providerInput({...classRow,...rule,start_date:dates[0]});
  if(!prior){
    // Upgrade safely: an unpublished pre-cycle POST may already have created a
    // resource. Adopt its marker/phase instead of creating a second meeting.
    const oldReceipt=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-series:${classId}:${slotId??'legacy'}`).first<Row>();
    const legacy=oldReceipt?JSON.parse(String(oldReceipt.metadata)):null;
    if(legacy&&['READY','CREATING','CREATED','VERIFIED'].includes(legacy.phase)&&String(legacy.meetingId??'')!==String(existing.zoom_meeting_id)){
      const receipts=await db.prepare("SELECT id,metadata FROM audit_logs WHERE action='ZOOM_RESTORE_PROVIDER' AND entity_type='CLASS' AND entity_id=?").bind(classId).all<Row>();
      const commits=await db.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_CLASS_RESTORE_COMMIT' AND entity_type='CLASS' AND entity_id=?").bind(classId).all<Row>();
      const publishedCycles=new Set(commits.results.map(row=>String(JSON.parse(String(row.metadata)).generation)));
      const alreadyPublished=receipts.results.some(row=>{const saved=JSON.parse(String(row.metadata));return saved.phase==='VERIFIED'&&saved.classId===classId&&saved.operationId===legacy.operationId&&saved.providerAccountKey===existing.provider_account_key&&(String(saved.meetingId)===String(existing.zoom_meeting_id)||publishedCycles.has(String(row.id).split(':cycle:').at(-1)??''));});
      if(!alreadyPublished){
        if(legacy.classId!==classId||legacy.providerAccountKey!==existing.provider_account_key||String(legacy.oldMeetingId)!==String(existing.zoom_meeting_id)||typeof legacy.operationId!=='string'||['topic','duration','timezone','recurrence'].some(field=>JSON.stringify(legacy.input?.[field])!==JSON.stringify((currentInput as unknown as Row)[field]))||String(legacy.input?.startTime).slice(10)!==currentInput.startTime.slice(10))throw Object.assign(new Error('The recorded Class creation target changed; reconciliation is required before a new meeting can be created.'),{restoreConflict:true});
        await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_RESTORE_PROVIDER','CLASS',?,?) ON CONFLICT(id) DO NOTHING").bind(key,actorId,classId,JSON.stringify({...legacy,restoreTarget})).run();
        prior=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(key).first<Row>();
      }
    }
  }
  const input=prior?JSON.parse(String(prior.metadata)).input:currentInput;
  const identity=await createFreshZoomRestoreMeeting({key,requireSavedHost:true,restoreTarget,entityType:'CLASS',entityId:classId,classId,actorId,providerAccountKey:String(existing.provider_account_key),oldMeetingId:String(existing.zoom_meeting_id),oldHostId:String(existing.zoom_host_id),input,
    guard:async()=>{
      const currentClass=await activeClass(classId);
      if(!currentClass||!['ARCHIVED','REMOVED'].includes(String(currentClass.status))||['name','subject','teacher_id'].some(field=>currentClass[field]!==classRow[field]))return false;
      const currentCycle=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(`zoom-class-cycle:${classId}`).first<Row>();
      if(!currentCycle||String(currentCycle.metadata)!==String(cycle.metadata))return false;
      const currentRule=slotId?await db.prepare("SELECT ws.*,pm.provider_account_key AS expected_account,pm.external_resource_id AS expected_meeting FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'").bind(slotId,classId).first<Row>():currentClass;
      return Boolean(currentRule&&['start_date','start_time','end_time'].every(field=>(field==='start_date'?(currentRule.start_date??currentClass.start_date):currentRule[field])===rule[field])&&Number(currentRule[slotId?'weekday':'weekly_day'])===Number(rule.weekly_day)&&(!slotId||(currentRule.expected_account===existing.provider_account_key&&(!currentRule.expected_meeting||slotReferencesMeeting(currentRule.expected_meeting,existing.zoom_meeting_id,slotId)))));
    }});
  const token=await getZoomAccessToken(identity.providerAccountKey as ZoomProviderAccountKey);
  const meeting=(await getZoomMeeting(identity.providerAccountKey as ZoomProviderAccountKey,token,Number(identity.zoomMeetingId))).data;
  const removedDates=new Set<string>();
  for(const row of meeting.occurrences??[]){const date=new Intl.DateTimeFormat('en-CA',{timeZone:MALAYSIA_TIMEZONE}).format(new Date(String(row.start_time)));if(excluded.has(date)&&row.status!=='deleted'&&row.occurrence_id){await deleteZoomMeetingOccurrence(identity.providerAccountKey as ZoomProviderAccountKey,token,Number(identity.zoomMeetingId),row.occurrence_id);removedDates.add(date);}}
  const confirmed=removedDates.size?(await getZoomMeeting(identity.providerAccountKey as ZoomProviderAccountKey,token,Number(identity.zoomMeetingId))).data:meeting;
  if((confirmed.occurrences??[]).some(row=>row.status!=='deleted'&&excluded.has(new Intl.DateTimeFormat('en-CA',{timeZone:MALAYSIA_TIMEZONE}).format(new Date(String(row.start_time))))))throw new Error('A protected cancelled or one-off lesson remained in the new recurring series.');
  const verification=validateZoomWeeklyMeeting(confirmed,{startDate:dates[0],weeklyDays:String(Number(rule.weekly_day)+1),currentDate:today},dates.length);
  if(!verification.valid||!dates.every(date=>(confirmed.occurrences??[]).some(row=>row.status!=='deleted'&&Number(row.duration)===Number(input.duration)&&Date.parse(String(row.start_time))===Date.parse(`${date}T${String(rule.start_time).slice(0,5)}:00+08:00`))))throw new Error('The new Zoom series future occurrences could not be verified.');
  const conflict=await db.prepare("SELECT class_id,class_slot_id FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=?").bind(identity.providerAccountKey,identity.zoomMeetingId).first<Row>();
  if(conflict&&(conflict.class_id!==classId||(conflict.class_slot_id??null)!==slotId))throw new Error('The new Zoom identity belongs to another Class or Weekly Slot.');
  return {identity,existing,rule,topic:input.topic};
}

async function classRestoreCycle(classId:string,actorId:string){
  const db=getDb(),key=`zoom-class-cycle:${classId}`;
  const fresh=()=>({generation:crypto.randomUUID(),phase:'ARCHIVED'});
  let row=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(key).first<Row>();
  if(!row){
    await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'ZOOM_CLASS_RESTORE_CYCLE','CLASS',?,? WHERE EXISTS(SELECT 1 FROM classes WHERE id=? AND status IN ('ARCHIVED','REMOVED')) ON CONFLICT(id) DO NOTHING").bind(key,actorId,classId,JSON.stringify(fresh()),classId).run();
    row=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(key).first<Row>();
  }
  if(!row)throw new Error('The archived Class restore cycle is unavailable.');
  if(JSON.parse(String(row.metadata)).phase==='RESTORED'){
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE' AND metadata=? AND EXISTS(SELECT 1 FROM classes WHERE id=? AND status IN ('ARCHIVED','REMOVED'))").bind(JSON.stringify(fresh()),key,row.metadata,classId).run();
    row=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(key).first<Row>();
  }
  const state=JSON.parse(String(row!.metadata));
  if(state.phase!=='ARCHIVED')throw new Error('The Class restore cycle changed.');
  return {...state,metadata:row!.metadata};
}

/** Every archived Zoom Class creates new resources. Provider receipts are durable;
 * mappings and Class activation are deferred until every slot/override succeeds. */
export async function verifyZoomClassRestore(classId:string,actedByAccountId:string){
  const db=getDb(),classRow=await activeClass(classId);
  if(!classRow)throw new Error('zoom_restore_class_missing');
  if(classRow.status==='ACTIVE')return {status:'MATCHED' as const,failures:[]};
  const slots=await db.prepare("SELECT ws.id AS class_slot_id,ws.weekday AS weekly_day,COALESCE(ws.start_date,?) AS start_date,ws.end_date,ws.start_time,ws.end_time,pm.provider_account_key AS expected_account,pm.external_resource_id AS expected_meeting FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.id").bind(classRow.start_date,classId).all<Row>();
  const desired=slots.results.length?slots.results:classRow.platform_type==='ZOOM'?[{...classRow,class_slot_id:null}]:[];
  if(!desired.length)return {status:'SKIPPED' as const,failures:[]};
  const owned=(await mappings(classId)).results,cycle=await classRestoreCycle(classId,actedByAccountId);
  const prepared:Awaited<ReturnType<typeof renewArchivedZoomSeries>>[]=[],failures:Row[]=[];
  // A Weekly Slot whose inclusive End Date has passed has no future Regular
  // lessons: Restore performs no provider work for it and keeps its mapping as-is.
  const today=currentMalaysiaDate();
  const endedSlotIds=desired.filter(rule=>rule.class_slot_id&&rule.end_date&&String(rule.end_date).slice(0,10)<today).map(rule=>String(rule.class_slot_id));
  // Bounded provider work; partial progress lives only in operation receipts.
  for(const rule of desired){
    if(rule.class_slot_id&&endedSlotIds.includes(String(rule.class_slot_id)))continue;
    const candidates=owned.filter(row=>(row.class_slot_id??null)===(rule.class_slot_id??null));
    const shared=candidates.length===0&&rule.expected_account&&rule.expected_meeting?owned.filter(row=>row.provider_account_key===rule.expected_account&&slotReferencesMeeting(rule.expected_meeting,row.zoom_meeting_id,rule.class_slot_id)):[];
    const existing=candidates.length===1?candidates[0]:shared.length===1?shared[0]:null;
    const identity={classSlotId:String(rule.class_slot_id??'legacy'),providerAccountKey:String(existing?.provider_account_key??rule.expected_account??'UNKNOWN')};
    let reason='';
    if(!existing)reason='ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS';
    else if(!['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'].includes(identity.providerAccountKey)||!/^\d+$/.test(String(existing.zoom_meeting_id))||!Number.isSafeInteger(Number(existing.zoom_meeting_id))||Number(existing.zoom_meeting_id)<=0||!existing.zoom_host_id)reason='ORIGINAL_MAPPING_INVALID';
    else if((rule.class_slot_id&&!rule.expected_account)||(rule.expected_account&&rule.expected_account!==existing.provider_account_key)||(rule.expected_meeting&&!slotReferencesMeeting(rule.expected_meeting,existing.zoom_meeting_id,rule.class_slot_id)))reason='ORIGINAL_MAPPING_CHANGED';
    if(reason){failures.push({...identity,status:'BLOCKED',reason});continue;}
    try{prepared.push(await renewArchivedZoomSeries(classRow,rule,existing!,actedByAccountId,cycle));}
    catch(error){safeLog('create_restore_series',classId,error);failures.push({...identity,status:'FAILED',phase:error&&typeof error==='object'&&'restorePhase' in error?String(error.restorePhase):'VERIFY_NEW_SERIES',operationId:String(cycle.generation),guardConflict:Boolean(error&&typeof error==='object'&&'restoreConflict' in error),...(error&&typeof error==='object'&&'restoreCode' in error?{restoreCode:String(error.restoreCode)}:{}),reason:error&&typeof error==='object'&&'restoreCode' in error&&error.restoreCode==='SAVED_HOST_UNAVAILABLE'?'SAVED_HOST_UNAVAILABLE':error instanceof ZoomApiError&&error.zoomCode!==3001&&error.status!==404?zoomRestoreFailureReason(error):'RESTORE_CREATION_FAILED',...(error instanceof ZoomApiError?{providerStatus:error.status,providerCode:error.zoomCode}:{})});}
  }
  if(failures.length)return {status:failures.some(row=>row.status==='BLOCKED')?'BLOCKED' as const:'FAILED' as const,failures};
  return {status:'MATCHED' as const,failures:[],prepared:{classRow,cycle,items:prepared,endedSlotCount:endedSlotIds.length}};
}

/** Atomic local publication. A NOT NULL audit guard rolls back every mapping
 * update if any frozen Class/slot/account/identity/cycle changed under the locks. */
export async function commitZoomClassRestore(classId:string,actorId:string,prepared:NonNullable<Awaited<ReturnType<typeof verifyZoomClassRestore>>['prepared']>){
  const db=getDb(),{classRow,cycle,items}=prepared,endedSlotCount=Number(prepared.endedSlotCount??0);
  const guardParts=["EXISTS(SELECT 1 FROM classes WHERE id=? AND status IN ('ARCHIVED','REMOVED') AND name=? AND subject=? AND COALESCE(teacher_id,'')=?)","EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE' AND metadata=?)","(SELECT COUNT(*) FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' AND platform_type='ZOOM')=?"];
  const values:unknown[]=[classId,classRow.name,classRow.subject,classRow.teacher_id??'',`zoom-class-cycle:${classId}`,cycle.metadata,classId,items.filter(item=>item.rule.class_slot_id).length+endedSlotCount];
  const groups=[{parts:guardParts,values}];
  const statements=[db.prepare('UPDATE classes SET id=id WHERE id=?').bind(classId)];
  for(const {rule,existing,identity} of items){
    const parts:string[]=[],bindings:unknown[]=[];
    if(rule.class_slot_id){
      statements.push(db.prepare('UPDATE class_weekly_slots SET id=id WHERE id=? AND class_id=?').bind(rule.class_slot_id,classId),db.prepare("UPDATE class_slot_provider_mappings SET id=id WHERE slot_id=? AND provider='ZOOM'").bind(rule.class_slot_id));
      parts.push("EXISTS(SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND COALESCE(ws.start_date,(SELECT start_date FROM classes WHERE id=ws.class_id))=? AND ws.start_time=? AND ws.end_time=? AND ws.weekday=? AND pm.provider_account_key=? AND (pm.external_resource_id IS NULL OR pm.external_resource_id=?))");
      bindings.push(rule.class_slot_id,classId,rule.start_date,rule.start_time,rule.end_time,rule.weekly_day,existing.provider_account_key,rule.expected_meeting ?? existing.zoom_meeting_id);
    }else{
      parts.push('EXISTS(SELECT 1 FROM classes WHERE id=? AND platform_type=\'ZOOM\' AND start_date=? AND start_time=? AND end_time=? AND weekly_day=?)');bindings.push(classId,rule.start_date,rule.start_time,rule.end_time,rule.weekly_day);
    }
    parts.push('NOT EXISTS(SELECT 1 FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=?)');bindings.push(identity.providerAccountKey,identity.zoomMeetingId);
    statements.push(db.prepare("UPDATE zoom_class_mappings SET class_id=class_id WHERE class_id=? AND (class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL)) AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'").bind(classId,existing.class_slot_id??null,existing.class_slot_id??null,existing.provider_account_key,existing.zoom_meeting_id));
    parts.push("EXISTS(SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND (class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL)) AND provider_account_key=? AND zoom_meeting_id=? AND zoom_host_id=? AND disposition='LINKED')");bindings.push(classId,existing.class_slot_id??null,existing.class_slot_id??null,existing.provider_account_key,existing.zoom_meeting_id,existing.zoom_host_id);
    groups.push({parts,values:bindings});
  }
  for(const group of groups)statements.push(db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,CASE WHEN ${group.parts.join(' AND ')} THEN 'ZOOM_CLASS_RESTORE_COMMIT' ELSE NULL END,'CLASS',?,?) ON CONFLICT(id) DO UPDATE SET action=excluded.action`).bind(`zoom-class-restore-commit:${classId}:${String(cycle.generation)}`,actorId,...group.values,classId,JSON.stringify({generation:cycle.generation})));
  for(const {rule,existing,identity,topic} of items){
    statements.push(db.prepare("UPDATE zoom_class_mappings SET disposition='IGNORED',updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'").bind(classId,existing.provider_account_key,existing.zoom_meeting_id),db.prepare("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)").bind(identity.providerAccountKey,identity.zoomMeetingId,classId,rule.class_slot_id??null,identity.zoomHostId,topic,actorId));
    if(rule.class_slot_id)statements.push(db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?").bind(identity.zoomMeetingId,rule.class_slot_id,identity.providerAccountKey));
  }
  statements.push(db.prepare("UPDATE classes SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ARCHIVED','REMOVED')").bind(classId),db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE' AND metadata=?").bind(JSON.stringify({generation:cycle.generation,phase:'RESTORED'}),`zoom-class-cycle:${classId}`,cycle.metadata));
  try{await db.batch(statements);}
  catch(error){
    // A lost COMMIT response or concurrent identical publication must reconcile
    // the whole authoritative local frame, never start another provider POST.
    try{
      const current=await activeClass(classId),saved=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(`zoom-class-cycle:${classId}`).first<Row>();
      const state=saved?JSON.parse(String(saved.metadata)):null;
      if(current?.status==='ACTIVE'&&state?.generation===cycle.generation&&state?.phase==='RESTORED'){
        let matches=true;
        for(const {rule,identity} of items){
          const mapping=await db.prepare("SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND (class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL)) AND provider_account_key=? AND zoom_meeting_id=? AND zoom_host_id=? AND disposition='LINKED' AND reconciliation_state='MATCHED'").bind(classId,rule.class_slot_id??null,rule.class_slot_id??null,identity.providerAccountKey,identity.zoomMeetingId,identity.zoomHostId).first();
          const slot=rule.class_slot_id?await db.prepare("SELECT 1 FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=? AND status='ACTIVE'").bind(rule.class_slot_id,identity.providerAccountKey,identity.zoomMeetingId).first():true;
          if(!mapping||!slot)matches=false;
        }
        if(matches)return;
      }
    }catch{/* retain uncertainty if authority is unavailable */}
    throw error;
  }
}

/** Explicit provider read. This is intentionally never called by schedule/page rendering. */
export type ZoomSlotExpiryStatus = "RELIABLE" | "UNKNOWN" | "NOT_RECURRING" | "MEETING_MISSING" | "NOT_LINKED" | "UNAVAILABLE";
export type ZoomSlotExpiryInspection = { classSlotId: string; providerAccountKey: string | null; meetingId: string | null; status: ZoomSlotExpiryStatus; expiryDate: string | null; source: string | null; reason: string | null };

/**
 * Read-only Zoom recurrence expiry for each active Zoom Weekly Slot of a Class.
 * Uses only the exact persisted account + meeting ID, issues GET requests only,
 * and writes nothing locally: no reconciliation state, mapping or lesson changes.
 */
export async function inspectZoomSlotSeriesExpiry(classId: string): Promise<ZoomSlotExpiryInspection[]> {
  const db = getDb();
  const [slots, linked] = await Promise.all([
    db.prepare(`SELECT ws.id,ws.weekday,pm.provider_account_key,pm.external_resource_id FROM class_weekly_slots ws
      LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
      WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>(),
    db.prepare("SELECT provider_account_key,zoom_meeting_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'").bind(classId).all<Row>(),
  ]);
  const targets = slots.results.map((slot) => {
    const slotId = String(slot.id);
    const account = slot.provider_account_key ? String(slot.provider_account_key) : null;
    const reference = slot.external_resource_id == null ? null : String(slot.external_resource_id);
    const matches = linked.results.filter((row) => account && String(row.provider_account_key) === account
      && ((reference !== null && slotReferencesMeeting(reference, row.zoom_meeting_id, slotId))
        || (String(row.class_slot_id ?? "") === slotId && (reference === null || reference === `slot:${slotId}`))));
    const meetingIds = [...new Set(matches.map((row) => String(row.zoom_meeting_id)))];
    return { slotId, weekday: Number(slot.weekday), account, meetingId: meetingIds.length === 1 && /^\d+$/.test(meetingIds[0]) ? meetingIds[0] : null };
  });
  // One GET per exact provider identity, shared by multi-weekday members of the same series.
  const meetings = new Map<string, Promise<{ meeting?: Row; status?: ZoomSlotExpiryStatus; reason?: string }>>();
  const load = (account: string, meetingId: string) => {
    const key = `${account}:${meetingId}`;
    if (!meetings.has(key)) meetings.set(key, (async () => {
      try {
        const token = await getZoomAccessToken(account as ZoomProviderAccountKey);
        const meeting = (await getZoomMeeting(account as ZoomProviderAccountKey, token, Number(meetingId), { showPreviousOccurrences: true })).data as unknown as Row;
        if (String(meeting.id) !== meetingId) return { status: "UNAVAILABLE" as const, reason: "IDENTITY_MISMATCH" };
        return { meeting };
      } catch (error) {
        if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) return { status: "MEETING_MISSING" as const, reason: "ZOOM_MEETING_NOT_FOUND" };
        safeLog("inspect_slot_expiry", classId, error);
        return { status: "UNAVAILABLE" as const, reason: "ZOOM_READ_FAILED" };
      }
    })());
    return meetings.get(key)!;
  };
  return Promise.all(targets.map(async (target): Promise<ZoomSlotExpiryInspection> => {
    const base = { classSlotId: target.slotId, providerAccountKey: target.account, meetingId: target.meetingId };
    if (!target.account || !target.meetingId) return { ...base, status: "NOT_LINKED", expiryDate: null, source: null, reason: "NO_EXACT_LINKED_MEETING" };
    const loaded = await load(target.account, target.meetingId);
    if (!loaded.meeting) return { ...base, status: loaded.status ?? "UNAVAILABLE", expiryDate: null, source: null, reason: loaded.reason ?? null };
    const expiry = zoomSlotSeriesExpiry(loaded.meeting, { weekday: target.weekday });
    return { ...base, status: expiry.status as ZoomSlotExpiryStatus, expiryDate: expiry.expiryDate, source: expiry.source, reason: expiry.reason };
  }));
}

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
  const [owned,receipts,archiveCycle]=await Promise.all([mappings(classId),db.prepare("SELECT metadata FROM audit_logs WHERE action='ZOOM_ARCHIVE_CLEANED' AND entity_type='CLASS' AND entity_id=?").bind(classId).all<Row>(),operation==='archive'?db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_RESTORE_CYCLE'").bind(`zoom-class-cycle:${classId}`).first<Row>():Promise.resolve(null)]);
  const cleaned=new Set(receipts.results.map(row=>String(row.metadata)));
  const result = await removeOwnedZoomMappings({
    mappings: owned.results,
    operation,
    alreadyCleaned: async(existing) => cleaned.has(archiveReceiptKey(classId,existing)),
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
      if (!cleaned.has(receipt)) {
        await db.prepare("INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata) VALUES (?,'ZOOM_ARCHIVE_CLEANED','CLASS',?,?)").bind(crypto.randomUUID(), classId, receipt).run();
        cleaned.add(receipt);
      }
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
  return {...result,...(operation==='archive'?{archiveMappings:owned.results,archiveCycleBefore:archiveCycle?.metadata??null}:{})};
}

async function occurrenceMapping(classId: string, classSlotId?: string) {
  const rows = classSlotId
    ? await getDb().prepare("SELECT m.provider_account_key,m.zoom_meeting_id,m.zoom_host_id,pm.slot_id AS class_slot_id FROM zoom_class_mappings m JOIN class_slot_provider_mappings pm ON pm.provider='ZOOM' AND pm.status='ACTIVE' AND pm.provider_account_key=m.provider_account_key AND (pm.external_resource_id=m.zoom_meeting_id OR pm.external_resource_id='zoom-series:'||m.zoom_meeting_id||':slot:'||pm.slot_id OR (pm.slot_id=m.class_slot_id AND pm.external_resource_id IS NULL)) JOIN class_weekly_slots ws ON ws.id=pm.slot_id AND ws.class_id=m.class_id WHERE m.class_id=? AND pm.slot_id=? AND m.disposition='LINKED' LIMIT 2").bind(classId,classSlotId).all<Row>()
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
export async function removeZoomClassOccurrence(classId: string, lessonDate: string, startTime: string, classSlotId?: string, replacementTarget?: {guard: ()=>Promise<boolean>;providerAccountKey:string;meetingId:string;hostId:string;occurrenceId:string}) {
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
        if(replacementTarget&&(String(response.data.id)!==replacementTarget.meetingId||response.data.host_id!==replacementTarget.hostId||providerAccountKey!==replacementTarget.providerAccountKey))throw new Error("zoom_original_identity_changed");
        return response.data;
      },
      beforeDelete: async (occurrenceId: string) => {
        if(replacementTarget&&(occurrenceId!==replacementTarget.occurrenceId||String(existing.zoom_meeting_id)!==replacementTarget.meetingId||!await replacementTarget.guard()))throw new Error("zoom_original_target_changed");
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

/** A restored occurrence owns a new one-off identity; its Weekly Slot series
 * and every sibling occurrence remain untouched. */
export async function restoreZoomClassOccurrence(classId:string,lessonDate:string,startTime:string,classSlotId?:string,endTime?:string,occurrenceId?:string,actorId?:string,replacementRecovery?:{replacementId:string;operationId:string}){
  if(!occurrenceId||!actorId||!endTime)return {status:"FAILED" as const,error:"Select the exact lesson and authorized restore operation."};
  const db=getDb();
  const lesson=await db.prepare("SELECT li.*,c.name AS class_name FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND li.class_id=? AND c.status='ACTIVE'").bind(occurrenceId,classId).first<Row>();
  if(!lesson||lesson.type!=='REGULAR'||String(lesson.class_slot_id??'')!==(classSlotId??'')||String(lesson.lesson_date)!==lessonDate||String(lesson.start_time).slice(0,5)!==startTime.slice(0,5)||String(lesson.end_time).slice(0,5)!==endTime.slice(0,5))return {status:"FAILED" as const,error:"The exact Zoom restore lesson is unavailable."};
  const existing=await occurrenceMapping(classId,classSlotId);
  if(!existing?.zoom_meeting_id)return {status:"FAILED" as const,error:"The exact Zoom account or old meeting identity is missing."};
  const guard=async()=>{
        if(Date.parse(`${lessonDate}T${startTime.slice(0,5)}:00+08:00`)<Date.now())return false;
        // These checks are independent. Keep them fresh at every provider
        // boundary while sharing one transaction instead of 3–4 connections.
        const checks=await db.batch([
          replacementRecovery?db.prepare("SELECT 1 FROM lesson_instances WHERE id=? AND class_id=? AND type='REPLACEMENT' AND status='CANCELLED' AND replaces_lesson_id=? AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=lesson_instances.id AND s.status IN ('OPEN','CLOSED'))").bind(replacementRecovery.replacementId,classId,occurrenceId):db.prepare("SELECT 1"),
          db.prepare("SELECT 1 FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.id=? AND li.class_id=? AND c.status='ACTIVE' AND (li.status IN ('CANCELLED','ACTIVE') OR (?=1 AND li.type='REGULAR' AND li.status='REPLACED')) AND li.lesson_date=? AND li.start_time=? AND li.end_time=? AND COALESCE(li.teacher_id,'')=? AND COALESCE(li.class_slot_id,'')=? AND li.type=? AND COALESCE(li.replaces_lesson_id,'')=? AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('OPEN','CLOSED')) AND (li.type!='REGULAR' OR NOT EXISTS(SELECT 1 FROM lesson_instances replacement WHERE replacement.replaces_lesson_id=li.id AND replacement.status!='CANCELLED'))").bind(occurrenceId,classId,replacementRecovery?1:0,lessonDate,lesson.start_time,lesson.end_time,lesson.teacher_id??'',lesson.class_slot_id??'',lesson.type,lesson.replaces_lesson_id??''),
          classSlotId?db.prepare("SELECT ws.start_time,ws.end_time,ws.status,COALESCE(ws.start_date,c.start_date) AS start_date,ws.end_date,ws.weekday,ws.platform_type FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id WHERE ws.id=? AND ws.class_id=?").bind(classSlotId,classId):db.prepare("SELECT * FROM classes WHERE id=?").bind(classId),
        ]);
        if(!checks[0].results.length||!checks[1].results.length)return false;
        const slot=classSlotId?checks[2].results[0] as Row|undefined:null;
        if(classSlotId&&(!slot||slot.status!=='ACTIVE'))return false;
        const schedule=slot??checks[2].results[0] as Row|undefined;
        // NULL slot dates inherit the Class date. Only add zero seconds when
        // comparing HH:mm with HH:mm:ss; a real time change still conflicts.
        if(!schedule||schedule.platform_type!=='ZOOM'||lessonDate<String(schedule.start_date)||(classSlotId&&schedule.end_date&&lessonDate>String(schedule.end_date).slice(0,10))||new Date(`${lessonDate}T00:00:00Z`).getUTCDay()!==Number(schedule[classSlotId?'weekday':'weekly_day'])||['start_time','end_time'].some(field=>String(schedule[field]).replace(/^(\d{2}:\d{2})$/, '$1:00')!==String(lesson[field]).replace(/^(\d{2}:\d{2})$/, '$1:00')))return false;
        const current=await occurrenceMapping(classId,classSlotId);
        return Boolean(current&&['provider_account_key','zoom_meeting_id','zoom_host_id'].every(key=>String(current[key]??'')===String(existing[key]??'')));
  };
  try{
    let supersededMeetingId:string|undefined;
    if(replacementRecovery){
      if(!await guard())throw Object.assign(new Error('The exact original Regular is no longer eligible for recovery.'),{restoreConflict:true});
      const previous=await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER'").bind(`zoom-restored-provider:${occurrenceId}`).first<Row>();
      const state=previous?JSON.parse(String(previous.metadata)) as Row:null;
      supersededMeetingId=state?(state.replacementRecoveryId===replacementRecovery.operationId?state.supersededMeetingId:state.meetingId) as string|undefined:undefined;
      if(lesson.status==='ACTIVE'&&state?.replacementRecoveryId!==replacementRecovery.operationId)throw new Error('The original Regular is already active outside this recovery operation; no new meeting was created.');
      if(state?.phase==='VERIFIED'&&state.replacementRecoveryId!==replacementRecovery.operationId){
        const linked=await db.prepare("SELECT 1 FROM lesson_instances WHERE id=? AND class_id=? AND type='REPLACEMENT' AND status='CANCELLED' AND replaces_lesson_id=?").bind(replacementRecovery.replacementId,classId,occurrenceId).first();
        if(lesson.status!=='REPLACED'||!linked)throw new Error('The original Regular is no longer eligible for a new recovery generation.');
        await cancelRestoredZoomProvider(occurrenceId);
      }
    }
    const identity=await createFreshZoomRestoreMeeting({key:`zoom-restored-provider:${occurrenceId}`,entityId:occurrenceId,entityType:'LESSON_INSTANCE',singleRegularRestore:true,classId,actorId,replacementRecoveryId:replacementRecovery?.operationId,supersededMeetingId,providerAccountKey:String(existing.provider_account_key),oldMeetingId:String(existing.zoom_meeting_id),oldHostId:existing.zoom_host_id?String(existing.zoom_host_id):undefined,
      input:{topic:`${String(lesson.class_name)} · Regular Lesson`,startTime:`${lessonDate}T${startTime.slice(0,5)}:00`,duration:(minutes(endTime)-minutes(startTime)+1440)%1440||1440,timezone:MALAYSIA_TIMEZONE},
      guard:guard});
    return {status:"MATCHED" as const,...identity};
  }catch(error){safeLog('restore_occurrence',classId,error);return {status:"FAILED" as const,...(error&&typeof error==='object'&&'restoreConflict' in error?{code:'LESSON_RESTORE_CONFLICT'}:{}),error:error instanceof ZoomApiError?`Zoom meeting creation or verification failed (HTTP ${error.status}). The lesson remains cancelled; retry Restore safely.`:error instanceof Error?error.message:"Zoom Restore remains incomplete."};}
}
