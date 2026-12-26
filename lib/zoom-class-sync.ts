import { retireAutoArchiveStatement } from "@/lib/class-auto-archive";
import { isZoomProviderAccountKey, zoomAccountRequiresHostIdentity } from "@/lib/zoom-provider-accounts.mjs";
import { normalizeZoomMeeting, zoomImportMutationId } from "@/lib/zoom-import.mjs";
import {createFreshZoomRestoreMeeting,cancelRestoredZoomProvider} from "@/lib/zoom-restore-provider";
import { zoomRestoreFailureReason } from "@/lib/class-lifecycle-feedback.mjs";
import { getDb } from "@/lib/server-auth";
import type { ApplicationDatabase } from "@/lib/database";
import { createZoomMeeting, deleteZoomMeeting, deleteZoomMeetingOccurrence, getZoomAccessToken, getZoomMeeting, listZoomMeetings, patchZoomMeetingOccurrence, resolveZoomMeetingHost, updateZoomMeeting, ZOOM_ACCOUNT_1, ZOOM_ACCOUNT_2, type CreateZoomMeetingInput, type ZoomProviderAccountKey, ZoomApiError, ZoomHostConfigurationError } from "@/lib/zoom-api";
import { validateZoomWeeklyMeeting, zoomSlotSeriesExpiry, zoomWeeklyRecurrence } from "@/lib/zoom-recurrence.mjs";
import { isZoomResourceAbsent, removeExactZoomOccurrence, removeOwnedZoomMappings, removeFutureZoomOccurrences, zoomCleanupErrorCode, selectOccurrenceMapping } from "@/lib/zoom-class-lifecycle.mjs";
import { shouldReconcileZoomSlot } from "@/lib/zoom-slot-reconciliation.mjs";
import { lessonsAfter, newMeetingPeriod, ownerOn, partOver, planSharedMeeting, seriesDates, verifySharedSeries, weeklyResetWork } from "@/lib/zoom-shared-meeting.mjs";
import { followLastLesson, KeptLessonError, keptLessonIssue, loadKeptLessons, putBackKeptLessons, retimeOfflineOriginals, withoutKeptLessons } from "@/lib/zoom-kept-lessons";
import { alignOccurrenceOverrides, OVERRIDE_ACTION, overrideKey, type OverrideSpec, type OverrideState } from "@/lib/zoom-occurrence-overrides";
import { ZOOM_ACCOUNT_MIGRATION_ACTION, isOpenZoomAccountMigration, zoomAccountMigrationAgenda, zoomAccountMigrationId, zoomMigrationIssueSummary, zoomMigrationMeetingIssues, zoomScheduleIssues, TARRAN_OLD_ZOOM_MEETING, TARRAN_MISROUTED_ZOOM_MEETING } from "@/lib/zoom-account-migration.mjs";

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
    if (zoomAccountRequiresHostIdentity(providerAccountKey)) {
      const meeting = (await getZoomMeeting(providerAccountKey, token, meetingId)).data;
      if (!row.zoom_host_id || meeting.host_id !== row.zoom_host_id || String(meeting.id) !== String(row.zoom_meeting_id)) throw new Error("zoom_meeting_identity_changed");
    }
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
  if (!isZoomProviderAccountKey(account) || !/^\d+$/.test(String(mapping.zoom_meeting_id)) || !Number.isSafeInteger(meetingId) || meetingId <= 0) throw new Error("zoom_meeting_identity_invalid");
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
  if (zoomAccountRequiresHostIdentity(account) && !String(source.hostId ?? "").trim()) throw new Error("The imported Zoom host is required. Refresh Import from Zoom before retrying.");
  const token = await getZoomAccessToken(account);
  const { host } = await resolveZoomMeetingHost(account, token);
  const meeting = (await getZoomMeeting(account, token, Number(meetingId))).data;
  if (String(meeting.id) !== meetingId || source.hostId !== host.id || meeting.host_id !== host.id) throw new Error("The imported Zoom meeting identity changed. Refresh Import from Zoom before retrying.");
  const preview = normalizeZoomMeeting(meeting, "", account);
  // Import works like Add Class: every active Zoom row on the imported account
  // joins this exact meeting, whatever its weekday, time or dates. After the
  // save the meeting is scheduled from those rows (same meeting ID, no new
  // meeting). Rows on another Zoom account keep their own meetings.
  const imported = slots.filter(slot => slot.status === "ACTIVE" && slot.platformType === "ZOOM" && slot.providerAccountKey === account);
  const oneTimeFits = imported.length === 1 && imported.every(slot => Number(slot.weekday) === Number(preview.weeklyDays[0])
    && preview.startTime === slot.startTime && preview.endTime === slot.endTime
    // A one-time meeting imports only as one slot bounded to its exact date.
    && String(slot.startDate) === String(preview.startDate) && String(slot.endDate ?? "") === String(preview.startDate));
  if (!preview.supported || !imported.length || (preview.oneTime && !oneTimeFits)) throw new Error("The imported Zoom schedules no longer match the selected meeting. Refresh Import from Zoom and review its schedules.");
  return { account, meetingId, meeting, slots: imported, oneTime: Boolean(preview.oneTime) };
}

const SCHEDULE_NOT_CONFIRMED = "zoom_schedule_not_confirmed:";

/** Edit Date/Time: after a PATCH, read the same meeting back and verify identity and the saved schedule. */
async function verifyPatchedSchedule(account: ZoomProviderAccountKey, token: string, mapping: Row, slots: Row[], input: ReturnType<typeof slotProviderInput>) {
  const verified = (await getZoomMeeting(account, token, Number(mapping.zoom_meeting_id))).data as unknown as Row;
  if (String(verified.id) !== String(mapping.zoom_meeting_id) || verified.host_id !== mapping.zoom_host_id) throw new Error("zoom_meeting_identity_changed");
  const issues = zoomScheduleIssues(verified, { account, topic: input.topic, duration: input.duration, startTime: String(slots[0].start_time).slice(0,5),
    weeklyDays: input.recurrence.weeklyDays, startDates: slots.map(slot => String(slot.start_date)) });
  if (issues.schedule.length) throw new Error(`${SCHEDULE_NOT_CONFIRMED}${zoomMigrationIssueSummary(issues)}`);
}

/** Only allowlisted diagnostics leave the provider boundary. Never expose URLs or credentials. */
function syncFailure(error: unknown) {
  if (error instanceof ZoomHostConfigurationError) return { code: "HOST_CONFIGURATION", message: error.message };
  if (error instanceof ZoomApiError) {
    if (error.status === 404 || error.zoomCode === 3001) return { code: "PROVIDER_MISSING", message: "The original meeting is unavailable on its saved Zoom account. No replacement meeting was created." };
    if (error.status === 401 || error.status === 403) return { code: "PROVIDER_ACCESS_DENIED", message: "Zoom denied access to the saved meeting account. Check the account authorization." };
    if (error.status === 429) return { code: "PROVIDER_RATE_LIMITED", message: "Zoom is rate limiting requests. The original association is retained; retry later." };
    return { code: "PROVIDER_REQUEST_FAILED", message: "Zoom could not complete the request. The original association is retained; retry after checking the account connection." };
  }
  if (error instanceof KeptLessonError) return { code: "KEPT_LESSON", message: error.message };
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith(SCHEDULE_NOT_CONFIRMED)) {
    // Built by zoomMigrationIssueSummary: allowlisted field names and minute counts only.
    const detail = message.slice(SCHEDULE_NOT_CONFIRMED.length);
    return { code: "PROVIDER_VERIFICATION_FAILED", message: `Zoom returned a meeting that does not match the saved schedule (${/^[a-z_0-9 :;,/]+$/i.test(detail) ? detail : "schedule"}). The original association is retained.` };
  }
  if (message === "zoom_shared_addition_busy") return { code: "SHARED_SERIES_BUSY", message: "A lesson or another operation is using the shared Zoom series. Retry after it is resolved; no new meeting was created." };
  if (message === "zoom_occurrence_override_unverified") return { code: "SHARED_OCCURRENCE_UNVERIFIED", message: "Some lessons of the shared Zoom meeting could not be moved or removed yet. Retry Zoom setup; the meeting and its link are unchanged." };
  if (message === "zoom_shared_addition_unverified") return { code: "SHARED_SERIES_UNVERIFIED", message: "The shared Zoom extension could not be verified without risking existing occurrences or expiry. Review the existing series before retrying; no new meeting was created." };
  if (message === "zoom_shared_meeting_schedule_conflict") return { code: "SHARED_SCHEDULE_CONFLICT", message: "Slots sharing one Zoom meeting must have the same start and end time. Review the Weekly Slots before retrying." };
    if (message === "zoom_meeting_identity_changed" || message.startsWith("The imported Zoom meeting identity changed")) return { code: "IDENTITY_CHANGED", message: "The original Zoom meeting identity or host changed. Review the saved account and meeting before retrying." };
  return { code: "UNCONFIRMED", message: "Zoom setup could not be verified. The original association is retained; review the saved account and meeting before retrying." };
}

type SlotSyncResult = { ok: boolean; meetingId?: string; providerAccountKey?: string; classSlotId?: string; skipped?: boolean; failureReason?: string };
/** scheduleWarning: the committed target meeting's schedule differs from the saved one. Non-blocking; nothing is PATCHed for it. */
export type ZoomAccountMigrationResult = { id: string; status: "COMMITTED" | "FAILED"; fromAccount: string; fromMeetingId: string; toAccount: string; meetingId?: string; slotIds: string[]; oldMeetingRetained: true; failureReason?: string; scheduleWarning?: string };

export class ZoomMigrationError extends Error {}

async function openZoomAccountMigrations(classId: string) {
  const rows = await getDb().prepare("SELECT id,metadata FROM audit_logs WHERE action=? AND entity_type='CLASS' AND entity_id=? ORDER BY id")
    .bind(ZOOM_ACCOUNT_MIGRATION_ACTION, classId).all<Row>();
  return rows.results.map(row => ({ id: String(row.id), raw: String(row.metadata), state: JSON.parse(String(row.metadata)) as Row })).filter(row => isOpenZoomAccountMigration(row.state));
}

/** Compare-and-swap one migration phase. A concurrent retry loses instead of acting twice. */
async function saveMigrationState(id: string, before: string, after: Row) {
  const next = JSON.stringify(after);
  const result = await getDb().prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?").bind(next, id, ZOOM_ACCOUNT_MIGRATION_ACTION, before).run();
  if (Number(result.meta.changes) !== 1) throw new ZoomMigrationError("This Zoom account migration is already being processed. Refresh before retrying; no additional meeting was created.");
  return next;
}

/** Provider steps of one migration, named so a failure says which Zoom call failed. */
const MIGRATION_STEPS = {
  prepare: "check the saved schedule", token: "sign in to the target Zoom account", host_list: "list hosts on the target Zoom account",
  inspect_source: "verify the misrouted meeting", create: "create the new meeting", find_created: "find the new meeting", read_back: "read back the new meeting",
  commit: "switch the Class to the new meeting",
} as const;
type MigrationStep = keyof typeof MIGRATION_STEPS;

function migrationFailure(error: unknown, step: MigrationStep = "prepare") {
  if (error instanceof ZoomMigrationError || error instanceof ZoomHostConfigurationError) return error.message;
  if (error instanceof ZoomApiError) {
    // Numbers only: never provider text, IDs, links or credentials.
    const detail = ` (step: ${MIGRATION_STEPS[step]}; HTTP ${error.status}${error.zoomCode === null ? "" : `, Zoom code ${error.zoomCode}`})`;
    if (error.status === 401 || error.status === 403) return `Zoom denied access to the target account${detail}. The original meeting and association are retained.`;
    if (error.status === 429) return `Zoom is rate limiting the target account${detail}. The original meeting and association are retained; retry later.`;
    return `Zoom could not complete the migration request${detail}. The original meeting and association are retained; retry safely, no duplicate meeting will be created.`;
  }
  const message = error instanceof Error ? error.message : "";
  if (message === "zoom_shared_meeting_schedule_conflict") return syncFailure(error).message;
  if (message.startsWith("zoom_migration_not_confirmed:")) return `The new Zoom meeting does not match the saved schedule (${message.slice("zoom_migration_not_confirmed:".length)}). The original association is retained; retry safely.`;
  return "The Zoom account migration could not be verified. The original meeting and association are retained.";
}

