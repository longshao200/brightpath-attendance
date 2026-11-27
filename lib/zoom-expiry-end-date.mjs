// Zoom recurrence expiry -> Weekly Slot End Date (Edit Class draft only).
// Pure helpers: no provider calls and no persistence. The derived End Date is
// saved only through the normal Class Save, which retires later Regular lessons
// with the existing End Date ("Class schedule changed") behaviour.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD -> DD/MM/YYYY (calendar date, no time-zone shift). */
export function formatExpiryDate(date) {
  const value = String(date ?? "").slice(0, 10);
  if (!ISO_DATE.test(value)) return value;
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

/** The inspection result for a draft slot, only while its Zoom Account still matches the inspected identity. */
export function expiryForSlot(slot, expiryBySlotId) {
  const expiry = expiryBySlotId?.[slot.id];
  if (!expiry) return undefined;
  if (expiry.providerAccountKey && expiry.providerAccountKey !== slot.providerAccountKey) return undefined;
  return expiry;
}

/**
 * Fill an EMPTY End Date from a RELIABLE Zoom expiry, per slot.
 * Never overwrites a configured End Date; ignores every non-RELIABLE status;
 * skips slots whose weekday or Zoom Account changed since the stored schedule
 * was inspected, non-Zoom slots, and an expiry earlier than the slot Start Date.
 * Slot IDs, Teachers, Platform and Zoom Account are carried over unchanged.
 */
export function applyZoomExpiryEndDates(slots, expiryBySlotId, inspectedSlots = []) {
  const inspectedWeekday = new Map(inspectedSlots.map((slot) => [String(slot.id), Number(slot.weekday)]));
  let changed = false;
  const next = slots.map((slot) => {
    const expiry = expiryForSlot(slot, expiryBySlotId);
    if (!expiry || expiry.status !== "RELIABLE" || !ISO_DATE.test(String(expiry.expiryDate ?? ""))) return slot;
    if (slot.platformType !== "ZOOM" || slot.status === "DISABLED") return slot;
    if (slot.endDate) return slot;
    if (!inspectedWeekday.has(String(slot.id)) || inspectedWeekday.get(String(slot.id)) !== Number(slot.weekday)) return slot;
    if (slot.startDate && expiry.expiryDate < slot.startDate) return slot;
    changed = true;
    return { ...slot, endDate: expiry.expiryDate, endDateFromZoom: true };
  });
  return changed ? next : slots;
}

const NO_ZOOM_CHANGE = "BrightPath will not create or change any Zoom meeting.";

/**
 * Wording shown beside the Zoom Account. Returns null when nothing should be shown.
 * tone: "info" | "warning" | "error" | "muted".
 */
export function zoomExpiryNotice({ expiry, endDate, startDate, derived }) {
  if (!expiry) return null;
  if (expiry.status === "MEETING_MISSING") return { tone: "error", text: "The linked Zoom meeting ID was not found on its Zoom account. This is a missing meeting, not an expired recurrence." };
  if (expiry.status === "UNKNOWN") return { tone: "muted", text: "Zoom recurrence end could not be determined reliably. End Date was not changed." };
  if (expiry.status === "UNAVAILABLE") return { tone: "muted", text: "Zoom recurrence end could not be checked right now. End Date was not changed." };
  if (expiry.status !== "RELIABLE" || !expiry.expiryDate) return null;
  const zoomEnd = formatExpiryDate(expiry.expiryDate);
  if (!endDate) {
    if (startDate && expiry.expiryDate < startDate) return { tone: "warning", text: `Zoom recurring meeting ended on ${zoomEnd}, before this schedule's Start Date. End Date was not set automatically. ${NO_ZOOM_CHANGE}` };
    return { tone: "muted", text: `Zoom recurring meeting ends on ${zoomEnd}. End Date is empty, so this schedule stays open-ended.` };
  }
  if (endDate === expiry.expiryDate) {
    if (!derived) return { tone: "muted", text: `End Date matches the Zoom recurring meeting expiry (${zoomEnd}).` };
    const count = expiry.futureLessonsAfterExpiry;
    const impact = typeof count === "number"
      ? count > 0
        ? ` Saving will cancel ${count} future Regular Lesson${count === 1 ? "" : "s"} of this Weekly Slot after ${zoomEnd}. Lessons on or before ${zoomEnd}, Attendance history and the Zoom meeting are not changed.`
        : ` No future Regular Lessons of this Weekly Slot are scheduled after ${zoomEnd}, so none will be cancelled.`
      : "";
    return { tone: count > 0 ? "warning" : "info", text: `End Date automatically set to match the Zoom recurring meeting expiry: ${zoomEnd}.${impact} ${NO_ZOOM_CHANGE}` };
  }
  const yours = formatExpiryDate(endDate);
  if (expiry.expiryDate < endDate) return { tone: "warning", text: `Zoom recurring meeting ends on ${zoomEnd}, before this schedule's End Date (${yours}). Your End Date is kept. ${NO_ZOOM_CHANGE} Keep this End Date, or change it manually.` };
  return { tone: "muted", text: `Zoom recurring meeting continues to ${zoomEnd}, after this schedule's End Date (${yours}). Your End Date is kept.` };
}
