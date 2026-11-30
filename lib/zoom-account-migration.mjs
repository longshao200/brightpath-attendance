import { normalizeZoomMeeting } from "./zoom-import.mjs";
import { validateZoomWeeklyMeeting } from "./zoom-recurrence.mjs";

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

export function zoomAccountMigrationId(classId, fromAccount, fromMeetingId, toAccount) {
  return `zoom-account-migration:${classId}:${fromAccount}:${fromMeetingId}:${toAccount}`;
}

export function zoomAccountMigrationAgenda(operationId) {
  return `BrightPath Account Migration ${operationId}`;
}

export function isOpenZoomAccountMigration(state) {
  return Boolean(state) && state.phase !== "COMMITTED" && state.superseded !== true;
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
 */
export function planZoomAccountMigrations({ classId, actorId, actorIsMainAdmin, previousSlots, submittedSlots, mappings, receipts, operationId = () => crypto.randomUUID() }) {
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
    const changedNow = active.some((slot) => String(slot.provider_account_key ?? "") !== to);
    const id = zoomAccountMigrationId(classId, from, owner.zoom_meeting_id, to);
    const existing = byId.get(id);
    const slotIds = active.map((slot) => String(slot.id)).sort();
    if (!actorIsMainAdmin) {
      if (changedNow) return { error: { status: 403, message: "Only the Main Admin can move a Weekly Schedule to another Zoom account." } };
      // An earlier Main Admin request stays open; a Teacher save never starts or reopens one.
      if (existing && isOpenZoomAccountMigration(existing.state)) kept.add(id);
      continue;
    }
    kept.add(id);
    if (!existing) {
      inserts.push({ id, state: { phase: "READY", operationId: operationId(), classId, fromAccount: from, fromMeetingId: String(owner.zoom_meeting_id), fromHostId: String(owner.zoom_host_id ?? ""), toAccount: to, slotIds, requestedBy: actorId } });
      continue;
    }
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

/** Deterministic host choice on the target account: licensed users first, then by ID. */
export function zoomMigrationHost(users) {
  return [...users].filter((user) => user?.id).sort((a, b) => Number(b.type === 2) - Number(a.type === 2) || String(a.id).localeCompare(String(b.id)))[0] ?? null;
}

/**
 * Compare a read-back meeting with the migration's expectations. Identity
 * issues mean the meeting is not ours and must never be adopted; schedule
 * issues on our own meeting may be corrected with one PATCH by normal Edit
 * Class sync. The temporary Copy & Switch flow checks identity only.
 */
export function zoomMigrationMeetingIssues(meeting, expected, { identityOnly = false } = {}) {
  const identity = [
    ...(String(meeting?.id) !== String(expected.meetingId) ? ["identity"] : []),
    ...(meeting?.host_id !== expected.hostId ? ["host"] : []),
    ...(meeting?.agenda !== expected.agenda ? ["operation"] : []),
    ...(["deleted", "cancelled"].includes(String(meeting?.status ?? "").toLowerCase()) ? ["status"] : []),
    ...(!/^https:\/\//.test(String(meeting?.join_url ?? "")) ? ["join_url"] : []),
  ];
  if (identity.length || identityOnly) return { identity, schedule: [] };
  const normalized = normalizeZoomMeeting(meeting, "", expected.account);
  const schedule = [
    ...(meeting.topic !== expected.topic ? ["topic"] : []),
    ...(Number(meeting.duration) !== Number(expected.duration) ? ["duration"] : []),
    ...(normalized.startTime !== expected.startTime ? ["start_time"] : []),
    ...expected.startDates.flatMap((startDate) => validateZoomWeeklyMeeting(meeting, { startDate, weeklyDays: expected.weeklyDays }).errors),
  ];
  return { identity, schedule: [...new Set(schedule)] };
}
