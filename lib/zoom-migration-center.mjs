import { zoomAccountInventory } from "./zoom-account-inventory.mjs";
import { isOpenZoomAccountMigration, planZoomAccountMigrations, zoomAccountMigrationId, zoomSlotOwner, ZOOM_ACCOUNT_MIGRATION_ACTION } from "./zoom-account-migration.mjs";
import { zoomProviderAccountLabel } from "./zoom-provider-accounts.mjs";

/**
 * Temporary Main Admin Zoom Migration Center (Issue #358, Decision Log
 * 2026-11-30). Moves selected Classes from the old Zoom Account 2
 * (ZOOM_ACCOUNT_2) to the new Zoom Account 2 (ZOOM_ACCOUNT_4).
 *
 * This module is pure. It does not classify on its own: every Class row is
 * derived from zoomAccountInventory, and starting a migration only writes the
 * receipt that planZoomAccountMigrations returns. The provider work is the
 * existing verified engine in lib/zoom-class-sync.ts.
 *
 * Source and target are fixed here. The client never chooses them.
 */
export const ZOOM_MIGRATION_CENTER_SOURCE = "ZOOM_ACCOUNT_2";
export const ZOOM_MIGRATION_CENTER_TARGET = "ZOOM_ACCOUNT_4";

/**
 * What the new meeting does and does not carry over. The engine creates the
 * meeting from BrightPath's own Class and Weekly Slot data; it does not read
 * or copy the old meeting's settings.
 */
export const ZOOM_MIGRATION_COPIED = Object.freeze([
  "Meeting topic from the BrightPath Class name and subject",
  "Weekly schedule: weekdays, start date, start time, duration and Malaysia time zone",
]);
export const ZOOM_MIGRATION_NOT_COPIED = Object.freeze([
  "Old Meeting ID, join link and passcode (the new meeting gets its own)",
  "Old host (the configured host on the new account is used)",
  "Agenda/description (the new meeting's agenda holds the migration marker used for verification)",
  "Meeting settings such as waiting room, recording, alternative hosts and registration",
]);

const parse = (value) => {
  if (value && typeof value === "object") return value;
  try { return JSON.parse(String(value ?? "")); } catch { return null; }
};

/**
 * Per-Class view of the inventory.
 *
 * ELIGIBLE: every old Account 2 meeting of the Class is MIGRATE.
 * IN_PROGRESS: at least one open Account 2 -> Account 4 receipt, nothing in review.
 * NEEDS_REVIEW: any REVIEW meeting, or an open migration toward another account.
 * COMPLETED: no old Account 2 meeting left and a committed 2 -> 4 receipt.
 */
