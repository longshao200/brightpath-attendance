export function reportMonthWindow(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const [year, month] = value.split("-").map(Number);
  return {
    start: `${value}-01`,
    end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
    label: new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
  };
}

export function slotOccursInReportMonth(slot, start, end) {
  const first = String(slot.start_date) > start ? String(slot.start_date) : start;
  const date = new Date(`${first}T00:00:00Z`);
  const delta = (Number(slot.weekday) - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + delta);
  // An inclusive slot End Date before the month's first occurrence excludes the slot.
  const lastDate = slot.end_date ? String(slot.end_date).slice(0, 10) : end;
  return date.toISOString().slice(0, 10) <= (lastDate < end ? lastDate : end);
}