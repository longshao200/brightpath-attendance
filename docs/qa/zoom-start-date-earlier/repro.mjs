// Run from the repository root: node docs/qa/zoom-start-date-earlier/repro.mjs
// Made-up data, no network. Today it prints needsPatch: false; the fix must make it true.
import { planSharedMeeting } from "../../../lib/zoom-shared-meeting.mjs";
const now = Date.parse("2026-12-21T12:00:00+08:00");
const mapping = { zoom_meeting_id: "8300", zoom_host_id: "host", class_slot_id: "fri" };
const slot = start_date => ({ class_slot_id: "fri", weekday: 5, start_date, end_date: "2027-03-12", start_time: "19:30", end_time: "21:30" });
const fridays = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2027, 0, 8 + 7 * i)).toISOString().slice(0, 10));
const meeting = { id: 8300, host_id: "host", join_url: "https://zoom.us/j/8300", type: 8, topic: "QA", duration: 120, timezone: "Asia/Kuala_Lumpur",
  recurrence: { type: 2, repeat_interval: 1, weekly_days: "6", end_times: 10 },
  occurrences: fridays.map((date, i) => ({ occurrence_id: String(i + 1), start_time: `${date}T19:30:00+08:00`, duration: 120, status: "available" })) };
const first = planSharedMeeting(meeting, mapping, [slot("2027-01-08")], now);
const saved = { time: first.time, duration: first.duration, dates: first.dates, slots: first.slots, through: first.through, deleted: [], whole: true };
const plan = planSharedMeeting(meeting, mapping, [slot("2027-01-01")], now, saved);
console.log("first planned lesson:", plan.dates[0]);
console.log("needsPatch with saved state:", plan.needsPatch);
console.log("needsPatch without saved state:", planSharedMeeting(meeting, mapping, [slot("2027-01-01")], now).needsPatch);