/** One guard row per condition: a false condition inserts a NULL action and aborts the batch. */
function migrationGuard(db: ReturnType<typeof getDb>, id: string, actorId: string, sql: string, values: unknown[], classId: unknown, migrationId: string) {
  return db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,CASE WHEN ${sql} THEN 'ZOOM_ACCOUNT_MIGRATION_GUARD' ELSE NULL END,'CLASS',?,?)`)
    .bind(id, actorId, ...values, classId, JSON.stringify({ migrationId }));
}

/**
 * Recovery for an existing migrated Class: BrightPath already points at the
 * exact target meeting this receipt created, but the receipt never reached
 * COMMITTED and the Weekly Schedule still shows Sync failed. Read the meeting
 * back (GET only), then commit the receipt and re-enable the slot pointers in
 * one guarded transaction. Never POSTs, PATCHes or deletes either meeting and
 * never rewrites the valid target mapping's account, meeting or host.
 */
async function completeAppliedZoomMigration(id: string, raw: string, state: Row, applied: Row, slots: Row[], expected: Row & { startDates: string[] }, anchorSlotId: string, token: string, actorId: string, onRequest: () => void) {
  const to = String(state.toAccount) as ZoomProviderAccountKey, meetingId = String(state.meetingId), hostId = String(state.hostId);
  onRequest();
  const meeting = (await getZoomMeeting(to, token, Number(meetingId))).data as unknown as Row;
  const issues = zoomMigrationMeetingIssues(meeting, { ...expected, meetingId, hostId });
  if (issues.identity.length) throw new ZoomMigrationError(`The linked Zoom meeting on the target account could not be verified (${zoomMigrationIssueSummary(issues)}). Nothing was changed; the saved mapping and both meetings are retained.`);
  const db = getDb(), commitId = crypto.randomUUID(), classId = applied.class_id;
  const anchor = slots.some(slot => slot.class_slot_id === applied.class_slot_id) ? String(applied.class_slot_id) : anchorSlotId;
  const committed = JSON.stringify({ ...state, phase: "COMMITTED", joinUrl: String(meeting.join_url), verifiedAt: new Date().toISOString(), committedAt: new Date().toISOString(), committedBy: actorId, oldMeetingRetained: true, reconciledFromPhase: String(state.phase) });
  await db.batch([
    db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?").bind(committed, id, ZOOM_ACCOUNT_MIGRATION_ACTION, raw),
    migrationGuard(db, `${commitId}:0`, actorId, "EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND action=? AND metadata=?) AND EXISTS (SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND COALESCE(zoom_host_id,'')=? AND disposition='LINKED') AND NOT EXISTS (SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED')",
      [id, ZOOM_ACCOUNT_MIGRATION_ACTION, committed, classId, to, meetingId, hostId, classId, String(state.fromAccount), String(state.fromMeetingId)], classId, id),
    db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'")
      .bind(actorId, classId, to, meetingId),
    // Only pointers that already name this account are re-enabled; any other pointer is left for review.
    ...slots.map(slot => db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=?")
      .bind(String(slot.class_slot_id) === anchor ? meetingId : `zoom-series:${meetingId}:slot:${String(slot.class_slot_id)}`, slot.class_slot_id, to)),
  ]);
  console.info("zoom_class_account_migration_reconciled", { classId: String(classId), fromAccount: String(state.fromAccount), fromMeetingId: String(state.fromMeetingId), toAccount: to, zoomMeetingId: meetingId, reconciledFromPhase: String(state.phase), slotCount: slots.length, scheduleWarnings: issues.schedule });
  return { meetingId, scheduleWarning: issues.schedule.length ? zoomMigrationIssueSummary(issues) : undefined };
}

/**
 * Switch Zoom Account (Copy & Switch, Decision Log 2026-11-30). One path for
 * Class Save, Retry and Migration Center: create (or reuse) the target
 * meeting from the latest saved Weekly Schedule, read it back and verify its
 * strict identity (account + resolved host + meeting ID + operation marker),
 * then swap the mapping in one guarded transaction. Schedule differences on
 * the target are a non-blocking scheduleWarning and are never PATCHed here;
 * a later Edit Date/Time PATCHes the linked meeting as usual. The original
 * meeting is never PATCHed, deleted or cancelled, and BrightPath keeps
 * pointing at it until the swap commits. Every phase is recorded before the
 * next provider call, so a retry resumes the same operation and never POSTs
 * a second meeting. RECOVER_HOST (explicit pilot recovery) stays strict:
 * any schedule difference blocks the commit.
 */
async function migrateZoomClassAccount(receipt: { id: string; raw: string; state: Row }, desired: Row[], existing: Row[], actorId: string, onRequest: () => void, mode?: "RECOVER_HOST"): Promise<ZoomAccountMigrationResult> {
  let { raw, state } = receipt;
  const from = String(state.fromAccount), to = String(state.toAccount) as ZoomProviderAccountKey;
  const slotIds = (state.slotIds as string[]).map(String);
  const base = { id: receipt.id, fromAccount: from, fromMeetingId: String(state.fromMeetingId), toAccount: to, slotIds, oldMeetingRetained: true as const };
  const hostRecovery = mode === "RECOVER_HOST" || state.createdHostRecovery === true;
  const retainedMeetingIds = [String(state.wrongMeetingId ?? base.fromMeetingId), base.fromMeetingId, ...(hostRecovery ? [TARRAN_OLD_ZOOM_MEETING] : [])];
  let step: MigrationStep = "prepare";
  // Numbers and reason codes only (resolveZoomMeetingDuration); logged with the outcome.
  let durationDiagnostics: unknown = null;
  try {
    if ((from === to && !hostRecovery) || !isZoomProviderAccountKey(from) || !isZoomProviderAccountKey(to)) throw new ZoomMigrationError("The Zoom account migration identity is invalid. The original association is retained.");
    const owner = existing.find(row => row.provider_account_key === from && String(row.zoom_meeting_id) === String(state.fromMeetingId));
    // The swap may already be applied while the receipt stayed open (a concurrent
    // retry rewrote it, or the commit response was lost). Only the exact meeting
    // and host this receipt recorded on the target account count as applied.
    const applied = owner || !state.meetingId || !state.hostId ? undefined
      : existing.find(row => row.provider_account_key === to && String(row.zoom_meeting_id) === String(state.meetingId) && String(row.zoom_host_id ?? "") === String(state.hostId));
    if (!owner && !applied) throw new ZoomMigrationError("The original Zoom meeting mapping changed. Refresh Class details before retrying; nothing was migrated.");
    const slots = desired.filter(slot => slotIds.includes(String(slot.class_slot_id)));
    if (slots.length !== slotIds.length || slots.some(slot => slot.provider_account_key !== to)) throw new ZoomMigrationError("The Weekly Schedule's Zoom account changed again. Refresh Class details before retrying; the original association is retained.");
    if (hostRecovery && (!owner || slots.some(slot => slot.provider_mapping_status !== (state.createdHostRecovery ? "DISABLED" : "ACTIVE")
      || !slotReferencesMeeting(slot.external_resource_id, state.fromMeetingId, slot.class_slot_id)))) {
      throw new ZoomMigrationError("The misrouted meeting no longer owns the saved Weekly Schedules. Review the mapping before retrying.");
    }
    if (slots.some(slot => String(slot.start_time).slice(0,5) !== String(slots[0].start_time).slice(0,5) || String(slot.end_time).slice(0,5) !== String(slots[0].end_time).slice(0,5))) throw new Error("zoom_shared_meeting_schedule_conflict");
    const ordered = [...slots].sort((a,b) => String(a.start_date).localeCompare(String(b.start_date)) || String(a.class_slot_id).localeCompare(String(b.class_slot_id)));
    const scheduled = slotProviderInput(ordered[0]);
    const input: CreateZoomMeetingInput & { recurrence: NonNullable<CreateZoomMeetingInput["recurrence"]> } = { ...scheduled, recurrence: { ...scheduled.recurrence, type: 2,
      weeklyDays: [...new Set(slots.map(slot => Number(slot.weekday) + 1))].sort((a,b) => a-b).join(",") } };
    const agenda = zoomAccountMigrationAgenda(String(state.operationId));
    const expected = { agenda, account: to, topic: input.topic, duration: input.duration, startTime: String(ordered[0].start_time).slice(0,5), weeklyDays: input.recurrence.weeklyDays, startDates: slots.map(slot => String(slot.start_date)) };
    step = "token";
    const token = await getZoomAccessToken(to);
    step = "host_list";
    onRequest();
    const { host } = await resolveZoomMeetingHost(to, token, { savedHostId: state.hostId ? String(state.hostId) : undefined });
    if (state.hostId && state.hostId !== host.id) {
      throw new ZoomMigrationError("The pending migration's saved host differs from the configured Zoom host. Review the existing target before retrying.");
    }
    step = "read_back";
    if (applied) return { ...base, status: "COMMITTED", ...await completeAppliedZoomMigration(receipt.id, raw, state, applied, slots, expected, String(ordered[0].class_slot_id), token, actorId, onRequest) };
    if (!owner) throw new ZoomMigrationError("The original Zoom meeting mapping changed. Refresh Class details before retrying; nothing was migrated.");
    if (state.phase === "READY") {
      if (hostRecovery) {
        step = "inspect_source";
        onRequest();
        const misrouted = (await getZoomMeeting(to, token, Number(state.wrongMeetingId ?? state.fromMeetingId))).data;
        if (String(misrouted.id) !== String(state.wrongMeetingId ?? state.fromMeetingId) || misrouted.host_id !== (state.wrongHostId ?? state.fromHostId) || misrouted.host_id === host.id) {
          throw new ZoomMigrationError("The current Zoom meeting is no longer confirmed as misrouted. Review its host before retrying.");
        }
      }
      state = { ...state, phase: "CREATING", hostId: host.id };
      raw = await saveMigrationState(receipt.id, raw, state);
      try {
        step = "create";
        onRequest();
        const created = await createZoomMeeting(to, token, host.id, { ...input, agenda });
        if (!Number.isSafeInteger(Number(created.data.id)) || Number(created.data.id) <= 0 || retainedMeetingIds.includes(String(created.data.id))) throw new ZoomMigrationError("Zoom did not return a new meeting identity. The migration remains pending verification; no duplicate will be created.");
        state = { ...state, phase: "CREATED", meetingId: String(created.data.id) };
        raw = await saveMigrationState(receipt.id, raw, state);
      } catch (error) {
        // Only an explicit provider rejection proves nothing was created.
        if (error instanceof ZoomApiError && [400, 401, 403, 404, 422, 429].includes(error.status)) {
          const ready: Row = { ...state, phase: "READY" };
          delete ready.hostId;
          await saveMigrationState(receipt.id, raw, ready).catch(() => undefined);
        }
        throw error;
      }
    }
    if (state.phase === "CREATING") {
      // A lost POST response: find the meeting by this operation's marker. Absence never permits another POST.
      step = "find_created";
      const matches: Row[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 10; page++) {
        onRequest();
        const response = await listZoomMeetings(to, token, String(state.hostId), pageToken);
        matches.push(...(response.data.meetings as unknown as Row[]).filter(meeting => meeting.agenda === agenda));
        pageToken = response.data.nextPageToken;
        if (!pageToken) break;
      }
      if (pageToken || matches.length !== 1) throw new ZoomMigrationError("The new Zoom meeting is still pending verification on the target account. Retry later; no duplicate meeting will be created.");
      state = { ...state, phase: "CREATED", meetingId: String(matches[0].id) };
      raw = await saveMigrationState(receipt.id, raw, state);
    }
    const meetingId = Number(state.meetingId);
    if (retainedMeetingIds.includes(String(state.meetingId))) throw new ZoomMigrationError("The replacement must have its own meeting ID. Both existing meetings are retained.");
    step = "read_back";
    onRequest();
    let meeting: Row;
    try { meeting = (await getZoomMeeting(to, token, meetingId)).data as unknown as Row; }
    catch (error) {
      // The recorded new meeting is gone (3001 proves absence): start a fresh create on the next retry.
      if (!hostRecovery && error instanceof ZoomApiError && error.zoomCode === 3001) {
        const ready: Row = { ...state, phase: "READY", operationId: crypto.randomUUID(), missingMeetingIds: [...((state.missingMeetingIds as string[] | undefined) ?? []), String(meetingId)] };
        delete ready.hostId; delete ready.meetingId;
        await saveMigrationState(receipt.id, raw, ready);
        throw new ZoomMigrationError("The new Zoom meeting is no longer on the target account. Retry to create a verified replacement; the original association is retained.");
      }
      throw error;
    }
    const issues = zoomMigrationMeetingIssues(meeting, { ...expected, meetingId: state.meetingId, hostId: state.hostId });
    durationDiagnostics = issues.duration;
    if (issues.identity.length) throw new ZoomMigrationError(`The new Zoom meeting identity could not be verified (${issues.identity.join(", ")}). It was not linked; the original association is retained.`);
    if (hostRecovery && issues.schedule.length) throw new Error(`zoom_migration_not_confirmed:${zoomMigrationIssueSummary(issues)}`);
    const scheduleWarning = issues.schedule.length ? zoomMigrationIssueSummary(issues) : undefined;
    state = { ...state, phase: "VERIFIED", joinUrl: String(meeting.join_url), verifiedAt: new Date().toISOString() };
    raw = await saveMigrationState(receipt.id, raw, state);
    // Swap the association only if the verified local frame is unchanged.
    step = "commit";
    const db = getDb(), commitId = crypto.randomUUID();
    const anchor = slots.some(slot => slot.class_slot_id === owner.class_slot_id) ? String(owner.class_slot_id) : String(ordered[0].class_slot_id);
    const committed = JSON.stringify({ ...state, phase: "COMMITTED", committedAt: new Date().toISOString(), committedBy: actorId, oldMeetingRetained: true });
    const guards: { sql: string; values: unknown[] }[] = [
      { sql: "EXISTS (SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND COALESCE(zoom_host_id,'')=? AND disposition='LINKED') AND NOT EXISTS (SELECT 1 FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=?) AND EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND action=? AND metadata=?)",
        values: [owner.class_id, from, String(owner.zoom_meeting_id), String(owner.zoom_host_id ?? ""), to, String(state.meetingId), receipt.id, ZOOM_ACCOUNT_MIGRATION_ACTION, committed] },
      ...slots.map(slot => ({ sql: "EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND ws.weekday=? AND ws.start_date=? AND ws.start_time=? AND ws.end_time=? AND pm.provider_account_key=?)",
        values: [slot.class_slot_id, owner.class_id, slot.weekday, slot.start_date, slot.start_time, slot.end_time, to] })),
    ];
    if (hostRecovery) {
      guards.push({ sql: "EXISTS (SELECT 1 FROM classes WHERE id=? AND status='ACTIVE')", values: [owner.class_id] });
      for (const slot of slots) guards.push({
        sql: "EXISTS (SELECT 1 FROM class_slot_provider_mappings WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=? AND status=?)",
        values: [slot.class_slot_id, to, slot.external_resource_id, state.createdHostRecovery ? 'DISABLED' : 'ACTIVE'],
      });
    }
    // The receipt is written first, so it is locked for the rest of the
    // transaction and a concurrent retry cannot rewrite it between the guard
    // and the swap (PostgreSQL READ COMMITTED). The guard then proves it landed.
    await db.batch([
      db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?").bind(committed, receipt.id, ZOOM_ACCOUNT_MIGRATION_ACTION, raw),
      ...guards.map((guard, index) => migrationGuard(db, `${commitId}:${index}`, actorId, guard.sql, guard.values, owner.class_id, receipt.id)),
      db.prepare("UPDATE zoom_class_mappings SET provider_account_key=?,zoom_meeting_id=?,zoom_host_id=?,class_slot_id=?,zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'")
        .bind(to, String(state.meetingId), String(state.hostId), anchor, input.topic, actorId, owner.class_id, from, String(owner.zoom_meeting_id)),
      ...slots.map(slot => db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
        .bind(to, String(slot.class_slot_id) === anchor ? String(state.meetingId) : `zoom-series:${String(state.meetingId)}:slot:${String(slot.class_slot_id)}`, slot.class_slot_id)),
    ]);
    console.info("zoom_class_account_migrated", { classId: String(owner.class_id), fromAccount: from, fromMeetingId: String(owner.zoom_meeting_id), toAccount: to, zoomMeetingId: String(state.meetingId), slotCount: slots.length, oldMeetingRetained: true, scheduleWarnings: issues.schedule, ...(issues.schedule.includes("duration") ? { durationDiagnostics } : {}) });
    return { ...base, status: "COMMITTED", meetingId: String(state.meetingId), ...(scheduleWarning ? { scheduleWarning } : {}) };
  } catch (error) {
    console.error("zoom_class_account_migration_failed", { migrationId: receipt.id, fromAccount: from, toAccount: to, phase: String(state.phase), step, errorName: error instanceof Error ? error.name : typeof error, ...(error instanceof ZoomApiError ? { providerStatus: error.status, providerCode: error.zoomCode } : {}), ...(durationDiagnostics ? { durationDiagnostics } : {}) });
    return { ...base, status: "FAILED", ...(state.meetingId ? { meetingId: String(state.meetingId) } : {}), failureReason: migrationFailure(error, step) };
  }
}

/** The Class's ACTIVE Zoom Weekly Schedules and LINKED slot mappings, as the migration engine reads them. */
async function zoomMigrationFrame(classId: string) {
  const db = getDb();
  const desired = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.start_time,ws.end_time,ws.platform_type,ws.status,
    c.id AS class_id,c.name,c.subject,pm.provider_account_key,pm.status AS provider_mapping_status,pm.external_resource_id
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
    ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>();
  const linked = await db.prepare("SELECT class_id,provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,zoom_topic_snapshot,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Row>();
  return { desired: desired.results, linked: linked.results };
}

/** Recovery for the second pilot whose original mapping is still on Account 2. */
export async function recoverCreatedZoomHost(classId: string, actorId: string) {
  const from = "ZOOM_ACCOUNT_2", to = "ZOOM_ACCOUNT_4";
  const oldMeetingId = "82704222860", wrongMeetingId = "83637823619";
  const id = zoomAccountMigrationId(classId, from, oldMeetingId, to);
  const row = await getDb().prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=? AND entity_type='CLASS' AND entity_id=?")
    .bind(id, ZOOM_ACCOUNT_MIGRATION_ACTION, classId).first<Row>();
  let raw = String(row?.metadata);
  let state = row && JSON.parse(raw) as Row;
  if (!state || state.classId !== classId || state.fromAccount !== from || state.toAccount !== to
    || state.fromMeetingId !== oldMeetingId || !Array.isArray(state.slotIds) || !state.slotIds.length
    || (!state.createdHostRecovery && (state.phase !== "CREATED" || state.meetingId !== wrongMeetingId || !state.hostId))) {
    throw new ZoomMigrationError("This Class does not have the expected CREATED migration receipt.");
  }
  const frame = await zoomMigrationFrame(classId);
  if (state.createdHostRecovery && state.phase === "COMMITTED") {
    if (!frame.linked.some(mapping => mapping.provider_account_key === to && mapping.zoom_meeting_id === state!.meetingId && mapping.zoom_host_id === state!.hostId)) {
      throw new ZoomMigrationError("The recovered Zoom mapping changed.");
    }
    return { status: "COMMITTED" as const, meetingId: String(state.meetingId) };
  }
  const owner = frame.linked.find(mapping => mapping.provider_account_key === from
    && mapping.zoom_meeting_id === oldMeetingId && mapping.zoom_host_id === state!.fromHostId);
  const slots = frame.desired.filter(slot => (state!.slotIds as string[]).includes(String(slot.class_slot_id)));
  if ((await activeClass(classId))?.status !== "ACTIVE" || !owner || slots.length !== state.slotIds.length
    || slots.some(slot => slot.provider_account_key !== to || slot.provider_mapping_status !== "DISABLED"
      || !slotReferencesMeeting(slot.external_resource_id, oldMeetingId, slot.class_slot_id))) {
    throw new ZoomMigrationError("The original Class mapping or Weekly Slot pointers changed.");
  }
  if (!state.createdHostRecovery) {
    const token = await getZoomAccessToken(to);
    const { host } = await resolveZoomMeetingHost(to, token);
    const wrong = (await getZoomMeeting(to, token, Number(wrongMeetingId))).data;
    if (String(wrong.id) !== wrongMeetingId || wrong.host_id !== state.hostId || wrong.host_id === host.id) {
      throw new ZoomMigrationError("The existing target is no longer confirmed as misrouted.");
    }
    const next: Row = { ...state, phase: "READY", operationId: crypto.randomUUID(),
      createdHostRecovery: true, wrongMeetingId, wrongHostId: state.hostId, previousAttempt: state };
    delete next.meetingId;
    delete next.hostId;
    raw = await saveMigrationState(id, raw, next);
    state = next;
  }
  return migrateZoomClassAccount({ id, raw, state }, frame.desired, frame.linked, actorId, () => {}, "RECOVER_HOST");
}

/** Explicit recovery for the one completed pilot named in Issue #364. */
export async function recoverTarranZoomHost(classId: string, actorId: string) {
  const db = getDb();
  const from = "ZOOM_ACCOUNT_2", to = "ZOOM_ACCOUNT_4";
  const originalId = zoomAccountMigrationId(classId, from, TARRAN_OLD_ZOOM_MEETING, to);
  const id = zoomAccountMigrationId(classId, to, TARRAN_MISROUTED_ZOOM_MEETING, to);
  const readReceipt = (receiptId: string) => db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=? AND entity_type='CLASS' AND entity_id=?")
    .bind(receiptId, ZOOM_ACCOUNT_MIGRATION_ACTION, classId).first<Row>();
  const original = await readReceipt(originalId);
  const source = original && JSON.parse(String(original.metadata)) as Row;
  if (!source || source.phase !== "COMMITTED" || source.classId !== classId || source.fromAccount !== from
    || source.fromMeetingId !== TARRAN_OLD_ZOOM_MEETING || source.toAccount !== to || source.meetingId !== TARRAN_MISROUTED_ZOOM_MEETING
    || !source.hostId || !Array.isArray(source.slotIds) || !source.slotIds.length) {
    throw new ZoomMigrationError("This Class does not have the completed Tarran migration receipt.");
  }

  const frame = await zoomMigrationFrame(classId);
  const active = await activeClass(classId);
  const linkedTo = (meetingId: unknown, hostId: unknown) => frame.linked.find(row =>
    row.provider_account_key === to && row.zoom_meeting_id === meetingId && row.zoom_host_id === hostId);
  let receipt = await readReceipt(id);
  if (!receipt) {
    const owner = linkedTo(TARRAN_MISROUTED_ZOOM_MEETING, source.hostId);
    const slots = frame.desired.filter(row => row.provider_account_key === to
      && slotReferencesMeeting(row.external_resource_id, TARRAN_MISROUTED_ZOOM_MEETING, row.class_slot_id));
    if (active?.status !== "ACTIVE" || !owner || slots.length !== source.slotIds.length
      || !slots.some(slot => slot.class_slot_id === owner.class_slot_id)
      || slots.some(slot => !Array.isArray(source.slotIds) || !source.slotIds.includes(slot.class_slot_id) || slot.provider_mapping_status !== "ACTIVE")) {
      throw new ZoomMigrationError("The Tarran Zoom mapping or Weekly Schedules changed. Review the saved Class before recovering its host.");
    }
    const state = {
      phase: "READY", operationId: crypto.randomUUID(), hostRecoveryOf: originalId, originalAccount: from,
      classId, fromAccount: to, toAccount: to, fromMeetingId: TARRAN_MISROUTED_ZOOM_MEETING,
      fromHostId: source.hostId, slotIds: source.slotIds, requestedBy: actorId,
    };
    await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'CLASS',?,?) ON CONFLICT(id) DO NOTHING")
      .bind(id, actorId, ZOOM_ACCOUNT_MIGRATION_ACTION, classId, JSON.stringify(state)).run();
    receipt = await readReceipt(id);
  }

  const raw = String(receipt?.metadata);
  const state = receipt && JSON.parse(raw) as Row;
  if (!state || state.hostRecoveryOf !== originalId) throw new ZoomMigrationError("The Tarran recovery receipt could not be verified.");
  if (state.phase === "COMMITTED") {
    if (!linkedTo(state.meetingId, state.hostId)) throw new ZoomMigrationError("The recovered Zoom mapping has changed. Review the saved Class.");
    return { status: "COMMITTED" as const, meetingId: String(state.meetingId) };
  }
  if (active?.status !== "ACTIVE" || !linkedTo(TARRAN_MISROUTED_ZOOM_MEETING, source.hostId)) {
    throw new ZoomMigrationError("The misrouted Zoom mapping changed. Review the saved Class before retrying.");
  }

  return migrateZoomClassAccount({ id, raw, state }, frame.desired, frame.linked, actorId, () => {}, "RECOVER_HOST");
}

/**
 * Migration Center (Issue #358): run only the named open migration receipts of
 * one Class through the same Copy & Switch engine as Class Save. Schedule
 * differences are warnings only and no PATCH is sent. Unlike
 * reconcileZoomClassSlots it does not PATCH, retire or create any other
 * meeting of the Class. Receipts that are not open are skipped, so a repeated
 * request after a commit makes no provider call.
 */
export async function runZoomAccountMigrations(classId: string, actedByAccountId: string, migrationIds: string[]) {
  const wanted = new Set(migrationIds.map(String));
  const results: ZoomAccountMigrationResult[] = [];
  let providerRequests = 0;
  for (const receipt of await openZoomAccountMigrations(classId)) {
    if (!wanted.has(receipt.id)) continue;
    // Re-read per receipt: an earlier commit in this loop changed the mappings.
    const frame = await zoomMigrationFrame(classId);
    results.push(await migrateZoomClassAccount(receipt, frame.desired, frame.linked, actedByAccountId, () => { providerRequests += 1; }));
  }
  return { results, providerRequests };
}

const LOCK_ATTEMPTS = 12, LOCK_WAIT_MS = 500;

/** The same account-qualified lock as occurrence V3 and Extra. The background
 * worker holds it for one short run (at most five requests and two reads); wait
 * for it rather than failing the save. */
async function claimSeriesLock(account: string, meetingId: string, actorId: string) {
  const db = getDb();
  const lockKey = `zoom-v3-lock:${account}:${meetingId}`, owner = JSON.stringify({owner:crypto.randomUUID()}), unlocked = JSON.stringify({owner:null});
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, LOCK_WAIT_MS));
    const [, claim] = await db.batch([
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_LIFECYCLE_V3','ZOOM_SERIES',?,?) ON CONFLICT(id) DO NOTHING").bind(lockKey,actorId,meetingId,owner),
      db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND (metadata=? OR metadata=?)").bind(owner,lockKey,owner,unlocked),
    ]);
    if (Number(claim.meta.changes) === 1) return { lockKey, owner, unlocked };
  }
  throw new Error("zoom_shared_addition_busy");
}

/** One Zoom meeting shared by several Weekly Slots (added in Edit Class, or
 * imported with several weekdays). Every change to its slots runs here: a new
 * weekday, a time, Start or End Date change, a removed slot or a removed
 * anchor. The meeting ID never changes and the meeting is never deleted while
 * one slot still uses it. Zoom's series keeps the anchor's time and runs to the
 * latest lesson; other times and days a slot does not run are fixed one
 * occurrence at a time (the save does the next five, the worker the rest). */
async function reconcileSharedMeeting(mapping: Row, members: Row[], additions: Row[], previous: OverrideState | null, actorId: string, onRequest: () => void) {
  const db = getDb();
  const account = String(mapping.provider_account_key) as ZoomProviderAccountKey;
  const meetingId = String(mapping.zoom_meeting_id);
  const all = [...members, ...additions];
  if (!isZoomProviderAccountKey(account) || !/^\d+$/.test(meetingId) || !mapping.zoom_host_id || !all.length
    || additions.some(slot => slot.provider_mapping_status !== "DISABLED")) throw new Error("zoom_shared_addition_unverified");
  const topic = `${String(all[0].name)} · ${String(all[0].subject)}`;
  const key = `zoom-share-plan:${account}:${meetingId}`;
  const { lockKey, owner, unlocked } = await claimSeriesLock(account, meetingId, actorId);
  try {
    // Read the saved state under the lock: the worker may have just recorded
    // days it deleted, which a series PATCH must bring back if they run again.
    const stateRow = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(overrideKey(account,meetingId),OVERRIDE_ACTION).first<Row>();
    try { previous = stateRow ? JSON.parse(String(stateRow.metadata)) as OverrideState : null; } catch { previous = null; }
    if (previous && !Array.isArray(previous.slots)) previous = null;
    const now = Date.now(), today = new Date(now + 8*3600000).toISOString().slice(0,10);
    const ids = all.map(slot => String(slot.class_slot_id));
    const frame = (rows: Row[]) => JSON.stringify(rows.map(slot => [
      String(slot.class_slot_id),Number(slot.weekday),String(slot.start_date).slice(0,10),String(slot.end_date ?? "").slice(0,10),String(slot.start_time).slice(0,5),
      String(slot.end_time).slice(0,5),slot.provider_account_key,slot.external_resource_id,slot.provider_mapping_status
    ]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
    const snapshot = frame(all);
    const currentFrame = async () => (await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.end_date,ws.start_time,ws.end_time,
      pm.provider_account_key,pm.external_resource_id,pm.status AS provider_mapping_status FROM class_weekly_slots ws
      JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
      WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'`).bind(mapping.class_id).all<Row>()).results
      .filter(slot => slot.provider_account_key === account && (slotReferencesMeeting(slot.external_resource_id, meetingId, slot.class_slot_id) ||
        slot.external_resource_id === `zoom-share:${meetingId}:slot:${String(slot.class_slot_id)}`));
    const assertFrame = async () => {
      if (frame(await currentFrame()) !== snapshot) throw new Error("zoom_shared_addition_unverified");
      const linked = await db.prepare(`SELECT 1 FROM zoom_class_mappings m JOIN classes c ON c.id=m.class_id
        WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.zoom_host_id=?
        AND m.disposition='LINKED' AND c.status='ACTIVE'`).bind(mapping.class_id,account,meetingId,mapping.zoom_host_id).first();
      if (!linked) throw new Error("zoom_shared_addition_unverified");
    };
    await assertFrame();
    const token = await getZoomAccessToken(account);
    onRequest();
    const before = (await getZoomMeeting(account,token,Number(meetingId),{showPreviousOccurrences:true})).data;
    const receipt = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(key).first<Row>();
    let plan = null as unknown as ReturnType<typeof planSharedMeeting>;
    let patched = false;
    // The meeting when all its weekly days are back: after a series PATCH, or
    // after a Permanent Remove that did not go through or was recovered.
    let rebuilt: typeof before | null = null;
    const reset = await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action=?").bind(resetKey(mapping.class_id,account,meetingId),RESET_ACTION).first();
    // Extras and Replacements that use occurrences of this meeting: the plan
    // and the read-back see them as weekly lessons, and they are moved back to
    // their own date and time once the weekly series is right.
    const loaded = await loadKeptLessons(db,String(mapping.class_id),now), here = (lesson: {account: string; meetingId?: string}) => lesson.account === account && lesson.meetingId === meetingId;
    let kept = loaded.kept.filter(here);
    const offline = loaded.offline.filter(here), specs = all.map(slot => memberSpec(slot)) as OverrideSpec["slots"];
    // An Extra borrows the last lesson of the new schedule (it may be another one now).
    kept = await followLastLesson(db,String(mapping.class_id),kept,specs,seriesDates(specs,today) as string[],now);
    if (receipt) {
      // A previous PATCH may have succeeded despite a lost response: when Zoom
      // shows the saved plan, Retry only verifies. Otherwise the outcome is
      // known (not applied, or applied differently) and the plan is rebuilt.
      const saved = JSON.parse(String(receipt.metadata));
      try {
        if (saved.snapshot !== snapshot) throw new Error("zoom_shared_addition_unverified");
        verifySharedSeries(withoutKeptLessons(before,kept,saved.plan.slots,saved.plan),saved.plan,now);
        plan = saved.plan;
        patched = true;
      } catch {
        await db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(key).run();
      }
    }
    if (!patched) {
      plan = planSharedMeeting(withoutKeptLessons(before,kept,previous?.slots ?? specs),mapping,all,now,previous);
      kept = await followLastLesson(db,String(mapping.class_id),kept,plan.slots as OverrideSpec["slots"],plan.dates as string[],now);
      // Edit Class refuses this before it saves; checked again for a Retry.
      const waiting = plan.needsPatch ? loaded.held.find(here)?.message : undefined;
      const lost = waiting ?? kept.map(lesson => keptLessonIssue(lesson,plan.slots as OverrideSpec["slots"],plan.dates as string[])).find(Boolean);
      if (lost) throw new KeptLessonError(lost);
      if (plan.needsPatch && plan.input) {
        // A series PATCH regenerates every future occurrence of the dates it
        // writes (the lower layer); the upper layer is put back on top of it.
        // A Replacement still being booked and a lesson in progress on one of
        // these dates own their occurrence and block. An Extra and a booked
        // Replacement are moved back after the PATCH (below). A cancelled lesson
        // and a Replacement's original do not block: their day is removed again.
        // Dates after the last one are not on Zoom and never block. A substitute
        // changes no Zoom occurrence. Lessons retired by a schedule edit (End
        // Date, removed slot) do not block.
        const placeholders = ids.map(()=>"?").join(",");
        const periodDates = plan.dates as string[], inPeriod = periodDates.map(()=>"?").join(",");
        const exceptions = periodDates.length ? await db.prepare(`SELECT 1 FROM lesson_instances li WHERE li.class_id=? AND li.class_slot_id IN (${placeholders})
          AND li.lesson_date>=? AND li.lesson_date IN (${inPeriod}) AND (
            EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status='OPEN')
            OR EXISTS(SELECT 1 FROM zoom_booking_requests b WHERE b.class_id=li.class_id AND b.lesson_type='REPLACEMENT'
              AND (b.status='PENDING' OR (b.status='BOOKED' AND li.status!='REPLACED'))
              AND (b.original_lesson_id=li.id OR (b.original_lesson_id IS NULL AND b.original_occurrence_date=li.lesson_date)))) LIMIT 1`)
          .bind(mapping.class_id,...ids,today,...periodDates).first() : null;
        if (exceptions) throw new Error("zoom_shared_addition_busy");
        plan = {...plan, topic, input: {...plan.input, topic} as typeof plan.input};
        await assertFrame();
        await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_SHARE_EXTENSION','ZOOM_SERIES',?,?)")
          .bind(key,actorId,meetingId,JSON.stringify({snapshot,plan})).run();
        onRequest();
        try {
          await updateZoomMeeting(account,token,Number(meetingId),plan.input as Parameters<typeof updateZoomMeeting>[3]);
        } catch (error) {
          // A definitive API rejection can be corrected and tried again.
          // Timeouts and uncertain server responses retain the verification receipt.
          if (error instanceof ZoomApiError && [400,401,403,404,429].includes(error.status)) {
            await db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(key).run();
          }
          throw error;
        }
        onRequest();
        const after = (await getZoomMeeting(account,token,Number(meetingId),{showPreviousOccurrences:true})).data;
        try {
          verifySharedSeries(withoutKeptLessons(after,kept,plan.slots as OverrideSpec["slots"],{time:String(plan.time),duration:Number(plan.duration),dates:plan.dates as string[]}),plan,now);
        } catch (error) {
          // Zoom answered the PATCH, so its outcome is known: a Retry plans again.
          await db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(key).run();
          throw error;
        }
        rebuilt = after;
        patched = true;
      } else if (before.topic !== topic) {
        await updateMappedMeetingName(mapping, topic, actorId, onRequest);
      }
    }
    if (!rebuilt && reset) rebuilt = withoutKeptLessons(before,kept,plan.slots as OverrideSpec["slots"]);
    if (rebuilt) {
      // The PATCH (or Permanent Remove's reset) brought back the days of cancelled lessons, of lessons a
      // booked Replacement took over, and of lessons restored on their own
      // one-off meeting: remove them again (the upper layer), so the
      // link does not open a lesson that is not running. A failure keeps the
      // extension receipt; Retry plans again and finishes the removals.
      const removed = new Set((await db.prepare(`SELECT DISTINCT li.lesson_date FROM lesson_instances li WHERE li.class_id=? AND li.class_slot_id IN (${ids.map(()=>"?").join(",")})
        AND li.type='REGULAR' AND li.lesson_date>=? AND ((li.status IN ('CANCELLED','REPLACED')
          AND NOT EXISTS(SELECT 1 FROM audit_logs ra WHERE ra.action='CLASS_SCHEDULE_RETIREMENT' AND ra.entity_type='LESSON' AND ra.entity_id=li.id))
          OR (li.status='ACTIVE' AND EXISTS(SELECT 1 FROM audit_logs rp WHERE rp.id='zoom-restored-provider:'||li.id AND rp.action='ZOOM_RESTORE_PROVIDER')))`)
        .bind(mapping.class_id,...ids,today).all<Row>()).results.map(row => String(row.lesson_date).slice(0,10)));
      // Two slots on one day share the occurrence: it stays while one of them runs.
      for (const row of (await db.prepare(`SELECT DISTINCT li.lesson_date FROM lesson_instances li WHERE li.class_id=? AND li.class_slot_id IN (${ids.map(()=>"?").join(",")})
        AND li.type='REGULAR' AND li.status='ACTIVE' AND li.lesson_date>=?
        AND NOT EXISTS(SELECT 1 FROM audit_logs rp WHERE rp.id='zoom-restored-provider:'||li.id AND rp.action='ZOOM_RESTORE_PROVIDER')`)
        .bind(mapping.class_id,...ids,today).all<Row>()).results) removed.delete(String(row.lesson_date).slice(0,10));
      // A Replacement uses its original's occurrence: it is moved, not removed.
      // One outside Zoom leaves its original on Zoom, ready to be restored.
      for (const lesson of [...kept,...offline]) removed.delete(lesson.sourceDate);
      for (const occurrence of (rebuilt.occurrences ?? []) as Array<{occurrence_id?: string; start_time?: string; status?: string}>) {
        const date = new Date(Date.parse(String(occurrence.start_time)) + 8*3600000).toISOString().slice(0,10);
        if (!removed.has(date) || !occurrence.occurrence_id || (occurrence.status && occurrence.status !== "available")) continue;
        onRequest();
        await deleteZoomMeetingOccurrence(account,token,Number(meetingId),String(occurrence.occurrence_id));
      }
    }
    // Extras and Replacements go back to their own date and time, on the same
    // meeting; a failure keeps the extension receipt, so Retry continues here.
    const cleared = await putBackKeptLessons({db,account,token,meetingId,kept,slots:plan.slots as OverrideSpec["slots"],dates:plan.dates as string[],series:{time:String(plan.time),duration:Number(plan.duration)},lock:{id:lockKey,owner},onRequest});
    await retimeOfflineOriginals(db,offline,plan.slots as OverrideSpec["slots"],{id:lockKey,owner});
    // Single occurrences: move a slot's lessons to its own time, delete days a
    // slot does not run. A failure keeps the extension receipt, so Retry
    // verifies the series and continues from what is not done yet.
    // A verified series PATCH leaves no occurrence outside the plan: no strays.
    const spec: OverrideSpec = {time:String(plan.time),duration:Number(plan.duration),dates:plan.dates as string[],slots:plan.slots as OverrideSpec["slots"],strays:(patched ? [] : plan.strays ?? []) as string[],
      ...(!patched && plan.moved && Object.keys(plan.moved).length ? {moved: plan.moved as OverrideSpec["moved"]} : {}),
      ...(loaded.own.some(here) ? {kept: loaded.own.filter(here).map(lesson => [lesson.start,lesson.duration] as [number, number])} : {})};
    const result = await alignOccurrenceOverrides(account,token,Number(meetingId),spec,now,onRequest);
    // A series PATCH regenerates the occurrences: only this run's deletions count.
    const earlier = patched ? [] : (previous?.deleted ?? []).filter(date => date >= today && spec.dates.includes(date));
    // A day without a lesson that Zoom does not have (Permanent Remove took it
    // off, or the import had none) needs a series PATCH once a lesson runs then.
    const onZoom = new Set((before.occurrences ?? []).map(row => new Date(Date.parse(String(row.start_time)) + 8*3600000).toISOString().slice(0,10)));
    const absent = patched ? [] : spec.dates.filter(date => !ownerOn(spec.slots,date) && !onZoom.has(date));
    const state: OverrideState = {...spec,classId:String(mapping.class_id),account,meetingId,hostId:String(mapping.zoom_host_id),anchorId:plan.anchorId as string | undefined,
      whole:true,through:plan.through as string | null,done:result.done,skipped:result.skipped,deleted:[...new Set([...earlier,...absent,...cleared,...result.deleted])].sort(),checkedAt:null,nextAttemptAt:null};
    await assertFrame();
    // Guard every membership in the publishing transaction (the audit action
    // is NOT NULL; a stale frame aborts the entire batch).
    const predicates = all.map(slot => ({
      sql:`EXISTS(SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
        WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND ws.weekday=? AND ws.start_date=?
        AND COALESCE(CAST(ws.end_date AS TEXT),'')=? AND ws.start_time=? AND ws.end_time=? AND pm.provider_account_key=? AND pm.external_resource_id=? AND pm.status=?)`,
      values:[slot.class_slot_id,mapping.class_id,slot.weekday,slot.start_date,String(slot.end_date ?? "").slice(0,10),slot.start_time,slot.end_time,account,slot.external_resource_id,slot.provider_mapping_status],
    }));
    await db.batch([
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        VALUES (?, ?, CASE WHEN EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND metadata=?)
          AND EXISTS(SELECT 1 FROM zoom_class_mappings m JOIN classes c ON c.id=m.class_id
            WHERE m.class_id=? AND m.provider_account_key=? AND m.zoom_meeting_id=? AND m.zoom_host_id=? AND m.disposition='LINKED' AND c.status='ACTIVE')
          AND ${predicates.map(p=>p.sql).join(" AND ")} THEN 'ZOOM_SHARE_VERIFIED' ELSE NULL END, 'ZOOM_SERIES',?,?)`)
        .bind(crypto.randomUUID(),actorId,lockKey,owner,mapping.class_id,account,meetingId,mapping.zoom_host_id,...predicates.flatMap(p=>p.values),meetingId,JSON.stringify({slotIds:ids,anchorId:plan.anchorId})),
      ...additions.flatMap(slot => [
        db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=? AND status='DISABLED'")
          .bind(`zoom-series:${meetingId}:slot:${String(slot.class_slot_id)}`,slot.class_slot_id,account,slot.external_resource_id),
        db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,'ZOOM_SHARE_MEMBER','WEEKLY_SLOT',?,?) ON CONFLICT(id) DO NOTHING")
          .bind(`zoom-share-member:${account}:${meetingId}:${String(slot.class_slot_id)}`,actorId,slot.class_slot_id,JSON.stringify({meetingId,account})),
      ]),
      ...members.map(slot => db.prepare("UPDATE class_slot_provider_mappings SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=?")
        .bind(slot.class_slot_id,account,slot.external_resource_id)),
      // The anchor is only the series' time owner; a removed anchor hands over
      // to the remaining slot the plan chose. The meeting itself stays.
      db.prepare("UPDATE zoom_class_mappings SET class_slot_id=?,zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND disposition='LINKED'")
        .bind(plan.anchorId ?? mapping.class_slot_id,topic,actorId,mapping.class_id,account,meetingId),
      db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'ZOOM_SERIES',?,?)
        ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,account_id=excluded.account_id`)
        .bind(overrideKey(account,meetingId),actorId,OVERRIDE_ACTION,meetingId,JSON.stringify(state)),
      db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(key),
      db.prepare("DELETE FROM audit_logs WHERE id=? AND action=?").bind(resetKey(mapping.class_id,account,meetingId),RESET_ACTION),
    ]);
  } finally {
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(unlocked,lockKey,owner).run();
  }
}

