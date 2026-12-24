// One rule for Add Class, Import from Zoom and Edit Class (page and server).
//
// Two Weekly Schedule rows with the same weekday, start time, end time and
// platform are a duplicate when any date has both rows teaching. Start and End
// Date are inclusive; an empty End Date runs on. Zoom rows whose dates never
// meet are allowed on any Zoom account: the same account shares one meeting,
// another account has its own. Other platforms keep the earlier rule, where
// the same weekday and time is a duplicate whatever the dates.

const PREFIX = "Duplicate identical Weekly Slots are not allowed";

const day = value => String(value ?? "").slice(0, 10);
const minute = value => String(value ?? "").slice(0, 5);

/**
 * @param {Array<{weekday: number, startTime: string, endTime: string, platformType: string,
 *   platformOtherName?: string | null, startDate: string, endDate?: string | null}>} slots
 * @returns {string | null} the error to show, or null when no two rows clash
 */
export function weeklySlotDuplicateError(slots) {
  for (let i = 1; i < slots.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = slots[j], b = slots[i];
      const same = Number(a.weekday) === Number(b.weekday) && minute(a.startTime) === minute(b.startTime)
        && minute(a.endTime) === minute(b.endTime) && a.platformType === b.platformType
        && String(a.platformOtherName ?? "") === String(b.platformOtherName ?? "");
      if (!same) continue;
      if (a.platformType !== "ZOOM") return `${PREFIX}.`;
      const aEnd = day(a.endDate) || null, bEnd = day(b.endDate) || null;
      const apart = (aEnd && aEnd < day(b.startDate)) || (bEnd && bEnd < day(a.startDate));
      if (apart) continue;
      // Both rows start on their weekday, so the later Start Date is the first
      // date that has both.
      const [early, late, earlyRow, lateRow] = day(a.startDate) <= day(b.startDate) ? [a, b, j + 1, i + 1] : [b, a, i + 1, j + 1];
      const from = day(late.startDate);
      if (!(early.endDate ? day(early.endDate) : "")) {
        return `${PREFIX}: Weekly Schedule ${earlyRow} has no End Date and overlaps Weekly Schedule ${lateRow} from ${from}. Set an End Date for Weekly Schedule ${earlyRow}.`;
      }
      return `${PREFIX}: Weekly Schedule ${earlyRow} and Weekly Schedule ${lateRow} both teach on ${from}.`;
    }
  }
  return null;
}
