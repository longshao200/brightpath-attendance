import { isOpenZoomAccountMigration, ZOOM_ACCOUNT_MIGRATION_ACTION } from "./zoom-account-migration.mjs";
import { isZoomProviderAccountKey } from "./zoom-provider-accounts.mjs";

/**
 * Read-only inventory of everything that still depends on one Zoom provider
 * account, used before moving Classes from the legacy Zoom Account 2
 * (ZOOM_ACCOUNT_2) to the new Zoom Account 2 (ZOOM_ACCOUNT_4).
 *
 * Pure: the caller reads the rows (inside a read-only transaction) and this
 * function only sorts them into what the guarded Class migration may move and
 * what must stay with the old account. It never proposes deleting or
 * cancelling an old meeting, and it never treats an occurrence booking or a
 * historical receipt as a Class meeting (Decision Log 2026-11-30).
 *
 * Plans per Class meeting:
 * - MIGRATE: an ACTIVE Class with exactly one LINKED Weekly Schedule meeting on
 *   the source account and no open migration. Main Admin moves it through Edit
 *   Class; the verified create -> read-back -> mapping switch does the rest.
 * - IN_PROGRESS: an open migration receipt already exists. Retry it; do not
 *   start another one.
 * - REVIEW: anything ambiguous (archived Class, legacy Class-level mapping with
 *   no Weekly Schedule, slot pointers that disagree with the mapping, a missing
 *   host). Nothing is moved automatically.
 */
