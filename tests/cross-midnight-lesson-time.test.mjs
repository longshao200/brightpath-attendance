import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { malaysiaLessonTiming, malaysiaLessonWindow } from "../lib/lesson-time.ts";

const helper = readFileSync(new URL("../lib/lesson-time.ts", import.meta.url), "utf8");
const appApi = readFileSync(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const qrApi = readFileSync(new URL("../app/api/qr/route.ts", import.meta.url), "utf8");
const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");

test("lesson window crosses midnight only when saved end time is earlier", () => {
  assert.match(helper, /timeMinutes\(endTime\) < timeMinutes\(startTime\)/);
  assert.match(helper, /crossesMidnight \? addIsoDays\(lessonDate, 1\) : lessonDate/);
});

test("Lesson A 21:39-23:59 ends the same day", () => {
  const window = malaysiaLessonWindow("2026-09-01", "21:39", "23:59");
  assert.equal(window.crossesMidnight, false);
  assert.equal(window.end.toISOString(), "2026-09-01T15:59:00.000Z");
});

test("Lesson B 21:39-00:59 remains active across midnight", () => {
  const at2200 = malaysiaLessonTiming("2026-09-01", "21:39", "00:59", new Date("2026-09-01T22:00:00+08:00").getTime());
  const at0030 = malaysiaLessonTiming("2026-09-01", "21:39", "00:59", new Date("2026-09-02T00:30:00+08:00").getTime());
  const at0100 = malaysiaLessonTiming("2026-09-01", "21:39", "00:59", new Date("2026-09-02T01:00:00+08:00").getTime());
  assert.equal(at2200.active, true);
  assert.equal(at0030.active, true);
  assert.equal(at0100.ended, true);
  assert.equal(at0030.end.toISOString(), "2026-09-01T16:59:00.000Z");
});

test("23:59 remains on the saved lesson date while 00:59 may end next day", () => {
  assert.match(helper, /endDate/);
  assert.match(appApi, /malaysiaLessonWindow\(lessonDate, startTime, endTime\)\.end\.toISOString\(\)/);
  assert.match(appApi, /malaysiaLessonWindow\(targetDate, targetStart, targetEnd\)\.end\.toISOString\(\)/);
});

test("dashboard, class detail, live QR and student QR share full datetime timing", () => {
  assert.match(appApi, /malaysiaLessonTiming\(String\(row\.lesson_date\), String\(row\.start_time\), String\(row\.end_time\), now\)/);
  assert.match(page, /malaysiaLessonTiming\(String\(session\.lesson_date\), String\(session\.start_time\), String\(session\.end_time\)\)\.active/);
  assert.match(qrApi, /malaysiaLessonTiming\(String\(session\.lesson_date\), String\(session\.start_time\), String\(session\.end_time\)\)/);
});

test("attendance actions distinguish upcoming, active, ended, open, and closed", () => {
  assert.match(appApi, /session\?\.status === "CLOSED" \? "CLOSED" : timing\.ended \? "NOT_RECORDED" : session\?\.status === "OPEN" \? "OPEN" : timing\.active \? "AVAILABLE" : "UPCOMING"/);
  assert.match(appApi, /attendanceMode === "QR" && !timing\.active/);
  assert.match(appApi, /attendanceMode === "MANUAL" && !timing\.ended/);
});