/** Saved before Permanent Remove changes Zoom; the next reconcile of the same
 * Class puts its Extras, Replacements and cancelled days back and removes it. */
const RESET_ACTION = "ZOOM_WEEKLY_RESET";
const resetKey = (classId: unknown, account: string, meetingId: string) => `zoom-weekly-reset:${String(classId)}:${account}:${meetingId}`;
const RESET_READS = 4, RESET_WAIT_MS = 1500;

/** Permanent Remove, before anything is deleted: puts each weekly Zoom meeting
 * of the Class back to its Weekly Schedule, so Import from Zoom reads it as a
 * plain class. The same meeting ID; never a new or a deleted meeting. BrightPath's
 * own lessons are not changed. A meeting that is gone, belongs to another host or
 * is not weekly has nothing to put back. When Zoom fails, what was changed is
 * undone as far as possible and `ok` is false: the Class must not be deleted. */
export async function resetZoomToWeeklySchedule(classId: string, actorId: string): Promise<{ ok: boolean }> {
  const db = getDb();
  try {
    const slots = (await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.end_date,ws.start_time,ws.end_time,pm.provider_account_key,pm.external_resource_id
      FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
      WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>()).results;
    const linked = (await db.prepare("SELECT provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED'").bind(classId).all<Row>()).results;
    for (const mapping of linked) {
      const members = slots.filter(slot => slot.provider_account_key === mapping.provider_account_key && (slotReferencesMeeting(slot.external_resource_id, mapping.zoom_meeting_id, slot.class_slot_id)
        || slot.external_resource_id === `zoom-share:${String(mapping.zoom_meeting_id)}:slot:${String(slot.class_slot_id)}`));
      if (members.length && mapping.zoom_host_id && isZoomProviderAccountKey(mapping.provider_account_key) && /^\d+$/.test(String(mapping.zoom_meeting_id))) await resetWeeklyMeeting(classId, mapping, members, actorId);
    }
    return { ok: true };
  } catch (error) {
    safeLog("reset_weekly", classId, error);
    await resumeZoomAfterReset(classId, actorId);
    return { ok: false };
  }
}

