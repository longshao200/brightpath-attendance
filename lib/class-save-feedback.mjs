/** Only a confirmed Class write may enter this provider-only failure boundary. */
export async function completeSavedClassZoomSync(saved, request) {
  if (saved.classSaved !== true || saved.zoomSync !== "PENDING") return saved;
  try {
    const projection = await request({ action: "sync_saved_class_zoom", classId: saved.classId, changedZoomSlotIds: saved.changedZoomSlotIds });
    return { ...saved, zoomSync: projection.zoomSync ?? "FAILED", zoomMeetingId: projection.zoomMeetingId };
  } catch (error) {
    console.warn("brightpath_class_projection_failed", { path: "/api/app", operation: "sync_saved_class_zoom", provider: "ZOOM", status: error?.status ?? null, class_saved: true });
    // Includes empty/non-JSON gateway 502s. Never resend edit_class here.
    return { ...saved, zoomSync: "FAILED" };
  }
}

export function classSaveNotice(result) {
  const messages = ["Class saved."];
  if (result.zoomSync === "FAILED") messages.push("Zoom sync failed. Retry Zoom setup from Class details.");
  else if (result.zoomSync === "PENDING") messages.push("Zoom syncing.");
  else if (result.zoomSync === "SKIPPED" && result.zoomUnchanged === true) messages.push("Zoom meeting unchanged.");
  const calendar = result.calendarSync;
  if (result.calendarReconnectRequired) messages.push("Google Calendar permission missing. Reconnect in Settings, then Edit Class and Save to retry sync.");
  else if (calendar === "PARTIAL_FAILED") messages.push("Some Teacher calendars failed. Retry Calendar sync from Class details.");
  else if (calendar === "FAILED" || Number(calendar?.failed ?? 0) > 0) messages.push("Google Calendar sync failed. Edit Class and Save to retry sync.");
  else if (calendar === "NOT_CONNECTED") messages.push("Google Calendar not connected. Connect in Settings.");
  else if (calendar === "PENDING") messages.push("Google Calendar sync pending. Check its status in Class details.");
  return messages.join(" ");
}

/** Refresh carries the persisted Calendar result after deferred work finishes. */
export function reconcileSavedClassRefresh(saved, classRow) {
  if (!classRow || saved.classSaved !== true) return saved;
  const calendarStates = { SYNCED:"SYNCED", PARTIAL_FAILED:"PARTIAL_FAILED", PARTIAL_NOT_CONNECTED:"NOT_CONNECTED", AUTO_SYNC_OFF:"SKIPPED", SYNC_FAILED: "FAILED", NOT_CONNECTED: "NOT_CONNECTED", SYNCING: "PENDING", CALENDAR_ON: "SYNCED", CALENDAR_OFF: "SKIPPED" };
  return { ...saved, class: classRow, calendarSync: calendarStates[classRow.calendar_sync_status ?? classRow.calendar_status] ?? saved.calendarSync };
}
