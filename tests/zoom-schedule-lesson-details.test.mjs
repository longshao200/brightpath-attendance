import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { zoomAttendanceState, zoomMeetingJoinUrl } from "../lib/zoom-schedule-projection.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("drawer attendance is resolved only for the exact occurrence and unknown values stay unknown", () => {
  const occurrence = { id: "lesson-thu", occurrence_id: "lesson-thu", status: "ACTIVE", lesson_date: "2026-10-01", start_time: "03:00", end_time: "04:00" };
  const sessions = [
    { id: "open-session", lesson_instance_id: "lesson-fri", status: "OPEN" },
    { id: "closed-session", lesson_instance_id: "lesson-closed", status: "CLOSED" },
  ];
  const afterLesson = Date.parse("2026-10-01T05:00:00+08:00");
  assert.equal(zoomAttendanceState(occurrence, sessions, afterLesson), "NOT_RECORDED");
  assert.equal(zoomAttendanceState(occurrence, [...sessions, { id: "exact-session", lesson_instance_id: "lesson-thu", status: "OPEN" }], afterLesson), "OPEN");
  assert.equal(zoomAttendanceState(occurrence, [{ id: "unknown", lesson_instance_id: "lesson-thu", status: "VOID" }], afterLesson), "UNKNOWN");
  assert.equal(zoomAttendanceState({ ...occurrence, status: "CANCELLED" }, sessions, afterLesson), "CANCELLED");
  assert.equal(zoomAttendanceState(occurrence, [{ id: "closed", lesson_instance_id: "lesson-thu", status: "CLOSED" }], afterLesson), "CLOSED");
});

test("meeting action accepts only real HTTPS Zoom join URLs", () => {
  assert.equal(zoomMeetingJoinUrl("https://us02web.zoom.us/j/123456789"), "https://us02web.zoom.us/j/123456789");
  assert.equal(zoomMeetingJoinUrl("https://zoom.us/j/987654321"), "https://zoom.us/j/987654321");
  assert.equal(zoomMeetingJoinUrl("http://zoom.us/j/123"), null);
  assert.equal(zoomMeetingJoinUrl("https://attacker.example/j/123"), null);
  assert.equal(zoomMeetingJoinUrl("https://user:password@zoom.us/j/123"), null);
  assert.equal(zoomMeetingJoinUrl(undefined), null);
});

test("overnight Attendance status uses the next Malaysia calendar date", () => {
  const occurrence = { id: "overnight", occurrence_id: "overnight", status: "ACTIVE", lesson_date: "2026-10-01", start_time: "23:00", end_time: "01:00" };
  assert.equal(zoomAttendanceState(occurrence, [], Date.parse("2026-10-02T00:30:00+08:00")), "AVAILABLE");
  assert.equal(zoomAttendanceState(occurrence, [], Date.parse("2026-10-02T01:30:00+08:00")), "NOT_RECORDED");
});

test("Zoom Schedule resolves the stored resource URL without exposing host credentials", async () => {
  const [route, component] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("components/zoom-schedule.tsx")]);
  assert.match(route, /body\.action === "meeting_link"/);
  assert.match(route, /getZoomMeeting\(account, token, Number\(resource\.zoom_meeting_id\)\)/);
  assert.match(route, /zoomMeetingJoinUrl\(meeting\.join_url\)/);
  assert.doesNotMatch(route, /meeting\.start_url/);
  assert.match(route, /attendanceSessionForOccurrence\(regular, attendanceSessions\)/);
  assert.match(component, /Join \/ Open Meeting/);
  assert.match(component, /target="_blank" rel="noopener noreferrer"/);
  assert.match(component, /selected\.attendance_state \?\? "UNKNOWN"/);
});