async function resetWeeklyMeeting(classId: string, mapping: Row, members: Row[], actorId: string) {
  const db = getDb(), account = String(mapping.provider_account_key) as ZoomProviderAccountKey, meetingId = String(mapping.zoom_meeting_id);
  const { lockKey, owner, unlocked } = await claimSeriesLock(account, meetingId, actorId);
  try {
    const token = await getZoomAccessToken(account);
    const load = async () => (await getZoomMeeting(account, token, Number(meetingId))).data;
    let meeting: Awaited<ReturnType<typeof load>>;
    try { meeting = await load(); }
    catch (error) { if (error instanceof ZoomApiError && error.zoomCode === 3001) return; throw error; }
    if (String(meeting.id) !== meetingId || meeting.host_id !== mapping.zoom_host_id || meeting.type !== 8
      || Number(meeting.recurrence?.type) !== 2 || Number(meeting.recurrence?.repeat_interval) !== 1) return;
    const now = Date.now();
    const stateRow = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(overrideKey(account, meetingId), OVERRIDE_ACTION).first<Row>();
    let previous: OverrideState | null = null;
    try { previous = stateRow ? JSON.parse(String(stateRow.metadata)) as OverrideState : null; } catch { previous = null; }
    if (!Array.isArray(previous?.slots)) previous = null;
    const plan = planSharedMeeting(meeting, mapping, members, now, previous);
    // Every lesson is over: the meeting has no weekly schedule left to show.
    if (!plan.input) return;
    const kept = (await loadKeptLessons(db, classId, now)).kept.filter(lesson => lesson.account === account && lesson.meetingId === meetingId);
    const home = new Map(kept.map(lesson => [lesson.occurrenceId, lesson.sourceDate]));
    const open = (work: ReturnType<typeof weeklyResetWork>) => work.short + work.moves.length + work.deletes.length;
    let work = weeklyResetWork(meeting, plan, now, home);
    const patch = plan.needsPatch || work.short > 0;
    if (!patch && !open(work)) return;
    await db.batch([
      db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'CLASS',?,?) ON CONFLICT(id) DO NOTHING")
        .bind(resetKey(classId, account, meetingId), actorId, RESET_ACTION, classId, JSON.stringify({ account, meetingId })),
      // An unfinished save's plan no longer describes what Zoom shows.
      db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(`zoom-share-plan:${account}:${meetingId}`),
    ]);
    if (patch) {
      // Zoom rebuilds every coming lesson at the series time; lessons at another
      // time are moved again below.
      await updateZoomMeeting(account, token, Number(meetingId), plan.input as Parameters<typeof updateZoomMeeting>[3]);
      work = weeklyResetWork(await load(), plan, now, home);
    }
    // A lost answer may still have worked: the read-back decides.
    let uncertain: unknown;
    for (const { occurrenceId, startTime, duration } of work.moves) {
      try { await patchZoomMeetingOccurrence(account, token, Number(meetingId), occurrenceId, { startTime, duration }); }
      catch (error) { if (error instanceof ZoomApiError && error.status === 429) throw error; uncertain = error; }
    }
    for (const occurrenceId of work.deletes) {
      try { await deleteZoomMeetingOccurrence(account, token, Number(meetingId), occurrenceId); }
      catch (error) { if (error instanceof ZoomApiError && error.status === 429) throw error; uncertain = error; }
    }
    // Zoom can show a move a moment after it answers. Reads only.
    for (let read = 1; ; read++) {
      if (!open(weeklyResetWork(await load(), plan, now, home))) return;
      if (uncertain) throw uncertain;
      if (read === RESET_READS) throw new Error("zoom_occurrence_override_unverified");
      await new Promise<void>(resolve => setTimeout(resolve, RESET_WAIT_MS));
    }
  } finally {
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND metadata=?").bind(unlocked, lockKey, owner).run();
  }
}

