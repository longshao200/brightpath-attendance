// Weekly Schedule rules that come from Zoom itself (page and server).
//
// Weekly rows on one Zoom account share one Zoom meeting. Zoom gives a weekly
// meeting one start time, one end time and at most fifty lessons; the weekdays,
// Start Dates and End Dates of the rows may differ.

import { MAX_OCCURRENCES, dateOf, lastLesson, seriesDates } from "./zoom-shared-meeting.mjs";

const day = value => String(value ?? "").slice(0, 10);
const minute = value => String(value ?? "").slice(0, 5);
const display = date => date.split("-").reverse().join("/");
const onZoom = slot => slot.platformType === "ZOOM" && slot.status !== "DISABLED";
const spec = slot => ({ slotId: String(slot.id), weekday: Number(slot.weekday), time: minute(slot.startTime) || "00:00", duration: 1,
  startDate: day(slot.startDate), endDate: day(slot.endDate) || null });
const ready = slot => /^\d{4}-\d{2}-\d{2}$/.test(day(slot.startDate));
/** Current rows on the same Zoom account: a row that has already ended is history. */
const together = (slots, slot, today) => slots.filter(row => onZoom(row) && ready(row) && row.providerAccountKey === slot.providerAccountKey
  && !(row.endDate && day(row.endDate) < today));
/** Every lesson date of these rows, not cut at fifty: cutting first drops a last
 * date that has no lesson, and fifty-one dates then look like fifty. */
const allDates = (rows, today) => seriesDates(rows.map(spec), today, 400);
const timeKey = slot => `${minute(slot.startTime)}-${minute(slot.endTime)}`;

/** Zoom rows that are new, or whose Zoom schedule differs from the saved one. */
export function changedZoomRows(slots, saved) {
  const before = new Map(saved.map(row => [String(row.id), row]));
  return slots.filter(onZoom).filter(slot => {
    const old = before.get(String(slot.id));
    return !old || !onZoom(old) || old.providerAccountKey !== slot.providerAccountKey || timeKey(old) !== timeKey(slot)
      || day(old.startDate) !== day(slot.startDate) || day(old.endDate) !== day(slot.endDate);
  });
}

/** The error to show, or null. Rows saved earlier with different times stay
 * allowed until one of them gets a new time or a row is added.
 * @param {any[]} slots @param {any[]} [saved] @param {string} [today] */
export function zoomWeeklyRuleError(slots, saved = [], today = dateOf(Date.now())) {
  const before = new Map(saved.map(row => [String(row.id), row]));
  for (const slot of changedZoomRows(slots, saved)) {
    const group = together(slots, slot, today), old = before.get(String(slot.id));
    if (!group.includes(slot)) continue;
    const sameAsSaved = row => {
      const was = before.get(String(row.id));
      return Boolean(was) && onZoom(was) && was.providerAccountKey === row.providerAccountKey && timeKey(was) === timeKey(row);
    };
    const other = group.find(row => timeKey(row) !== timeKey(slot) && !(old && sameAsSaved(slot) && sameAsSaved(row)));
    if (other) {
      return `Weekly Schedules on the same Zoom account share one Zoom meeting and must have the same start and end time. Weekly Schedule ${slots.indexOf(other) + 1} is ${timeKey(other)}; Weekly Schedule ${slots.indexOf(slot) + 1} is ${timeKey(slot)}.`;
    }
    // An empty End Date is not refused: the page fills it from the same rule.
    const full = allDates(group, today);
    if (full.length > MAX_OCCURRENCES && group.some(row => row.endDate && day(row.endDate) > full[MAX_OCCURRENCES - 1] && lastLesson([spec(row)], today) > full[MAX_OCCURRENCES - 1])) {
      return `One Zoom meeting holds at most ${MAX_OCCURRENCES} lessons. Set the End Date of the Weekly Schedules on this Zoom account to ${display(full[MAX_OCCURRENCES - 1])} or earlier.`;
    }
  }
  return null;
}

/** Fill the End Date of Zoom rows with the last lesson Zoom can hold (the
 * fiftieth, counted over all rows on the same account). `ids` are the rows just
 * added or changed. Set are: an empty End Date on their account, one this rule
 * filled earlier (`endDateAuto`), and one that no longer fits because the rows
 * together now have more than fifty lessons. Other End Dates stay.
 * @param {any[]} slots @param {string[]} ids @param {string} [today] */
export function fillZoomEndDates(slots, ids, today = dateOf(Date.now())) {
  const accounts = new Set(slots.filter(slot => onZoom(slot) && ids.includes(slot.id)).map(slot => slot.providerAccountKey));
  const current = slot => onZoom(slot) && ready(slot) && !(slot.endDate && !slot.endDateAuto && day(slot.endDate) < today);
  const open = slot => current(slot) && (slot.endDateAuto || (!slot.endDate && accounts.has(slot.providerAccountKey)));
  const cleared = slots.map(slot => open(slot) ? { ...slot, endDate: "" } : slot);
  return cleared.map((slot, index) => {
    const affected = open(slots[index]) || (current(slot) && accounts.has(slot.providerAccountKey));
    if (!affected) return slots[index];
    const all = allDates(together(cleared, slot, today), today), dates = all.slice(0, MAX_OCCURRENCES);
    if (!open(slots[index]) && (all.length <= MAX_OCCURRENCES || lastLesson([spec(slot)], today) <= dates.at(-1))) return slots[index];
    const own = dates.filter(date => new Date(`${date}T00:00:00Z`).getUTCDay() === Number(slot.weekday) && date >= day(slot.startDate));
    const endDate = own.at(-1) ?? (open(slots[index]) ? seriesDates([spec(slot)], today).at(-1) : slot.endDate) ?? "";
    return { ...slot, endDate, endDateAuto: true, endDateFromZoom: false };
  });
}

/** A new Start Date sets the weekday and, on Zoom, always a new automatic End
 * Date, also when the row had a saved or typed one. It can be changed by hand
 * afterwards. An emptied Start Date fills nothing until a date is chosen.
 * @param {any[]} slots @param {string} id @param {string} startDate @param {string} [today] */
export function changeStartDate(slots, id, startDate, today = dateOf(Date.now())) {
  return fillZoomEndDates(slots.map(slot => slot.id !== id ? slot : { ...slot, startDate,
    weekday: startDate ? new Date(`${startDate}T00:00:00Z`).getUTCDay() : slot.weekday,
    ...(onZoom(slot) ? { endDate: "", endDateAuto: false, endDateFromZoom: false } : {}) }), [id], today);
}