export function zoomAccountInventory({ sourceAccount = "ZOOM_ACCOUNT_2", targetAccount = "ZOOM_ACCOUNT_4", today, classes = [], mappings = [], slotPointers = [], bookings = [], receipts = [] }) {
  if (!isZoomProviderAccountKey(sourceAccount) || !isZoomProviderAccountKey(targetAccount) || sourceAccount === targetAccount) {
    throw new Error("zoom_inventory_accounts_invalid");
  }
  if (!/^\d{4}-\d\d-\d\d$/.test(String(today ?? ""))) throw new Error("zoom_inventory_today_invalid");
  const classById = new Map(classes.map((row) => [String(row.id), row]));
  const onSource = (row) => String(row.provider_account_key ?? "") === sourceAccount;
  const migrationReceipts = receipts.filter((row) => row.action === ZOOM_ACCOUNT_MIGRATION_ACTION).map((row) => ({ id: String(row.id), state: parse(row.metadata) }))
    .filter((row) => row.state && (row.state.fromAccount === sourceAccount || row.state.toAccount === sourceAccount));
  const zoomPointers = slotPointers.filter((row) => String(row.provider ?? "ZOOM") === "ZOOM");

  const classMeetings = [];
  for (const mapping of mappings.filter((row) => onSource(row) && row.disposition === "LINKED")) {
    const classId = String(mapping.class_id ?? "");
    const owner = classById.get(classId);
    const meetingId = String(mapping.zoom_meeting_id);
    const pointers = zoomPointers.filter((row) => String(row.class_id) === classId
      && (String(row.slot_id) === String(mapping.class_slot_id ?? "") || referencesMeeting(row.external_resource_id, meetingId, row.slot_id)));
    const open = migrationReceipts.filter((row) => row.state.classId === classId && row.state.fromAccount === sourceAccount
      && String(row.state.fromMeetingId) === meetingId && isOpenZoomAccountMigration(row.state));
    const reasons = [];
    if (!owner) reasons.push("CLASS_MISSING");
    else if (owner.status !== "ACTIVE") reasons.push(`CLASS_${String(owner.status ?? "UNKNOWN")}`);
    if (!mapping.class_slot_id) reasons.push("LEGACY_CLASS_LEVEL_MAPPING");
    if (!String(mapping.zoom_host_id ?? "").trim()) reasons.push("HOST_MISSING");
    if (!pointers.length) reasons.push("NO_WEEKLY_SCHEDULE_POINTER");
    if (pointers.some((row) => !onSource(row) && String(row.provider_account_key ?? "") !== targetAccount)) reasons.push("POINTER_ON_OTHER_ACCOUNT");
    if (open.length > 1) reasons.push("MULTIPLE_OPEN_MIGRATIONS");
    // Moved back to this original meeting on owner request: moving it forward again needs its own review.
    if (migrationReceipts.some((row) => row.state.classId === classId && row.state.fromAccount === sourceAccount && String(row.state.fromMeetingId) === meetingId
      && row.state.phase === "COMMITTED" && typeof row.state.revertedAt === "string")) reasons.push("MIGRATION_REVERTED");
    const plan = open.length === 1 && reasons.every((reason) => reason === "NO_WEEKLY_SCHEDULE_POINTER") ? "IN_PROGRESS" : reasons.length ? "REVIEW" : "MIGRATE";
    classMeetings.push({
      classId, className: owner ? String(owner.name ?? "") : null, classStatus: owner ? String(owner.status ?? "") : null,
      meetingId, hostIdPresent: Boolean(String(mapping.zoom_host_id ?? "").trim()), classSlotId: mapping.class_slot_id ? String(mapping.class_slot_id) : null,
      slotIds: [...new Set(pointers.map((row) => String(row.slot_id)))].sort(),
      pointerAccounts: [...new Set(pointers.map((row) => String(row.provider_account_key ?? "")))].sort(),
      pointerStatuses: [...new Set(pointers.map((row) => String(row.status ?? "")))].sort(),
      openMigrationIds: open.map((row) => row.id), plan, reasons,
    });
  }
  classMeetings.sort((a, b) => a.classId.localeCompare(b.classId) || a.meetingId.localeCompare(b.meetingId));

  // Slot pointers on the source account that no LINKED mapping explains.
  const explained = new Set(classMeetings.flatMap((row) => row.slotIds));
  const orphanSlotPointers = zoomPointers.filter((row) => onSource(row) && !explained.has(String(row.slot_id)))
    .map((row) => ({ classId: String(row.class_id ?? ""), slotId: String(row.slot_id), externalResourceId: String(row.external_resource_id ?? ""), status: String(row.status ?? ""), plan: "REVIEW" }))
    .sort((a, b) => a.slotId.localeCompare(b.slotId));

  // Bookings are occurrence-specific. They stay on the account they were booked
  // on; the Class migration never moves them.
  const sourceBookings = bookings.filter(onSource).map((row) => {
    const live = ["PENDING", "BOOKED"].includes(String(row.status)) && String(row.lesson_date ?? "") >= today;
    return {
      bookingId: String(row.id), classId: String(row.class_id ?? ""), lessonType: String(row.lesson_type ?? ""), lessonDate: String(row.lesson_date ?? ""),
      status: String(row.status ?? ""), providerStatus: String(row.provider_status ?? ""), providerMeetingKind: String(row.provider_meeting_kind ?? ""),
      providerMeetingIdPresent: Boolean(String(row.provider_meeting_id ?? "").trim()),
      plan: live ? "OCCURRENCE_REVIEW" : "HISTORICAL_RETAIN",
    };
  }).sort((a, b) => a.lessonDate.localeCompare(b.lessonDate) || a.bookingId.localeCompare(b.bookingId));

  const otherReceipts = new Map();
  for (const row of receipts) {
    if (row.action === ZOOM_ACCOUNT_MIGRATION_ACTION || !String(row.metadata ?? "").includes(`"${sourceAccount}"`)) continue;
    otherReceipts.set(String(row.action), (otherReceipts.get(String(row.action)) ?? 0) + 1);
  }

  const ignoredMappings = mappings.filter((row) => onSource(row) && row.disposition !== "LINKED").length;
  const count = (plan) => classMeetings.filter((row) => row.plan === plan).length;
  const liveBookings = sourceBookings.filter((row) => row.plan === "OCCURRENCE_REVIEW").length;
  const openMigrations = migrationReceipts.filter((row) => isOpenZoomAccountMigration(row.state));
  return {
    sourceAccount, targetAccount, today,
    summary: {
      linkedClassMeetings: classMeetings.length, migrate: count("MIGRATE"), inProgress: count("IN_PROGRESS"), review: count("REVIEW"),
      ignoredMappings, orphanSlotPointers: orphanSlotPointers.length,
      bookings: sourceBookings.length, liveBookings, historicalBookings: sourceBookings.length - liveBookings,
      openMigrations: openMigrations.length,
      committedMigrationsFromSource: migrationReceipts.filter((row) => row.state.phase === "COMMITTED" && row.state.fromAccount === sourceAccount).length,
      otherReceipts: Object.fromEntries([...otherReceipts].sort(([a], [b]) => a.localeCompare(b))),
      // Retiring the old account is always a separate decision. This only says
      // whether anything live still points at it.
      liveDependenciesRemain: classMeetings.length > 0 || orphanSlotPointers.length > 0 || liveBookings > 0 || openMigrations.length > 0,
    },
    classMeetings, orphanSlotPointers, bookings: sourceBookings,
    migrations: migrationReceipts.map((row) => ({ id: row.id, phase: String(row.state.phase ?? ""), superseded: row.state.superseded === true, classId: String(row.state.classId ?? ""),
      fromAccount: String(row.state.fromAccount ?? ""), fromMeetingId: String(row.state.fromMeetingId ?? ""), toAccount: String(row.state.toAccount ?? ""),
      meetingIdPresent: Boolean(row.state.meetingId), oldMeetingRetained: row.state.oldMeetingRetained === true }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function parse(value) {
  if (value && typeof value === "object") return value;
  try { return JSON.parse(String(value ?? "")); } catch { return null; }
}

const referencesMeeting = (reference, meetingId, slotId) =>
  String(reference) === String(meetingId) || reference === `zoom-series:${String(meetingId)}:slot:${String(slotId)}`;