/** The Class stays after all (Permanent Remove did not go through) or is back
 * (Recovery, Restore): puts its Extras, Replacements and cancelled days on Zoom
 * again. Nothing happens for a Class whose Zoom meeting was not reset. */
export async function resumeZoomAfterReset(classId: string, actorId: string): Promise<{ ok: boolean }> {
  try {
    const db = getDb();
    const waiting = async () => (await db.prepare(`SELECT m.provider_account_key,m.zoom_meeting_id FROM audit_logs a JOIN zoom_class_mappings m ON m.class_id=a.entity_id AND m.disposition='LINKED'
      AND a.id='zoom-weekly-reset:'||m.class_id||':'||m.provider_account_key||':'||m.zoom_meeting_id JOIN classes c ON c.id=m.class_id AND c.status='ACTIVE'
      WHERE a.action=? AND a.entity_id=?`).bind(RESET_ACTION, classId).all<Row>()).results;
    if (!(await waiting()).length) return { ok: true };
    await reconcileZoomClassSlots(classId, actorId, []);
    const left = await waiting();
    // Shown in Class Detail with Retry, like any other unfinished Zoom change.
    for (const row of left) await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',updated_at=CURRENT_TIMESTAMP WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=?")
      .bind(classId, row.provider_account_key, row.zoom_meeting_id).run();
    return { ok: !left.length };
  } catch (error) {
    safeLog("reset_weekly", classId, error);
    return { ok: false };
  }
}