export function zoomMigrationCenter({ today, classes = [], mappings = [], slotPointers = [], bookings = [], receipts = [] }) {
  const source = ZOOM_MIGRATION_CENTER_SOURCE, target = ZOOM_MIGRATION_CENTER_TARGET;
  const inventory = zoomAccountInventory({ sourceAccount: source, targetAccount: target, today, classes, mappings, slotPointers, bookings, receipts });
  const classById = new Map(classes.map((row) => [String(row.id), row]));
  const parsedReceipts = receipts.filter((row) => row.action === ZOOM_ACCOUNT_MIGRATION_ACTION)
    .map((row) => ({ id: String(row.id), state: parse(row.metadata) }));
  const migrationReceipts = parsedReceipts.filter((row) => row.state?.fromAccount === source);
  const recoveredTargets = new Map(parsedReceipts.filter(({ state }) => state?.hostRecoveryOf && state.phase === "COMMITTED")
    .map(({ state }) => [state.hostRecoveryOf, state.meetingId]));
  const rows = new Map();
  const rowFor = (classId) => {
    if (!rows.has(classId)) {
      const owner = classById.get(classId);
      rows.set(classId, { classId, className: owner ? String(owner.name ?? "") : null, subject: owner?.subject == null ? null : String(owner.subject),
        classStatus: owner ? String(owner.status ?? "") : null, meetings: [], reasons: [], liveBookings: 0 });
    }
    return rows.get(classId);
  };

  for (const meeting of inventory.classMeetings) {
    const open = migrationReceipts.filter((row) => meeting.openMigrationIds.includes(row.id));
    let status = meeting.plan === "MIGRATE" ? "ELIGIBLE" : meeting.plan === "IN_PROGRESS" ? "IN_PROGRESS" : "NEEDS_REVIEW";
    const reasons = [...meeting.reasons.filter((reason) => !(status === "IN_PROGRESS" && reason === "NO_WEEKLY_SCHEDULE_POINTER"))];
    // This page only drives 2 -> 4. Another open move is left to Class details.
    if (open.some((row) => row.state.toAccount !== target)) { status = "NEEDS_REVIEW"; reasons.push("OPEN_MIGRATION_TO_OTHER_ACCOUNT"); }
    rowFor(meeting.classId).meetings.push({
      fromMeetingId: meeting.meetingId, slotIds: meeting.slotIds, status, reasons,
      migrationId: open[0]?.id ?? zoomAccountMigrationId(meeting.classId, source, meeting.meetingId, target),
      phase: open[0] ? String(open[0].state.phase ?? "") : null, newMeetingId: open[0]?.state.meetingId ? String(open[0].state.meetingId) : null,
    });
  }

  // #356 recovery: the mapping already moved, but the receipt never reached COMMITTED.
  for (const receipt of migrationReceipts.filter((row) => isOpenZoomAccountMigration(row.state))) {
    const classId = String(receipt.state.classId ?? "");
    if (inventory.classMeetings.some((row) => row.classId === classId && row.meetingId === String(receipt.state.fromMeetingId))) continue;
    const toTarget = receipt.state.toAccount === target;
    rowFor(classId).meetings.push({
      fromMeetingId: String(receipt.state.fromMeetingId ?? ""), slotIds: (receipt.state.slotIds ?? []).map(String).sort(),
      status: toTarget ? "IN_PROGRESS" : "NEEDS_REVIEW", reasons: toTarget ? ["MAPPING_SWITCHED_RECEIPT_OPEN"] : ["OPEN_MIGRATION_TO_OTHER_ACCOUNT"],
      migrationId: receipt.id, phase: String(receipt.state.phase ?? ""), newMeetingId: receipt.state.meetingId ? String(receipt.state.meetingId) : null,
    });
  }

  for (const receipt of migrationReceipts.filter((row) => row.state.phase === "COMMITTED" && row.state.toAccount === target)) {
    const classId = String(receipt.state.classId ?? "");
    const row = rowFor(classId);
    row.completed ??= [];
    const meetingId = String(recoveredTargets.get(receipt.id) ?? receipt.state.meetingId ?? "");
    row.completed.push({ migrationId: receipt.id, fromMeetingId: String(receipt.state.fromMeetingId ?? ""), newMeetingId: meetingId,
      committedAt: receipt.state.committedAt ? String(receipt.state.committedAt) : null, oldMeetingRetained: receipt.state.oldMeetingRetained === true,
      revertedAt: typeof receipt.state.revertedAt === "string" ? receipt.state.revertedAt : null,
      activeOnTarget: mappings.some((mapping) => String(mapping.class_id) === classId && mapping.provider_account_key === target
        && String(mapping.zoom_meeting_id) === meetingId && mapping.disposition === "LINKED") });
  }

  for (const booking of inventory.bookings) if (booking.plan === "OCCURRENCE_REVIEW" && rows.has(booking.classId)) rows.get(booking.classId).liveBookings += 1;

  const result = [...rows.values()].map((row) => {
    const statuses = row.meetings.map((meeting) => meeting.status);
    const state = statuses.includes("NEEDS_REVIEW") ? "NEEDS_REVIEW" : statuses.includes("IN_PROGRESS") ? "IN_PROGRESS" : statuses.includes("ELIGIBLE") ? "ELIGIBLE" : "COMPLETED";
    return {
      ...row, completed: row.completed ?? [], state,
      reasons: [...new Set(row.meetings.flatMap((meeting) => meeting.reasons))].sort(),
      action: state === "ELIGIBLE" ? "MIGRATE" : state === "IN_PROGRESS" ? "RESUME" : null,
      meetings: row.meetings.sort((a, b) => a.fromMeetingId.localeCompare(b.fromMeetingId)),
    };
  }).filter((row) => row.meetings.length || row.completed.length)
    .sort((a, b) => String(a.className ?? "").localeCompare(String(b.className ?? "")) || a.classId.localeCompare(b.classId));

  const count = (state) => result.filter((row) => row.state === state).length;
  return {
    sourceAccount: source, targetAccount: target, sourceLabel: zoomProviderAccountLabel(source), targetLabel: zoomProviderAccountLabel(target), today,
    summary: { eligible: count("ELIGIBLE"), inProgress: count("IN_PROGRESS"), completed: count("COMPLETED"), needsReview: count("NEEDS_REVIEW") },
    classes: result,
    // Never migrated by this page; listed so the owner can review them separately.
    retained: { orphanSlotPointers: inventory.summary.orphanSlotPointers, liveBookings: inventory.summary.liveBookings, historicalBookings: inventory.summary.historicalBookings },
    copied: ZOOM_MIGRATION_COPIED, notCopied: ZOOM_MIGRATION_NOT_COPIED,
  };
}

