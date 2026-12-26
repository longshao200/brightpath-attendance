import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { component, hooks, elements, primitives, text } from "./support/component-runtime.mjs";
import * as zoomAccounts from "../lib/zoom-provider-accounts.mjs";
import { normalizeZoomMeeting, schedulesMatch, zoomImportIdentity } from "../lib/zoom-import.mjs";
import { constructZoomClassPrefill, forwardZoomImportReview } from "../lib/zoom-import-prefill.mjs";
import { planSharedMeeting } from "../lib/zoom-shared-meeting.mjs";

// Import reads the rows of a Class edited in BrightPath back from its one Zoom
// meeting: rows at different times and dates, plus moved Extras/Replacements.
const add = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const at = (date, time, duration, status = "available") => ({ occurrence_id: `${date}${time}`, start_time: new Date(`${date}T${time}:00+08:00`).toISOString(), duration, status });
const weekly = (date, time, duration, count) => Array.from({ length: count }, (_, index) => at(add(date, index * 7), time, duration));
const meeting = (weeklyDays, occurrences, recurrence = {}) => ({ id: 5182, host_id: "h", topic: "2027 高中数学二", type: 8, timezone: "Asia/Kuala_Lumpur", duration: 120, join_url: "https://zoom.us/j/5182",
  recurrence: { type: 2, repeat_interval: 1, weekly_days: weeklyDays, end_times: 50, ...recurrence }, occurrences });
const rows = result => result.weeklySchedules.map(row => [row.weekday, row.startTime, row.endTime, row.startDate, row.endDate]);
const moved = result => result.movedLessons.map(row => [row.date, row.startTime, row.endTime]);

test("weekdays with different times and lengths become separate rows", () => {
  const result = normalizeZoomMeeting(meeting("2,5", [...weekly("2027-01-04", "15:00", 120, 5), ...weekly("2027-01-07", "20:00", 90, 5)]));
  assert.equal(result.recurrenceSupportState, "SUPPORTED_WEEKLY");
  assert.deepEqual(rows(result), [[1, "15:00", "17:00", "2027-01-04", null], [4, "20:00", "21:30", "2027-01-07", null]]);
  assert.deepEqual(result.movedLessons, []);
});

test("different times of the same length are not flattened to the first one", () => {
  const result = normalizeZoomMeeting(meeting("2,5", [...weekly("2027-01-04", "15:00", 120, 5), ...weekly("2027-01-07", "20:00", 120, 5)]));
  assert.deepEqual(rows(result).map(row => row[1]), ["15:00", "20:00"]);
  assert.equal(schedulesMatch(result, { weekly_day: 4, start_time: "20:00:00", end_time: "22:00:00" }), true);
  assert.equal(schedulesMatch(result, { weekly_day: 4, start_time: "18:00:00", end_time: "20:00:00" }), false);
});

test("a time change on one weekday gives two dated rows", () => {
  const result = normalizeZoomMeeting(meeting("2", [...weekly("2027-01-04", "15:00", 120, 4), ...weekly("2027-02-01", "17:00", 60, 4)], { end_times: undefined, end_date_time: "2027-02-22T15:59:00Z" }));
  assert.deepEqual(rows(result), [[1, "15:00", "17:00", "2027-01-04", "2027-01-25"], [1, "17:00", "18:00", "2027-02-01", "2027-02-22"]]);
  const slots = constructZoomClassPrefill(result).weeklySlots;
  assert.deepEqual(slots.map(slot => [slot.endDate, slot.zoomExpiryDate]), [["2027-01-25", ""], ["2027-02-22", "2027-02-22"]]);
});

test("a first lesson moved to another weekday no longer makes the meeting malformed", () => {
  const result = normalizeZoomMeeting(meeting("7", [at("2027-01-06", "19:00", 120), ...weekly("2027-01-09", "15:00", 120, 5)]));
  assert.deepEqual(rows(result), [[6, "15:00", "17:00", "2027-01-09", null]]);
  assert.deepEqual([result.startDate, result.startTime], ["2027-01-09", "15:00"]);
  assert.deepEqual(moved(result), [["2027-01-06", "19:00", "21:00"]]);
  assert.deepEqual(constructZoomClassPrefill(result).movedLessons, result.movedLessons);
});

