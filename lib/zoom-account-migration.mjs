import { normalizeZoomMeeting } from "./zoom-import.mjs";
import { resolveZoomMeetingDuration, validateZoomWeeklyMeeting } from "./zoom-recurrence.mjs";

/**
 * Zoom cross-account migration (Decision Log 2026-11-30, Option A).
 *
 * A Weekly Schedule that moves to another Zoom account gets a new meeting on
 * the target account. The original account + meeting stay linked until the
 * new meeting is read back and verified, and the original meeting is never
 * deleted or cancelled here. One durable receipt per (Class, original
 * account + meeting, target account) makes every retry reuse the same new
 * meeting instead of creating another one.
 */
export const ZOOM_ACCOUNT_MIGRATION_ACTION = "ZOOM_ACCOUNT_MIGRATION";
export const TARRAN_OLD_ZOOM_MEETING = "89136577092";
export const TARRAN_MISROUTED_ZOOM_MEETING = "87401425288";

export function zoomAccountMigrationId(classId, fromAccount, fromMeetingId, toAccount) {
  return `zoom-account-migration:${classId}:${fromAccount}:${fromMeetingId}:${toAccount}`;
}

export function zoomAccountMigrationAgenda(operationId) {
  return `BrightPath Account Migration ${operationId}`;
}

export function isOpenZoomAccountMigration(state) {
  return Boolean(state) && !state.hostRecoveryOf && state.phase !== "COMMITTED" && state.superseded !== true;
}

/**
 * Revert to the retained source meeting (owner request 2026-12-07): a
 * COMMITTED old Zoom Account 2 -> new Zoom Account 2 move is pointed back at
 * the original old-account meeting, which every migration retained. The
 * revert never calls Zoom except to read; it only switches BrightPath's
 * mapping and Weekly Slot pointers back. One receipt per migration receipt
 * makes a repeated request a no-op.
 */
export const ZOOM_ACCOUNT_REVERT_ACTION = "ZOOM_ACCOUNT_REVERT";
export const ZOOM_REVERT_SOURCE = "ZOOM_ACCOUNT_4";
export const ZOOM_REVERT_TARGET = "ZOOM_ACCOUNT_2";

export function zoomAccountRevertId(migrationId) {
  return `zoom-account-revert:${migrationId}`;
}

/**
 * The Class's completed old -> new moves, each with the new-account meeting
 * BrightPath currently links. A committed host recovery of that move
 * (hostRecoveryOf) replaced the linked meeting, so the recovered one is the
 * current target; the misrouted one stays retained like the original.
 *
 * receipts: [{ id, state }] of action ZOOM_ACCOUNT_MIGRATION for this Class.
 */
export function zoomAccountRevertCandidates(classId, receipts) {
  return receipts
    .filter(({ state }) => state && state.classId === classId && !state.hostRecoveryOf && state.superseded !== true && state.phase === "COMMITTED"
      && state.fromAccount === ZOOM_REVERT_TARGET && state.toAccount === ZOOM_REVERT_SOURCE)
    .map(({ id, state }) => {
      const recovery = receipts.find((row) => row.state?.hostRecoveryOf === id && row.state.phase === "COMMITTED" && row.state.classId === classId);
      const current = recovery ? recovery.state : state;
      const retained = [...new Set([String(state.meetingId ?? ""), ...(state.wrongMeetingId ? [String(state.wrongMeetingId)] : []), String(current.meetingId ?? "")].filter(Boolean))];
      return {
        migrationId: id, recoveryId: recovery?.id ?? null,
        fromMeetingId: String(state.fromMeetingId ?? ""), fromHostId: String(state.fromHostId ?? ""),
        currentMeetingId: String(current.meetingId ?? ""), currentHostId: String(current.hostId ?? ""),
        slotIds: (Array.isArray(state.slotIds) ? state.slotIds : []).map(String).sort(),
        retainedMeetingIds: retained, reverted: typeof state.revertedAt === "string",
      };
    })
    .sort((a, b) => a.migrationId.localeCompare(b.migrationId));
}

