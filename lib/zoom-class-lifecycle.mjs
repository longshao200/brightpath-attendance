const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";

export function isZoomResourceAbsent(error) {
  return error?.status === 404 || error?.zoomCode === 3001;
}

export async function removeOwnedZoomMappings({ mappings, operation, deleteMeeting, markMissing, deleteMapping, isAbsent, onFailure }) {
  const owned = mappings.filter((row) => row.disposition === "LINKED" && row.zoom_meeting_id);
  const results = await Promise.all(owned.map(async (resource) => {
    const persistResult = async () => operation === "archive" ? markMissing(resource) : deleteMapping(resource);
    try {
      try {
        // Persisted successful cleanup is an idempotency receipt. In particular,
        // retrying Account 2 must not require another Account 1 delete/token.
        if (resource.reconciliation_state !== "PROVIDER_MISSING") await deleteMeeting(resource);
      } catch (error) {
        if (!(await isAbsent(error, resource))) throw error;
      }
      await persistResult();
      return { ok: true, providerAccountKey: String(resource.provider_account_key), classSlotId: String(resource.class_slot_id ?? "legacy") };
    } catch (error) {
      onFailure?.(error, resource);
      return { ok: false, providerAccountKey: String(resource.provider_account_key), classSlotId: String(resource.class_slot_id ?? "legacy") };
    }
  }));
  const removed = results.filter((result) => result.ok).length;
  const failed = results.length - removed;
  return {
    status: failed ? "FAILED" : owned.length ? "REMOVED" : "SKIPPED",
    removed,
    failed,
    failures: results.filter((result) => !result.ok).map(({ providerAccountKey, classSlotId }) => ({ providerAccountKey, classSlotId })),
  };
}

export function occurrenceAt(occurrences, lessonDate, startTime) {
  return occurrences?.find((item) => {
    if (!item.start_time || item.status === "deleted" || Number.isNaN(Date.parse(item.start_time))) return false;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: MALAYSIA_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(item.start_time));
    const value = (type) => parts.find((part) => part.type === type)?.value;
    return `${value("year")}-${value("month")}-${value("day")}` === lessonDate
      && `${value("hour")}:${value("minute")}` === startTime.slice(0, 5);
  });
}

export function selectOccurrenceMapping(classSlotId, slotMapping, legacyMapping) {
  if (classSlotId) return slotMapping;
  return legacyMapping?.class_slot_id == null ? legacyMapping : null;
}

export async function removeExactZoomOccurrence({ lessonDate, startTime, getMeeting, deleteOccurrence, isAbsent, beforeDelete }) {
  let meeting;
  try {
    meeting = await getMeeting();
  } catch (error) {
    if (isAbsent(error)) {
      // A failed mutation/read is not proof of absence: confirm the same identity.
      try { meeting = await getMeeting(); }
      catch (confirmation) { if (isAbsent(confirmation)) return "ALREADY_ABSENT"; throw confirmation; }
    } else {
      throw error;
    }
  }

  const occurrence = occurrenceAt(meeting.occurrences, lessonDate, startTime);
  if (!occurrence) return "ALREADY_ABSENT";
  if (!occurrence.occurrence_id) throw new Error("zoom_occurrence_identity_missing");
  await beforeDelete?.(occurrence.occurrence_id);
  try {
    await deleteOccurrence(occurrence.occurrence_id);
    return "REMOVED";
  } catch (error) {
    // A timeout may have committed too. Read the exact target before retrying.
    const confirmation = await getMeeting().catch((confirmationError) => {
      if (isAbsent(error) && isAbsent(confirmationError)) return { occurrences: [] };
      throw confirmationError;
    });
    if (!occurrenceAt(confirmation.occurrences, lessonDate, startTime)) return "ALREADY_ABSENT";
    if (!isAbsent(error)) throw error;
    return "FAILED";
  }
}

/** A deleted occurrence cannot be recovered by rewriting its recurring series.
 * Only confirm an existing exact occurrence; never manufacture provider history. */
export async function restoreExactZoomOccurrence({ lessonDate, startTime, getMeeting, expectedOccurrenceId }) {
  const meeting = await getMeeting();
  const occurrence = occurrenceAt(meeting.occurrences, lessonDate, startTime);
  if (!occurrence?.occurrence_id) return "TARGET_MISSING";
  if (expectedOccurrenceId && occurrence.occurrence_id !== expectedOccurrenceId) return "IDENTITY_MISMATCH";
  return "MATCHED";
}