test("single lessons at another time are listed, not guessed into a row", () => {
  const regular = weekly("2027-01-04", "15:00", 120, 6);
  // One in the middle on its own date, and an Extra on the same day as a regular lesson.
  const result = normalizeZoomMeeting(meeting("2", [...regular.filter((_, index) => index !== 2), at("2027-01-18", "20:00", 60), at("2027-01-04", "20:00", 60)]));
  assert.deepEqual(rows(result), [[1, "15:00", "17:00", "2027-01-04", null]]);
  assert.deepEqual(moved(result), [["2027-01-04", "20:00", "21:00"], ["2027-01-18", "20:00", "21:00"]]);
});

test("a single last lesson at another time on the same weekday keeps its own date", () => {
  const result = normalizeZoomMeeting(meeting("2", [...weekly("2027-01-04", "15:00", 120, 3), at("2027-01-25", "20:00", 60)]));
  assert.deepEqual(rows(result), [[1, "15:00", "17:00", "2027-01-04", "2027-01-18"], [1, "20:00", "21:00", "2027-01-25", "2027-01-25"]]);
});

test("deleted lessons do not shape the schedule and unreadable data still fails closed", () => {
  const result = normalizeZoomMeeting(meeting("2", [at("2027-01-01", "09:00", 30, "deleted"), ...weekly("2027-01-04", "15:00", 120, 3)]));
  assert.deepEqual([rows(result).length, result.startDate, result.movedLessons.length], [1, "2027-01-04", 0]);
  assert.equal(normalizeZoomMeeting(meeting("2", [at("2027-01-04", "15:00", 120), at("2027-01-11", "15:00", 0)])).recurrenceSupportState, "MALFORMED_SCHEDULE");
  // Every remaining lesson was moved off the series weekday: nothing proves the weekly time.
  assert.equal(normalizeZoomMeeting(meeting("2", weekly("2027-01-06", "15:00", 120, 3))).supported, false);
});

test("imported rows describe the meeting as it is: saving them needs no series change", () => {
  const source = meeting("2,5", [...weekly("2027-01-04", "15:00", 120, 5), ...weekly("2027-01-07", "20:00", 90, 5)], { end_times: undefined, end_date_time: "2027-02-04T15:59:00Z" });
  const slots = constructZoomClassPrefill(normalizeZoomMeeting(source)).weeklySlots;
  const plan = planSharedMeeting(source, { zoom_meeting_id: "5182", zoom_host_id: "h", class_slot_id: slots[0].id },
    slots.map(slot => ({ class_slot_id: slot.id, weekday: slot.weekday, start_time: slot.startTime, end_time: slot.endTime, start_date: slot.startDate, end_date: slot.endDate })), Date.parse("2027-01-01T00:00:00Z"));
  assert.equal(plan.needsPatch, false);
  assert.deepEqual(plan.strays, []);
});

test("the import card shows every row and the single lessons it leaves out", async () => {
  const source = (await readFile(new URL("../components/zoom-import.tsx", import.meta.url), "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  const state = hooks();
  const render = component(source, { ...primitives(source), ...state, ...zoomAccounts, zoomImportIdentity, forwardZoomImportReview }, "ZoomImport");
  const draw = () => { state.reset(); return render({ notify() {}, openCreateClass() {} }); };
  draw();
  const read = normalizeZoomMeeting(meeting("2,5", [at("2027-01-06", "19:00", 60), ...weekly("2027-01-04", "15:00", 120, 5), ...weekly("2027-01-07", "20:00", 90, 5)]), "Host", "ZOOM_ACCOUNT_3");
  state.values[1] = [{ ...read, providerAccountLabel: "Zoom Account 3", disposition: "UNLINKED" }];
  state.values[2] = Object.fromEntries(zoomAccounts.ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({ key }) => [key, { status: "LOADED" }]));
  const card = elements(draw()).find((node) => node.type === "article");
  assert.match(text(card), /Monday · 3:00 PM–5:00 PM · from 4 Jan 2027/);
  assert.match(text(card), /Thursday · 8:00 PM–9:30 PM · from 7 Jan 2027/);
  const notice = elements(card).find((node) => node.type?.name === "ZoomMovedLessonsNotice");
  assert.match(text(notice.type(notice.props)), /1 single lesson is not in the weekly schedule[\s\S]*Wednesday, 6 Jan 2027 · 7:00 PM–8:00 PM/);
  assert.equal(notice.type({ lessons: [] }), null);
});