const referencesMeeting = (reference, meetingId, slotId) =>
  String(reference) === String(meetingId) || reference === `zoom-series:${String(meetingId)}:slot:${String(slotId)}`;

/** The exact LINKED mapping that owns a previously saved Weekly Schedule, or null when unproven. */
export function zoomSlotOwner(slot, mappings) {
  const anchored = mappings.filter((row) => String(row.class_slot_id ?? "") === String(slot.id));
  if (anchored.length === 1) return anchored[0];
  if (anchored.length > 1) return null;
  const referenced = mappings.filter((row) => String(row.provider_account_key) === String(slot.provider_account_key ?? "")
    && referencesMeeting(slot.external_resource_id, row.zoom_meeting_id, slot.id));
  return referenced.length === 1 ? referenced[0] : null;
}

/**
 * Plan migration receipts for an Edit Class save. Pure: the caller reads the
 * rows and writes the returned receipts in the same batch as the Class save.
 *
 * previousSlots: ACTIVE ZOOM slots before the save {id, provider_account_key, external_resource_id}
 * submittedSlots: slots in the save {id, status, platformType, providerAccountKey}
 * mappings: the Class's LINKED zoom_class_mappings rows
 * receipts: the Class's migration receipts [{id, state}]
 *
 * Authorization is the caller's: Edit Class reaches this only after
 * ensureClassAccess(), so any Teacher who may edit the Class may move it.
 */
export function planZoomAccountMigrations({ classId, actorId, previousSlots, submittedSlots, mappings, receipts, operationId = () => crypto.randomUUID() }) {
  const submitted = new Map(submittedSlots.map((slot) => [String(slot.id), slot]));
  const target = (slotId) => {
    const slot = submitted.get(String(slotId));
    return slot && slot.status === "ACTIVE" && slot.platformType === "ZOOM" ? String(slot.providerAccountKey ?? "") : null;
  };
  const groups = new Map();
  for (const slot of previousSlots) {
    const owner = zoomSlotOwner(slot, mappings);
    if (!owner) continue;
    const key = `${owner.provider_account_key}:${owner.zoom_meeting_id}`;
    if (!groups.has(key)) groups.set(key, { owner, members: [] });
    groups.get(key).members.push(slot);
  }
  const inserts = [], updates = [], kept = new Set();
  const byId = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  for (const { owner, members } of groups.values()) {
    const from = String(owner.provider_account_key);
    const active = members.filter((slot) => target(slot.id));
    const targets = [...new Set(active.map((slot) => target(slot.id)))];
    if (!active.length || targets.every((account) => account === from)) continue;
    // A shared recurring meeting has one provider identity. Never split it implicitly.
    if (targets.length !== 1) return { error: { status: 409, message: "Weekly Schedules that share one Zoom meeting must move to the same Zoom account together." } };
    const to = targets[0];
    const id = zoomAccountMigrationId(classId, from, owner.zoom_meeting_id, to);
    const existing = byId.get(id);
    const slotIds = active.map((slot) => String(slot.id)).sort();
    kept.add(id);
    if (!existing) {
      inserts.push({ id, state: { phase: "READY", operationId: operationId(), classId, fromAccount: from, fromMeetingId: String(owner.zoom_meeting_id), fromHostId: String(owner.zoom_host_id ?? ""), toAccount: to, slotIds, requestedBy: actorId } });
      continue;
    }
    if (existing.state.phase === "COMMITTED" && typeof existing.state.revertedAt === "string") return { error: { status: 409, message: "This Class was moved back to its original Zoom meeting. Moving it to this Zoom account again needs a separate review; nothing was saved." } };
    if (existing.state.phase === "COMMITTED") return { error: { status: 409, message: "This Zoom account migration was already completed. Refresh Class details before saving." } };
    if (existing.state.superseded === true || JSON.stringify(existing.state.slotIds) !== JSON.stringify(slotIds)) {
      // Reopening keeps any meeting this receipt already created, so it is reused, not duplicated.
      const reopened = { ...existing.state, slotIds, requestedBy: actorId };
      delete reopened.superseded;
      updates.push({ id, before: existing.state, state: reopened });
    }
  }
  for (const receipt of receipts) {
    if (kept.has(receipt.id) || !isOpenZoomAccountMigration(receipt.state)) continue;
    if (!receipt.state.slotIds?.some((slotId) => submitted.has(String(slotId)))) continue;
    // Local only: any meeting it created stays recorded on the receipt for review.
    updates.push({ id: receipt.id, before: receipt.state, state: { ...receipt.state, superseded: true } });
  }
  return { inserts, updates };
}