/**
 * What one Migration Center request may do for one Class, from fresh server
 * reads. Only the classId comes from the client.
 *
 * - ELIGIBLE meetings get the same receipt Edit Class would write
 *   (planZoomAccountMigrations, deterministic ID) and their Weekly Slot
 *   pointers move to the target account as DISABLED until the engine commits.
 * - IN_PROGRESS meetings resume their existing open receipt; nothing new is written.
 *
 * previousSlots: the Class's ACTIVE ZOOM slots {id, provider_account_key, external_resource_id}
 * mappings: the Class's LINKED zoom_class_mappings rows
 * receipts: the Class's ZOOM_ACCOUNT_MIGRATION receipts [{id, state}]
 */
export function planZoomMigrationCenterStart({ center, classId, actorId, previousSlots, mappings, receipts, operationId }) {
  const row = center.classes.find((item) => item.classId === String(classId));
  if (!row) return { error: { status: 404, message: "This Class has no Zoom Account 2 meeting to migrate." } };
  if (row.state === "NEEDS_REVIEW") return { error: { status: 409, message: `This Class needs review before it can be migrated (${row.reasons.join(", ")}).` }, row };
  if (row.state === "COMPLETED") return { row, completed: true, inserts: [], updates: [], pointerSlotIds: [], migrationIds: [] };
  const source = center.sourceAccount, target = center.targetAccount;
  const eligible = new Set(row.meetings.filter((meeting) => meeting.status === "ELIGIBLE").map((meeting) => meeting.fromMeetingId));
  const moving = previousSlots.filter((slot) => {
    const owner = zoomSlotOwner(slot, mappings);
    return owner && owner.provider_account_key === source && eligible.has(String(owner.zoom_meeting_id));
  });
  const ids = new Set([...eligible].map((meetingId) => zoomAccountMigrationId(String(classId), source, meetingId, target)));
  const plan = eligible.size ? planZoomAccountMigrations({
    classId: String(classId), actorId, actorIsMainAdmin: true, previousSlots: moving,
    submittedSlots: moving.map((slot) => ({ id: String(slot.id), status: "ACTIVE", platformType: "ZOOM", providerAccountKey: target })),
    mappings, receipts: receipts.filter((receipt) => ids.has(receipt.id)), ...(operationId ? { operationId } : {}),
  }) : { inserts: [], updates: [] };
  if (plan.error) return { error: plan.error, row };
  const planned = [...plan.inserts, ...plan.updates];
  // Each ELIGIBLE meeting must be covered by exactly its own receipt.
  if (planned.length !== eligible.size || planned.some((receipt) => !ids.has(receipt.id))) {
    return { error: { status: 409, message: "The Weekly Schedules of this Class changed. Refresh the Migration Center before retrying; nothing was migrated." }, row };
  }
  const resumed = row.meetings.filter((meeting) => meeting.status === "IN_PROGRESS").map((meeting) => meeting.migrationId);
  return {
    row, inserts: plan.inserts, updates: plan.updates,
    pointerSlotIds: [...new Set(planned.flatMap((receipt) => receipt.state.slotIds))].sort(),
    guards: planned.map((receipt) => ({ fromMeetingId: receipt.state.fromMeetingId, fromHostId: receipt.state.fromHostId })),
    migrationIds: [...planned.map((receipt) => receipt.id), ...resumed].sort(),
  };
}
