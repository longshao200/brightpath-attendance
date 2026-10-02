import test from "node:test";
import assert from "node:assert/strict";
import { addDays, displayTime, minutes, monthDay, startOfWeek, weekday, weekRangeDate } from "../lib/zoom-schedule-formatters.mjs";

test("Zoom time formatters accept padded and unpadded database times", () => {
  assert.equal(minutes("8:00"), 480);
  assert.equal(minutes("08:00"), 480);
  assert.equal(minutes("8:00:00"), 480);
  assert.equal(displayTime("8:00"), displayTime("08:00"));
  assert.doesNotThrow(() => displayTime("8:00"));
});

test("Zoom time formatters reject malformed values without throwing", () => {
  for (const value of [null, undefined, "", "bad", "8", "08:75", "24:00", {}]) {
    assert.equal(minutes(value), null);
    assert.equal(displayTime(value), "—");
  }
});

test("Zoom date formatters handle valid dates and safely fall back for malformed dates", () => {
  assert.equal(startOfWeek("2026-10-01"), "2026-09-28");
  assert.equal(addDays("2026-10-01", 6), "2026-10-07");
  assert.notEqual(weekday("2026-10-01"), "—");
  assert.notEqual(monthDay("2026-10-01"), "—");
  assert.notEqual(weekRangeDate("2026-10-01"), "—");
  for (const value of ["", "2026-02-30", "not-a-date"]) {
    assert.equal(startOfWeek(value), "");
    assert.equal(addDays(value, 1), "");
    assert.equal(weekday(value), "—");
    assert.equal(monthDay(value), "—");
    assert.equal(weekRangeDate(value), "—");
  }
});