/**
 * Compare a Zoom meeting's schedule with the saved Weekly Schedule. Shared by
 * Edit Date/Time verification (blocking after its PATCH), Account Migration
 * (a non-blocking warning) and host recovery (blocking). Duration uses the
 * same resolver as Import.
 */
export function zoomScheduleIssues(meeting, expected) {
  const duration = resolveZoomMeetingDuration(meeting, { expectedDuration: expected.duration });
  const schedule = [
    ...(meeting?.topic !== expected.topic ? ["topic"] : []),
    ...(!duration.ok || duration.matchesExpected !== true ? ["duration"] : []),
    ...(normalizeZoomMeeting(meeting, "", expected.account).startTime !== expected.startTime ? ["start_time"] : []),
    ...expected.startDates.flatMap((startDate) => validateZoomWeeklyMeeting(meeting, { startDate, weeklyDays: expected.weeklyDays }).errors),
  ];
  return { schedule: [...new Set(schedule)], duration };
}

/**
 * Strict identity of a migration's target meeting: exact meeting ID, the host
 * resolved by resolveZoomMeetingHost, this operation's marker, a live status
 * and a join link. Identity issues mean the meeting is not ours and is never
 * adopted. Schedule issues are reported separately; the caller decides
 * whether they block.
 */
export function zoomMigrationMeetingIssues(meeting, expected) {
  const identity = [
    ...(String(meeting?.id) !== String(expected.meetingId) ? ["identity"] : []),
    ...(meeting?.host_id !== expected.hostId ? ["host"] : []),
    ...(meeting?.agenda !== expected.agenda ? ["operation"] : []),
    ...(["deleted", "cancelled"].includes(String(meeting?.status ?? "").toLowerCase()) ? ["status"] : []),
    ...(!/^https:\/\//.test(String(meeting?.join_url ?? "")) ? ["join_url"] : []),
  ];
  if (identity.length) return { identity, schedule: [], duration: null };
  return { identity, ...zoomScheduleIssues(meeting, expected) };
}

const DURATION_REASONS = {
  TOP_LEVEL_DURATION_INVALID: "Zoom returned an invalid meeting duration",
  OCCURRENCE_DURATION_INVALID: "Zoom returned an invalid occurrence duration",
  OCCURRENCE_DURATION_MISSING: "an occurrence has no duration",
  OCCURRENCE_DURATION_CONFLICT: "Zoom occurrences have different durations",
  DURATION_MISSING: "Zoom returned no duration",
};

const minutesList = (values) => [...new Set(values)].map((value) => (value === null ? "invalid" : String(value))).join("/");

/**
 * Field list for Class Save feedback. Only allowlisted field names, reason
 * text and minute counts leave here: never provider text, IDs, links or tokens.
 */
export function zoomMigrationIssueSummary(issues) {
  const fields = [...(issues?.identity ?? []), ...(issues?.schedule ?? [])].map(String).filter((field) => /^[a-z_]+$/.test(field));
  const duration = issues?.duration;
  return fields.map((field) => {
    if (field !== "duration" || !duration) return field;
    const expected = duration.expectedDuration === null ? "" : `expected ${duration.expectedDuration} min`;
    const detail = duration.ok
      ? `Zoom has ${duration.resolvedDuration} min`
      : [DURATION_REASONS[duration.reason] ?? "Zoom duration could not be resolved",
        duration.occurrenceDurations.length ? `occurrences ${minutesList(duration.occurrenceDurations)} min` : ""].filter(Boolean).join(", ");
    return `duration: ${[expected, detail].filter(Boolean).join("; ")}`;
  }).join(", ");
}