/** The slot settings a shared meeting was last reconciled with. */
const sharedFingerprint = (slots: Array<{slotId?: unknown; weekday: unknown; time: unknown; duration: unknown; startDate: unknown; endDate: unknown}>) =>
  JSON.stringify(slots.map(slot => [String(slot.slotId), Number(slot.weekday), String(slot.time), Number(slot.duration), String(slot.startDate), slot.endDate ? String(slot.endDate) : null])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
const memberSpec = (slot: Row) => ({slotId: String(slot.class_slot_id), weekday: Number(slot.weekday), time: String(slot.start_time).slice(0,5),
  duration: (Date.parse(`2026-01-01T${String(slot.end_time).slice(0,5)}:00Z`) - Date.parse(`2026-01-01T${String(slot.start_time).slice(0,5)}:00Z`)) / 60000,
  startDate: String(slot.start_date).slice(0,10), endDate: String(slot.end_date ?? "").slice(0,10) || null});

/** Reconcile every V2 Weekly Schedule independently. Class data is already
 * committed when this runs; a provider failure therefore remains visible as a
 * disabled slot projection and can safely be retried with the same slot ID. */
export async function reconcileZoomClassSlots(classId: string, actedByAccountId: string, changedSlotIds?: string[], joinPass = false): Promise<Awaited<ReturnType<typeof reconcileZoomClassSlotsOnce>>> {
  const result = await reconcileZoomClassSlotsOnce(classId, actedByAccountId, changedSlotIds);
  // Rows that waited for the Class's first meeting on their account now join
  // it: one more run reconciles them through the shared meeting, never a POST.
  if (joinPass || !result.joined) return result;
  return reconcileZoomClassSlots(classId, actedByAccountId, undefined, true);
}

const PERIOD_RETRY_MINUTES = 15;

/** Worker step (every minute), only for meetings last saved when Zoom held one
 * part of the lessons at a time: once that part is over, all remaining lessons
 * (at most fifty) are put on the same meeting through the save's own reconcile,
 * once. Meetings saved since then hold every lesson and are never touched here.
 * Reads only the database until a part is over. A run that cannot finish (a lesson
 * in progress, an Extra on the meeting, Zoom unavailable) is tried again after
 * fifteen minutes; the Meeting ID never changes. */
export async function advanceSharedPeriods(db: ApplicationDatabase = getDb(), now = Date.now()) {
  const rows = (await db.prepare("SELECT id,account_id,metadata FROM audit_logs WHERE action=?").bind(OVERRIDE_ACTION).all<Row>()).results;
  for (const row of rows) {
    const raw = String(row.metadata);
    let state: OverrideState;
    try { state = JSON.parse(raw) as OverrideState; } catch { continue; }
    if (!state?.classId || !partOver(state, now) || (state.nextAttemptAt && Date.parse(state.nextAttemptAt) > now)) continue;
    const active = await db.prepare("SELECT 1 FROM classes WHERE id=? AND status='ACTIVE'").bind(state.classId).first();
    if (!active) continue;
    const actor = row.account_id ? String(row.account_id)
      : String((await db.prepare("SELECT id FROM accounts WHERE role='MAIN_ADMIN' AND status='ACTIVE' ORDER BY created_at LIMIT 1").first<Row>())?.id ?? "");
    let ok = false;
    try {
      const result = await reconcileZoomClassSlots(state.classId, actor, []);
      ok = result.status !== "FAILED";
    } catch (error) {
      safeLog("advance_shared_period", state.classId, error);
    }
    const current = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(String(row.id), OVERRIDE_ACTION).first<Row>();
    if (ok && current && String(current.metadata) !== raw) {
      console.info("zoom_shared_period_advanced", { meeting_id: state.meetingId });
      continue;
    }
    console.warn("zoom_shared_period_pending", { meeting_id: state.meetingId });
    // Unchanged state: wait before the next try. A save meanwhile wins.
    await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action=? AND metadata=?")
      .bind(JSON.stringify({ ...state, nextAttemptAt: new Date(now + PERIOD_RETRY_MINUTES * 60000).toISOString() }), String(row.id), OVERRIDE_ACTION, raw).run();
  }
}

async function reconcileZoomClassSlotsOnce(classId: string, actedByAccountId: string, changedSlotIds?: string[]) {
  const db = getDb();
  await clearArchiveCleanupReceipts(classId);
  let providerRequests = 0;
  const desired = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday,ws.start_date,ws.end_date,ws.start_time,ws.end_time,ws.platform_type,ws.status,
    c.id AS class_id,c.name,c.subject,pm.provider_account_key,pm.status AS provider_mapping_status,pm.external_resource_id
    FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
    LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM'
    ORDER BY ws.created_at,ws.id`).bind(classId).all<Row>();
  const linked = await db.prepare("SELECT class_id,provider_account_key,zoom_meeting_id,zoom_host_id,class_slot_id,zoom_topic_snapshot,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' AND class_slot_id IS NOT NULL").bind(classId).all<Row>();
  // One Class, one meeting per account: an account that already has a linked
  // meeting (a legacy class-level one included) never gets a second one.
  const classMeetings = new Map<string, Row>();
  for (const row of (await db.prepare("SELECT provider_account_key,zoom_meeting_id,reconciliation_state FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED' ORDER BY (class_slot_id IS NULL),created_at,zoom_meeting_id").bind(classId).all<Row>()).results)
    if (!classMeetings.has(String(row.provider_account_key))) classMeetings.set(String(row.provider_account_key), row);
  // A Class's first Zoom save on an account: its earliest row creates the
  // meeting, the other rows wait and then join it (see reconcileZoomClassSlots).
  const firstRows = new Map<string, string>(), waiting = new Map<string, string>();
  let rejoin = false;
  for (const slot of [...desired.results].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))) {
    const account = String(slot.provider_account_key);
    if (classMeetings.has(account) || !String(slot.external_resource_id ?? "slot:").startsWith("slot:")) continue;
    if (!firstRows.has(account)) firstRows.set(account, String(slot.class_slot_id));
    else waiting.set(String(slot.class_slot_id), account);
  }
  // Requested cross-account moves run first. Their original mappings are
  // excluded below so no other path can PATCH, retire or replace them.
  const migrations: ZoomAccountMigrationResult[] = [];
  const migrationSlots = new Map<string, ZoomAccountMigrationResult>();
  const migrating = new Set<string>();
  for (const receipt of await openZoomAccountMigrations(classId)) {
    const result = await migrateZoomClassAccount(receipt, desired.results, linked.results, actedByAccountId, () => { providerRequests += 1; });
    migrations.push(result);
    migrating.add(`${result.fromAccount}:${result.fromMeetingId}`);
    // A repaired migration's target mapping was already linked; this run must not PATCH or retire it again.
    if (result.status === "COMMITTED" && result.meetingId) migrating.add(`${result.toAccount}:${result.meetingId}`);
    for (const slotId of result.slotIds) migrationSlots.set(slotId, result);
  }
  const existing = { results: linked.results.filter(row => !migrating.has(`${String(row.provider_account_key)}:${String(row.zoom_meeting_id)}`)) };
  const importReceipt = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_IMPORT' AND entity_id=?")
    .bind(`zoom-class-import:${classId}`, classId).first<Row>();
  const imported = importReceipt ? JSON.parse(String(importReceipt.metadata)) as {slotIds: string[]} : null;
  const sharedResults = new Map<string, SlotSyncResult>();
  const sharedMappings = new Set<Row>();
  for (const mapping of existing.results) {
    const members = desired.results.filter(slot => slot.provider_account_key === mapping.provider_account_key && slotReferencesMeeting(slot.external_resource_id, mapping.zoom_meeting_id, slot.class_slot_id));
    const additions = desired.results.filter(slot => slot.provider_account_key === mapping.provider_account_key
      && slot.external_resource_id === `zoom-share:${String(mapping.zoom_meeting_id)}:slot:${String(slot.class_slot_id)}`);
    // A meeting is shared once a second slot joined it (now or before), it was
    // imported, or its anchor slot was removed while another slot still uses
    // it. Shared meetings are never retired as a stale slot: only removing
    // every slot deletes the meeting.
    const acct = String(mapping.provider_account_key), meetingKey = String(mapping.zoom_meeting_id);
    if (!members.length && !additions.length) continue;
    const stateRow = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(overrideKey(acct, meetingKey), OVERRIDE_ACTION).first<Row>();
    let previous: OverrideState | null = null;
    try { previous = stateRow ? JSON.parse(String(stateRow.metadata)) as OverrideState : null; } catch { previous = null; }
    if (previous && !Array.isArray(previous.slots)) previous = null;
    const joined = (await db.prepare("SELECT id FROM audit_logs WHERE action='ZOOM_SHARE_MEMBER' AND id LIKE ?").bind(`zoom-share-member:${acct}:${meetingKey}:%`).all<Row>()).results
      .map(row => String(row.id).slice(`zoom-share-member:${acct}:${meetingKey}:`.length));
    const anchorGone = !members.some(slot => String(slot.class_slot_id) === String(mapping.class_slot_id));
    // Every linked meeting, one Weekly Slot or several, holds the lessons
    // up to the End Date; a single slot is never sent the fixed fifty-week
    // series again.
    sharedMappings.add(mapping);
    const pendingPlan = await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_SHARE_EXTENSION'").bind(`zoom-share-plan:${acct}:${meetingKey}`).first();
    const reset = await db.prepare("SELECT 1 FROM audit_logs WHERE id=? AND action=?").bind(resetKey(classId, acct, meetingKey), RESET_ACTION).first();
    const dirty = additions.length > 0 || anchorGone || Boolean(pendingPlan) || Boolean(reset) || mapping.reconciliation_state !== "MATCHED"
      || members.some(slot => slot.provider_mapping_status !== "ACTIVE")
      || joined.some(slotId => !members.some(slot => String(slot.class_slot_id) === slotId))
      // Saved when Zoom held one part of the lessons: that part is over, put the rest on.
      || (previous !== null && partOver(previous, Date.now()))
      || (previous ? sharedFingerprint(previous.slots) !== sharedFingerprint(members.map(memberSpec))
        : members.some(slot => changedSlotIds?.includes(String(slot.class_slot_id)) && !joined.includes(String(slot.class_slot_id))));
    try {
      if (dirty) await reconcileSharedMeeting(mapping, members, additions, previous, actedByAccountId, () => { providerRequests += 1; });
      else {
        const topic = `${String(members[0].name)} · ${String(members[0].subject)}`;
        if (mapping.zoom_topic_snapshot !== topic) await updateMappedMeetingName(mapping, topic, actedByAccountId, () => { providerRequests += 1; });
      }
      for (const slot of [...members, ...additions]) sharedResults.set(String(slot.class_slot_id), {ok: true, meetingId: meetingKey});
    } catch (error) {
      safeLog("reconcile_shared_slots", classId, error);
      for (const slot of [...members, ...additions]) sharedResults.set(String(slot.class_slot_id), {ok: false, providerAccountKey: acct, classSlotId: String(slot.class_slot_id), failureReason: syncFailure(error).message});
    }
  }
  const wantedIds = new Set(desired.results.map((row) => String(row.class_slot_id)));
  const staleResults = await Promise.all(existing.results.filter((row) => !sharedMappings.has(row) && !wantedIds.has(String(row.class_slot_id))).map(async (stale) => {
    try {
      providerRequests += 1;
      await deleteSlotMeeting(stale);
      // The meeting is gone from Zoom by our own delete, so forget its ID everywhere.
      // A row that later returns to Zoom then gets a new meeting; a saved ID without
      // its mapping (never retired here) still stops for review.
      const account = String(stale.provider_account_key), meetingId = String(stale.zoom_meeting_id);
      const saved = (await db.prepare(`SELECT pm.slot_id,pm.external_resource_id FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id
        WHERE ws.class_id=? AND pm.provider='ZOOM' AND pm.provider_account_key=?`).bind(classId, account).all<Row>()).results
        .filter(row => slotReferencesMeeting(row.external_resource_id, meetingId, row.slot_id) || row.external_resource_id === `zoom-share:${meetingId}:slot:${String(row.slot_id)}`);
      const receipt = importReceipt ? JSON.parse(String(importReceipt.metadata)) as {providerAccountKey?: string; meetingId?: string} : null;
      await db.batch([
        db.prepare("DELETE FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
          .bind(stale.provider_account_key, stale.zoom_meeting_id, classId, stale.class_slot_id),
        db.prepare("DELETE FROM audit_logs WHERE id=? AND action=?").bind(overrideKey(account, meetingId), OVERRIDE_ACTION),
        ...saved.map(row => db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND external_resource_id=?")
          .bind(`slot:${String(row.slot_id)}`, row.slot_id, row.external_resource_id)),
        ...(receipt?.providerAccountKey === account && String(receipt.meetingId) === meetingId
          ? [db.prepare("DELETE FROM audit_logs WHERE id=? AND action='ZOOM_CLASS_IMPORT'").bind(`zoom-class-import:${classId}`)] : []),
      ]);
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
    const migration = migrationSlots.get(slotId);
    if (migration) return migration.status === "COMMITTED" ? { ok: true, meetingId: migration.meetingId } : { ok: false, providerAccountKey: account, classSlotId: slotId, failureReason: migration.failureReason };
    const shared = sharedResults.get(slotId);
    if (shared) return shared;
    if (String(slot.external_resource_id).startsWith("zoom-share:")) return {ok:false,providerAccountKey:account,classSlotId:slotId,failureReason:"The pending shared Zoom meeting is unavailable. Review the original mapping; no new meeting was created."};
    const current = existing.results.find((row) => String(row.class_slot_id) === slotId);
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
    if (!current && waiting.has(slotId)) return {ok: true, skipped: true};
    // One meeting per Class account: a row that reaches sync without a meeting
    // while the Class already has one is reported, never given its own. Saving
    // the Class again joins it (Edit Class); a meeting gone from Zoom is never
    // replaced.
    const classMeeting = classMeetings.get(account);
    if (!current && classMeeting) return {ok: false, providerAccountKey: account, classSlotId: slotId, failureReason: classMeeting.reconciliation_state === "PROVIDER_MISSING"
      ? "This Class's Zoom meeting no longer exists on Zoom. Review it in Class details; no new meeting was created."
      : "This Weekly Schedule is not joined to the Class's Zoom meeting yet. Save the Class again to join it; no new meeting was created."};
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
      // An account change is a verified migration, never delete-then-create.
      // Without a Main Admin migration request the original stays linked.
      if (current && current.provider_account_key !== account) {
        return { ok: false, providerAccountKey: account, classSlotId: slotId, failureReason: "This Weekly Schedule's Zoom account changed without a migration request. To migrate it, a Main Admin should set the original Zoom account, save, then select the new account and save again. The original meeting and association are retained." };
      }
      const token = await getZoomAccessToken(account);
      // A new meeting runs to the End Date, at most fifty lessons.
      const first = newMeetingPeriod(slot);
      const base = slotProviderInput(slot);
      const input = first.dates.length ? {...base, startTime: `${first.dates[0]}T${first.spec.time}:00`, recurrence: {...base.recurrence, endTimes: first.dates.length}} : base;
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
        await verifyPatchedSchedule(account, token, current, [slot], input);
        await db.prepare("UPDATE zoom_class_mappings SET zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_slot_id=?")
          .bind(input.topic, actedByAccountId, account, current.zoom_meeting_id, slotId).run();
        await db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
          .bind(account, current.zoom_meeting_id, slotId).run();
        return { ok: true, meetingId: String(current.zoom_meeting_id) };
      }
      providerRequests += 1;
      const { host } = await resolveZoomMeetingHost(account, token);
      providerRequests += 1;
      const created = await createZoomMeeting(account, token, host.id, input);
      try {
        providerRequests += 1;
        await verifiedMeeting(account, token, created.data.id, { ...slot, id: classId, weekly_day: slot.weekday, ...(first.dates.length ? {start_date: first.dates[0]} : {}) }, input.topic,
          first.dates.length ? Math.min(5, first.dates.length) : undefined);
        if (current?.zoom_meeting_id) {
          await db.prepare("UPDATE zoom_class_mappings SET zoom_meeting_id=?,zoom_host_id=?,zoom_topic_snapshot=?,reconciliation_state='MATCHED',acted_by_account_id=?,last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=? AND class_slot_id=?")
            .bind(String(created.data.id), host.id, input.topic, actedByAccountId, account, current.zoom_meeting_id, classId, slotId).run();
        } else {
          await db.prepare("INSERT INTO zoom_class_mappings (provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state,acted_by_account_id) VALUES (?,?,?,?,?,?,'LINKED','MATCHED',?)")
            .bind(account, String(created.data.id), classId, slotId, host.id, input.topic, actedByAccountId).run();
        }
        await db.prepare("UPDATE class_slot_provider_mappings SET provider_account_key=?,external_resource_id=?,status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM'")
          .bind(account, String(created.data.id), slotId).run();
        if (first.through) {
          const state: OverrideState = {time:first.spec.time,duration:first.spec.duration,dates:first.dates,slots:[first.spec] as OverrideSpec["slots"],strays:[],
            classId,account,meetingId:String(created.data.id),hostId:host.id,anchorId:slotId,whole:true,through:first.through,done:[],skipped:[],deleted:[],checkedAt:null,nextAttemptAt:null};
          await db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,?,'ZOOM_SERIES',?,?)
            ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,account_id=excluded.account_id`)
            .bind(overrideKey(account,String(created.data.id)),actedByAccountId,OVERRIDE_ACTION,String(created.data.id),JSON.stringify(state)).run();
        }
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
  // Rows that waited for the first meeting of their account join it now.
  for (const [slotId, account] of waiting) {
    const first = slotResults[desired.results.findIndex((row) => String(row.class_slot_id) === firstRows.get(account))];
    if (!first?.ok || !first.meetingId) continue;
    await db.prepare("UPDATE class_slot_provider_mappings SET external_resource_id=?,status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE slot_id=? AND provider='ZOOM' AND provider_account_key=? AND external_resource_id=?")
      .bind(`zoom-share:${first.meetingId}:slot:${slotId}`, slotId, account, `slot:${slotId}`).run();
    rejoin = true;
  }
  const failed = staleResults.some((ok) => !ok) || slotResults.some((result) => !result.ok);
  const meetingIds = slotResults.flatMap((result) => result.meetingId ? [result.meetingId] : []);
  // Schedule sync is every slot an account switch did not handle; a switch reports itself in migrations.
  const scheduleResults = slotResults.filter((_, index) => !migrationSlots.has(String(desired.results[index].class_slot_id)));
  const scheduleFailure = scheduleResults.find((result) => !result.ok);
  const scheduleSync = staleResults.some((ok) => !ok) || scheduleFailure ? "FAILED" as const : scheduleResults.length ? "MATCHED" as const : "SKIPPED" as const;
  console.info("zoom_class_slot_reconciliation", { class_id: classId, provider_requests: providerRequests, skipped_unchanged: slotResults.filter((result) => result.skipped).length, failed, schedule_sync: scheduleSync });
  return { joined: rejoin, status: failed ? "FAILED" as const : meetingIds.length ? "MATCHED" as const : "SKIPPED" as const, meetingId: meetingIds[0], meetingIds, migrations, scheduleSync,
    scheduleFailureReason: scheduleFailure?.failureReason, providerRequests, failureReason: slotResults.find(result => !result.ok)?.failureReason, failures: slotResults.filter((result) => !result.ok).map((result) => ({ providerAccountKey: result.providerAccountKey, classSlotId: result.classSlotId })) };
}

