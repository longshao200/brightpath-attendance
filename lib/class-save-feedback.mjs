import { zoomProviderAccountLabel } from "./zoom-provider-accounts.mjs";

/** Account-switch and schedule-sync detail the server returns beside zoomSync. */
function zoomDetail(body) {
  if (!body || typeof body !== "object") return {};
  return Object.fromEntries(["zoomMigrations", "zoomScheduleSync", "zoomScheduleFailureReason", "zoomFailureReason"]
    .filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
}

/** Only a confirmed Class write may enter this provider-only failure boundary. */
export async function completeSavedClassZoomSync(saved, request) {
  if (saved.classSaved !== true || saved.zoomSync !== "PENDING") return saved;
  try {
    const projection = await request({ action: "sync_saved_class_zoom", classId: saved.classId, changedZoomSlotIds: saved.changedZoomSlotIds });
    return { ...saved, zoomSync: projection.zoomSync ?? "FAILED", zoomMeetingId: projection.zoomMeetingId, ...zoomDetail(projection) };
  } catch (error) {
    console.warn("brightpath_class_projection_failed", { path: "/api/app", operation: "sync_saved_class_zoom", provider: "ZOOM", status: error?.status ?? null, class_saved: true });
    // Includes empty/non-JSON gateway 502s. Never resend edit_class here.
    // A 502 still carries which account switch committed and why sync failed.
    return { ...saved, zoomSync: "FAILED", ...zoomDetail(error?.body) };
  }
}

/** One line per account switch: committed (with any non-blocking schedule warning) or failed. */
function accountSwitchNotices(migrations) {
  return migrations.map((migration) => {
    const account = zoomProviderAccountLabel(migration?.toAccount);
    if (migration?.status === "COMMITTED") {
      return [`Zoom account switched to ${account}.`,
        migration.scheduleWarning ? `Warning: the Zoom meeting schedule differs from the saved schedule (${migration.scheduleWarning}); it was not changed automatically.` : ""].filter(Boolean).join(" ");
    }
    return `Zoom account switch to ${account} failed.${migration?.failureReason ? ` ${migration.failureReason}` : ""}`;
  });
}

/** The Zoom part of a save or Retry notice: account switches first, then schedule sync. */
export function zoomSyncNotice(result) {
  const migrations = Array.isArray(result.zoomMigrations) ? result.zoomMigrations : [];
  if (migrations.length) {
    const messages = accountSwitchNotices(migrations);
    const switchFailed = migrations.some((migration) => migration?.status !== "COMMITTED");
    // Older responses carry no zoomScheduleSync: a FAILED zoomSync with every switch committed is a schedule failure.
    const scheduleFailed = result.zoomScheduleSync === "FAILED" || (result.zoomScheduleSync === undefined && result.zoomSync === "FAILED" && !switchFailed);
    if (scheduleFailed) messages.push("Zoom schedule sync failed.");
    if (scheduleFailed || switchFailed) messages.push("Retry Zoom setup from Class details.");
    return messages.join(" ");
  }
  if (result.zoomSync === "FAILED") return "Zoom sync failed. Retry Zoom setup from Class details.";
  if (result.zoomSync === "PENDING") return "Zoom syncing.";
  if (result.zoomSync === "SKIPPED" && result.zoomUnchanged === true) return "Zoom meeting unchanged.";
  return "";
}

export function classSaveNotice(result) {
  const messages = ["Class saved."];
  const zoom = zoomSyncNotice(result);
  if (zoom) messages.push(zoom);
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
