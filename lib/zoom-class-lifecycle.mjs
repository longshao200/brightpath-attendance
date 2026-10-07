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
        await deleteMeeting(resource);
      } catch (error) {
        if (!isAbsent(error, resource)) throw error;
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
    if (!item.start_time) return false;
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

export async function removeExactZoomOccurrence({ lessonDate, startTime, getMeeting, deleteOccurrence, isAbsent }) {
  let meeting;
  try {
    meeting = await getMeeting();
  } catch (error) {
    if (isAbsent(error)) return "ALREADY_ABSENT";
    throw error;
  }

  const occurrence = occurrenceAt(meeting.occurrences, lessonDate, startTime);
  if (!occurrence?.occurrence_id) return "ALREADY_ABSENT";
  try {
    await deleteOccurrence(occurrence.occurrence_id);
    return "REMOVED";
  } catch (error) {
    if (!isAbsent(error)) throw error;
  }

  try {
    meeting = await getMeeting();
  } catch (error) {
    if (isAbsent(error)) return "ALREADY_ABSENT";
    throw error;
  }
  return occurrenceAt(meeting.occurrences, lessonDate, startTime) ? "FAILED" : "ALREADY_ABSENT";
}