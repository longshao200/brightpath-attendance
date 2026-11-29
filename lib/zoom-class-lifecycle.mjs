const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";

export function isZoomResourceAbsent(error) {
  return error?.status === 404 || error?.zoomCode === 3001;
}

export function zoomCleanupErrorCode(error) {
  const codes = ["zoom_provider_account_invalid", "zoom_meeting_identity_invalid", "zoom_archive_mapping_identity_mismatch",
    "zoom_archive_occurrences_unavailable", "zoom_archive_occurrence_time_invalid", "zoom_archive_occurrence_identity_missing", "zoom_archive_cleanup_unconfirmed", "zoom_not_configured"];
  return codes.includes(error?.message) ? error.message : undefined;
}

export async function removeOwnedZoomMappings({ mappings, operation, deleteMeeting, markMissing, deleteMapping, isAbsent, onFailure, alreadyCleaned }) {
  const owned = mappings.filter((row) => row.disposition === "LINKED");
  const process=async(resource) => {
    const persistResult = async () => operation === "archive" ? markMissing(resource) : deleteMapping(resource);
    try {
      if (!["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"].includes(resource.provider_account_key)) throw new Error("zoom_provider_account_invalid");
      if (!/^\d+$/.test(String(resource.zoom_meeting_id)) || !Number.isSafeInteger(Number(resource.zoom_meeting_id)) || Number(resource.zoom_meeting_id) <= 0) throw new Error("zoom_meeting_identity_invalid");
      try {
        // Persisted successful cleanup is an idempotency receipt. In particular,
        // retrying Account 2 must not require another Account 1 delete/token.
        if (resource.reconciliation_state !== "PROVIDER_MISSING" && !(operation === "archive" && await alreadyCleaned?.(resource))) await deleteMeeting(resource);
      } catch (error) {
        if (!(await isAbsent(error, resource))) throw error;
      }
      await persistResult();
      return { ok: true, providerAccountKey: String(resource.provider_account_key), classSlotId: String(resource.class_slot_id ?? "legacy") };
    } catch (error) {
      onFailure?.(error, resource);
      return { ok: false, providerAccountKey: String(resource.provider_account_key), classSlotId: String(resource.class_slot_id ?? "legacy"),
        zoomMeetingId: String(resource.zoom_meeting_id),
        ...(Number.isInteger(error?.status) ? { providerStatus: error.status, providerCode: error.zoomCode ?? null } : {}),
        ...(zoomCleanupErrorCode(error) ? { cleanupErrorCode: zoomCleanupErrorCode(error) } : {}),
        errorName: error instanceof Error ? error.name : typeof error };
    }
  };
  const results=new Array(owned.length);
  let cursor=0;
  const worker=async()=>{while(cursor<owned.length){const index=cursor++;results[index]=await process(owned[index]);}};
  await Promise.all(Array.from({length:operation==='archive'?Math.min(2,owned.length):owned.length},worker));
  const removed = results.filter((result) => result.ok).length;
  const failed = results.length - removed;
  return {
    status: failed ? "FAILED" : owned.length ? "REMOVED" : "SKIPPED",
    removed,
    failed,
    failures: results.filter((result) => !result.ok).map((result) => Object.fromEntries(Object.entries(result).filter(([key]) => key !== "ok"))),
  };
}

/** Archive only future fixed occurrences. A malformed provider response cannot
 * establish successful cleanup, and a recurring series is never deleted here. */
export async function removeFutureZoomOccurrences({ getMeeting, deleteOccurrence, now = Date.now(), noFixedTime = false }) {
  const future = (meeting) => {
    // Only a Class Meeting V1 No Fixed Time (type 3) meeting: it has no provider
    // occurrences, BrightPath owns its schedule, so nothing is scheduled to remove.
    if (noFixedTime && meeting.type === 3) return [];
    if (meeting.type !== 8 || !Array.isArray(meeting.occurrences)) throw new Error("zoom_archive_occurrences_unavailable");
    return meeting.occurrences.filter((row) => {
      if (row.status === "deleted") return false;
      const start = Date.parse(row.start_time);
      if (!Number.isFinite(start)) throw new Error("zoom_archive_occurrence_time_invalid");
      if (start < now) return false;
      if (!row.occurrence_id) throw new Error("zoom_archive_occurrence_identity_missing");
      return true;
    });
  };
  const pending=future(await getMeeting());
  let cursor=0;
  const failures=[];
  const worker=async()=>{
    while(cursor<pending.length){
      const occurrence=pending[cursor++];
      try { await deleteOccurrence(occurrence.occurrence_id); }
      catch(error){
        // A lost delete response still requires an exact authoritative check.
        try{if(future(await getMeeting()).some(row=>row.occurrence_id===occurrence.occurrence_id))failures.push(error);}
        catch(confirmation){failures.push(confirmation);}
      }
    }
  };
  await Promise.all(Array.from({length:Math.min(4,pending.length)},worker));
  if(failures.length)throw failures[0];
  if (future(await getMeeting()).length) throw new Error("zoom_archive_cleanup_unconfirmed");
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
export async function restoreExactZoomOccurrence({ lessonDate, startTime, getMeeting, expectedOccurrenceId, endTime }) {
  const meeting = await getMeeting();
  const occurrence = occurrenceAt(meeting.occurrences, lessonDate, startTime);
  if (!occurrence?.occurrence_id) return "TARGET_MISSING";
  if (expectedOccurrenceId && occurrence.occurrence_id !== expectedOccurrenceId) return "IDENTITY_MISMATCH";
  if (endTime) {
    const startMinutes = Number(startTime.slice(0,2)) * 60 + Number(startTime.slice(3,5));
    const endMinutes = Number(endTime.slice(0,2)) * 60 + Number(endTime.slice(3,5));
    const duration = (endMinutes - startMinutes + 1440) % 1440;
    if (Number(occurrence.duration ?? meeting.duration) !== duration) return "TIMING_MISMATCH";
  }
  return "MATCHED";
}