function safeLog(operation: string, classId: string, error: unknown) {
  console.error("zoom_class_sync_failed", {
    operation,
    classId,
    errorName: error instanceof Error ? error.name : typeof error,
    ...(["reconcile_shared_slots", "reconcile_slot", "meeting_name", "reset_weekly"].includes(operation) ? { reason: syncFailure(error) } : {}),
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

async function verifiedMeeting(providerAccountKey: ZoomProviderAccountKey, token: string, meetingId: number, classRow: Row, expectedTopic?: string, minimumOccurrences?: number) {
  const result = await getZoomMeeting(providerAccountKey, token, meetingId);
  if (expectedTopic !== undefined && (Number(result.data.id) !== meetingId || result.data.topic !== expectedTopic)) throw new Error("zoom_meeting_name_not_confirmed");
  const verification = validateZoomWeeklyMeeting(result.data as unknown as Record<string, unknown>, {
    startDate: String(classRow.start_date), weeklyDays: String(Number(classRow.weekly_day) + 1),
  }, minimumOccurrences);
  console.info("zoom_class_provider_verified", { operation: "verify", classId: String(classRow.id), zoomMeetingId: String(meetingId), providerStatus: result.status, recurrenceType: result.data.recurrence?.type ?? null, occurrenceCount: verification.occurrenceCount, reconciliationResult: verification.valid ? "MATCHED" : "INVALID" });
  if (!verification.valid) throw new Error(`zoom_recurring_meeting_invalid:${verification.errors.join(",")}`);
  return verification;
}

/** Class Restore only verifies saved identities. Lesson-level Restore remains independent. */
export async function verifyZoomClassRestore(classId: string, actorId: string) {
  const db = getDb();
  const classRow = await activeClass(classId);
  if (!classRow || !actorId) throw new Error('zoom_restore_class_missing');
  if (classRow.status === 'ACTIVE') return {status:'MATCHED' as const, failures:[]};
  const slots = await db.prepare(`SELECT ws.id AS class_slot_id,ws.weekday AS weekly_day,
    COALESCE(ws.start_date,?) AS start_date,ws.end_date,ws.start_time,ws.end_time,
    pm.provider_account_key AS expected_account,pm.external_resource_id AS expected_meeting,pm.status AS mapping_status
    FROM class_weekly_slots ws LEFT JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
    WHERE ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' ORDER BY ws.id`).bind(classRow.start_date,classId).all<Row>();
  const rules = slots.results.length ? slots.results : classRow.platform_type === 'ZOOM' ? [{...classRow,class_slot_id:null}] : [];
  const owned = (await mappings(classId)).results;
  const failures: Row[] = [];
  const resources = new Map<string, Awaited<ReturnType<typeof getZoomMeeting>>['data']>();
  const items: {rule:Row; existing:Row}[] = [];
  const today = new Date(Date.now()+8*3600_000).toISOString().slice(0,10);
  const endedRules = rules.filter(rule=>rule.class_slot_id && rule.end_date && String(rule.end_date).slice(0,10)<today);
  for (const rule of rules) {
    // End Date is local: ended Regular slots need no provider verification.
    if (endedRules.includes(rule)) continue;
    const candidates = owned.filter(row => rule.class_slot_id
      ? row.provider_account_key === rule.expected_account && slotReferencesMeeting(rule.expected_meeting,row.zoom_meeting_id,rule.class_slot_id)
      : row.class_slot_id == null);
    const existing = candidates.length === 1 ? candidates[0] : null;
    const identity = {classSlotId:String(rule.class_slot_id ?? 'legacy'),providerAccountKey:String(existing?.provider_account_key ?? rule.expected_account ?? 'UNKNOWN')};
    let reason = !existing ? 'ORIGINAL_MAPPING_MISSING_OR_AMBIGUOUS' : '';
    if (existing && (!isZoomProviderAccountKey(identity.providerAccountKey) || !/^\d+$/.test(String(existing.zoom_meeting_id)) || !Number.isSafeInteger(Number(existing.zoom_meeting_id)) || Number(existing.zoom_meeting_id)<=0 || !existing.zoom_host_id)) reason='ORIGINAL_MAPPING_INVALID';
    if (reason || !existing) { failures.push({...identity,reason,status:'BLOCKED'}); continue; }
    try {
      const account = identity.providerAccountKey as ZoomProviderAccountKey;
      const key = `${account}:${String(existing.zoom_meeting_id)}`;
      if (!resources.has(key)) {
        const token = await getZoomAccessToken(account);
        resources.set(key,(await getZoomMeeting(account,token,Number(existing.zoom_meeting_id))).data);
      }
      const meeting = resources.get(key)!;
      if (String(meeting.id)!==String(existing.zoom_meeting_id) || meeting.host_id!==existing.zoom_host_id) reason='ORIGINAL_PROVIDER_IDENTITY_MISMATCH';
      else if (['deleted','cancelled'].includes(String(meeting.status).toLowerCase())) reason='ORIGINAL_MEETING_MISSING';
      else {
        const normalized = normalizeZoomMeeting(meeting as unknown as Row,'',account);
        if (!normalized.supported || !normalized.weeklyDays.includes(Number(rule.weekly_day)) || normalized.startTime!==String(rule.start_time).slice(0,5) || normalized.endTime!==String(rule.end_time).slice(0,5)
          || !meeting.occurrences?.some(row=>row.status!=='deleted' && Date.parse(String(row.start_time))>=Date.now())) reason='FUTURE_OCCURRENCES_NOT_RECOVERED';
      }
      if (reason) failures.push({...identity,reason,status:'BLOCKED'});
      else items.push({rule,existing});
    } catch (error) {
      // A generic HTTP 404/auth/transport failure is not proof of provider absence.
      const reason = error instanceof ZoomApiError && error.zoomCode===3001 ? 'ORIGINAL_MEETING_MISSING'
        : error instanceof ZoomApiError && error.status===404 ? 'RESTORE_VERIFICATION_FAILED' : zoomRestoreFailureReason(error);
      failures.push({...identity,reason,status:'FAILED'});
    }
  }
  // Previously restored occurrence-owned meetings are reused as well. A missing
  // override is reported, never recreated by restoring its parent Class.
  const receipts = await db.prepare(`SELECT a.id,a.metadata FROM audit_logs a JOIN lesson_instances li ON li.id=a.entity_id
    WHERE a.action='ZOOM_RESTORE_PROVIDER' AND a.entity_type='LESSON_INSTANCE' AND li.class_id=? AND li.status='ACTIVE'
      AND li.lesson_date>=?`).bind(classId,new Date(Date.now()+8*3600_000).toISOString().slice(0,10)).all<Row>();
  for (const receipt of receipts.results) {
    const state = typeof receipt.metadata==='string' ? JSON.parse(receipt.metadata) as Row : receipt.metadata as Row;
    const account=String(state.providerAccountKey) as ZoomProviderAccountKey;
    const identity={providerAccountKey:account,meetingId:state.meetingId};
    if(state.phase!=='VERIFIED' || !isZoomProviderAccountKey(account) || !/^\d+$/.test(String(state.meetingId)) || !Number.isSafeInteger(Number(state.meetingId)) || Number(state.meetingId)<=0 || !state.hostId) {
      failures.push({...identity,status:'BLOCKED',reason:'ORIGINAL_MAPPING_INVALID'}); continue;
    }
    try {
      const key=`${account}:${String(state.meetingId)}`;
      if(!resources.has(key))resources.set(key,(await getZoomMeeting(account,await getZoomAccessToken(account),Number(state.meetingId))).data);
      const meeting=resources.get(key)!;
      if(String(meeting.id)!==String(state.meetingId)||meeting.host_id!==state.hostId)failures.push({...identity,status:'BLOCKED',reason:'ORIGINAL_PROVIDER_IDENTITY_MISMATCH'});
      else if(['deleted','cancelled'].includes(String(meeting.status).toLowerCase()))failures.push({...identity,status:'BLOCKED',reason:'ORIGINAL_MEETING_MISSING'});
    } catch(error) {
      failures.push({...identity,status:'FAILED',reason:error instanceof ZoomApiError&&error.zoomCode===3001?'ORIGINAL_MEETING_MISSING':error instanceof ZoomApiError&&error.status===404?'RESTORE_VERIFICATION_FAILED':zoomRestoreFailureReason(error)});
    }
  }
  if (failures.length) return {status:failures.some(row=>row.status==='BLOCKED')?'BLOCKED' as const:'FAILED' as const,failures};
  return {status:'MATCHED' as const,failures:[],prepared:{classRow,items,endedRules,mappingCount:owned.length,receipts:receipts.results}};
}

/** Guard local activation without changing any provider mapping or restore receipt. */
export async function commitZoomClassRestore(classId:string,actorId:string,prepared:NonNullable<Awaited<ReturnType<typeof verifyZoomClassRestore>>['prepared']>) {
  const db=getDb(),{classRow,items,endedRules,mappingCount}=prepared;
  const operationId=crypto.randomUUID();
  const groups:{sql:string;values:unknown[]}[]=[{
    sql:`EXISTS (SELECT 1 FROM classes c WHERE c.id=? AND c.status IN ('ARCHIVED','REMOVED') AND c.name=? AND c.subject=? AND COALESCE(c.teacher_id,'')=?
      AND NOT EXISTS (SELECT 1 FROM recovery_snapshots r WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3 AND r.restore_status IN ('AVAILABLE','RESTORING')))
      AND (SELECT COUNT(*) FROM zoom_class_mappings WHERE class_id=? AND disposition='LINKED')=?
      AND (SELECT COUNT(*) FROM class_weekly_slots WHERE class_id=? AND status='ACTIVE' AND platform_type='ZOOM')=?`,
    values:[classId,classRow.name,classRow.subject,classRow.teacher_id??'',classId,mappingCount,classId,items.filter(item=>item.rule.class_slot_id).length+endedRules.length],
  }];
  for (const {rule,existing} of items) {
    groups.push({sql:`EXISTS (SELECT 1 FROM zoom_class_mappings WHERE class_id=? AND provider_account_key=? AND zoom_meeting_id=? AND zoom_host_id=? AND disposition='LINKED' AND (class_slot_id=? OR (class_slot_id IS NULL AND ? IS NULL)))`,
      values:[classId,existing.provider_account_key,existing.zoom_meeting_id,existing.zoom_host_id,existing.class_slot_id??null,existing.class_slot_id??null]});
    groups.push(rule.class_slot_id ? {
      sql:`EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM'
        WHERE ws.id=? AND ws.class_id=? AND ws.status='ACTIVE' AND ws.platform_type='ZOOM' AND ws.weekday=? AND COALESCE(ws.start_date,?)=? AND COALESCE(CAST(ws.end_date AS TEXT),'')=? AND ws.start_time=? AND ws.end_time=?
          AND pm.provider_account_key=? AND pm.external_resource_id=? AND pm.status=?)`,
      values:[rule.class_slot_id,classId,rule.weekly_day,classRow.start_date,rule.start_date,String(rule.end_date??'').slice(0,10),rule.start_time,rule.end_time,rule.expected_account,rule.expected_meeting,rule.mapping_status],
    } : {sql:"EXISTS (SELECT 1 FROM classes WHERE id=? AND start_date=? AND weekly_day=? AND start_time=? AND end_time=? AND platform_type='ZOOM')",
      values:[classId,classRow.start_date,classRow.weekly_day,classRow.start_time,classRow.end_time]});
  }
  for(const rule of endedRules) groups.push({sql:"EXISTS (SELECT 1 FROM class_weekly_slots WHERE id=? AND class_id=? AND status='ACTIVE' AND platform_type='ZOOM' AND CAST(end_date AS TEXT)=?)",values:[rule.class_slot_id,classId,String(rule.end_date).slice(0,10)]});
  for(const receipt of prepared.receipts) groups.push({sql:"EXISTS (SELECT 1 FROM audit_logs WHERE id=? AND action='ZOOM_RESTORE_PROVIDER' AND metadata=?)",values:[receipt.id,typeof receipt.metadata==='string'?receipt.metadata:JSON.stringify(receipt.metadata)]});
  // Lock parent/ownership rows before the guards; NOT NULL audit guards roll back
  // the entire batch if the verified local frame changed while Zoom was read.
  const statements=[db.prepare('UPDATE classes SET id=id WHERE id=?').bind(classId),...endedRules.map(rule=>db.prepare('UPDATE class_weekly_slots SET id=id WHERE id=?').bind(rule.class_slot_id))];
  for(const {rule,existing} of items) {
    statements.push(db.prepare('UPDATE zoom_class_mappings SET class_id=class_id WHERE provider_account_key=? AND zoom_meeting_id=?').bind(existing.provider_account_key,existing.zoom_meeting_id));
    if(rule.class_slot_id) statements.push(db.prepare('UPDATE class_weekly_slots SET id=id WHERE id=?').bind(rule.class_slot_id),db.prepare("UPDATE class_slot_provider_mappings SET id=id WHERE slot_id=? AND provider='ZOOM'").bind(rule.class_slot_id));
  }
  for(const [index,group] of groups.entries()) statements.push(db.prepare(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES (?,?,CASE WHEN ${group.sql} THEN 'ZOOM_CLASS_RESTORE_VERIFIED' ELSE NULL END,'CLASS',?,?)`).bind(`${operationId}:${index}`,actorId,...group.values,classId,JSON.stringify({operationId,providerWrites:false})));
  statements.push(db.prepare("UPDATE classes SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ARCHIVED','REMOVED')").bind(classId));
  statements.push(retireAutoArchiveStatement(db,classId));
  await db.batch(statements);
}

/** The saved meeting holds one part of its lessons (no `whole`) and more follow. */
function holdsOnePart(metadata: string, expiryDate: string) {
  try {
    const state = JSON.parse(metadata) as OverrideState;
    return !state.whole && Array.isArray(state.slots) && lessonsAfter(state, expiryDate);
  } catch { return false; }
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
    // A meeting that still holds only one part of its lessons ends on Zoom
    // before the class does: its last date is not the slot's End Date.
    const saved = await db.prepare("SELECT metadata FROM audit_logs WHERE id=? AND action=?").bind(overrideKey(target.account, target.meetingId), OVERRIDE_ACTION).first<Row>();
    if (expiry.expiryDate && saved && holdsOnePart(String(saved.metadata), expiry.expiryDate)) return { ...base, status: "UNKNOWN", expiryDate: null, source: null, reason: "SERIES_CONTINUES" };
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

export async function reconcileZoomClassMeeting(classId: string, actedByAccountId: string) {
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
      // A meeting deleted on Zoom is reported, never replaced: no new Meeting ID.
      if (error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001)) {
        await db.prepare("UPDATE zoom_class_mappings SET reconciliation_state='PROVIDER_MISSING',updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
          .bind(providerAccountKey, existing.zoom_meeting_id, classId).run();
      }
      throw error;
    }
  }
  // The legacy host picker lists Account 1 users. An existing standalone
  // Account 2 mapping can only carry forward its own saved host ID.
  const savedHostId = providerAccountKey === ZOOM_ACCOUNT_2 ? String(existing?.zoom_host_id ?? "") || undefined : undefined;
  const { host } = await resolveZoomMeetingHost(providerAccountKey, token, { savedHostId });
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

export async function safeReconcileZoomClassMeeting(classId: string, actedByAccountId: string) {
  try { return await reconcileZoomClassMeeting(classId, actedByAccountId); }
  catch (error) {
    safeLog("reconcile", classId, error);
    const existing = await mapping(classId).catch(() => null);
    const missing = error instanceof ZoomApiError && (error.status === 404 || error.zoomCode === 3001);
    if (!missing && existing?.provider_account_key && existing.zoom_meeting_id) {
      await getDb().prepare("UPDATE zoom_class_mappings SET reconciliation_state='SCHEDULE_MISMATCH',acted_by_account_id=?,updated_at=CURRENT_TIMESTAMP WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?")
        .bind(actedByAccountId, existing.provider_account_key, existing.zoom_meeting_id, classId).run().catch(() => undefined);
    }
    return { status: "FAILED" as const, meetingId: undefined, failureReason: syncFailure(error).message };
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
        if (zoomAccountRequiresHostIdentity(providerAccountKey) && (!existing.zoom_host_id || response.data.host_id !== existing.zoom_host_id || String(response.data.id) !== String(existing.zoom_meeting_id))) throw new Error("zoom_original_identity_changed");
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
