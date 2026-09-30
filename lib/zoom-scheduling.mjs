export const ZOOM_BOOKING_STATUSES = ["PENDING", "BOOKED", "REJECTED", "CANCELLED"];
export const ZOOM_LESSON_TYPES = ["REPLACEMENT", "EXTRA"];

export function intervalsOverlap(existingStart, existingEnd, newStart, newEnd) {
  return existingStart < newEnd && existingEnd > newStart;
}

export function validateZoomBookingInput(input) {
  if (!ZOOM_LESSON_TYPES.includes(input.type)) throw new Error("Type must be Replacement or Extra Lesson.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.lessonDate)) throw new Error("Select a valid Date.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.endTime)) throw new Error("Select valid Start and End Times.");
  if (input.startTime >= input.endTime) throw new Error("End Time must be later than Start Time.");
}

export function capacityConflict(items, candidate, capacity = 1, excludedBookingId = "") {
  const occupied = items.filter((item) => (!excludedBookingId || String(item.bookingId ?? "") !== excludedBookingId)
    && item.date === candidate.date
    && item.active !== false
    && intervalsOverlap(item.start, item.end, candidate.start, candidate.end));
  return occupied.length >= Math.max(1, Number(capacity) || 1) ? occupied : [];
}
