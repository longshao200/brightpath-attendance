import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import { capacityConflict, intervalsOverlap, validateZoomBookingInput } from "../lib/zoom-scheduling.mjs";
import { displayTime, malaysiaToday, minutes, monthDay, startOfWeek, weekday, weekRangeDate, weekRangeLabel } from "../lib/zoom-schedule-formatters.mjs";
import { ZOOM_SCHEDULE_END_HOUR, ZOOM_SCHEDULE_HOUR_HEIGHT, ZOOM_SCHEDULE_START_HOUR, zoomScheduleGeometry } from "../lib/zoom-schedule-board.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Zoom conflict engine uses strict overlap and supports configurable capacity", () => {
  assert.equal(intervalsOverlap("19:00", "20:00", "20:00", "21:00"), false);
  assert.equal(intervalsOverlap("19:00", "20:00", "19:30", "21:00"), true);
  const occupied = [{ date: "2026-10-01", start: "19:00", end: "20:00" }];
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "19:30", end: "20:30" }, 1).length, 1);
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "20:00", end: "21:00" }, 1).length, 0);
  assert.equal(capacityConflict(occupied, { date: "2026-10-01", start: "19:30", end: "20:30" }, 2).length, 0);
});

test("booking validation accepts supported half-hour-compatible ranges and rejects invalid data", () => {
  assert.doesNotThrow(() => validateZoomBookingInput({ type: "REPLACEMENT", lessonDate: "2026-10-01", startTime: "19:30", endTime: "21:00" }));
  assert.throws(() => validateZoomBookingInput({ type: "REGULAR", lessonDate: "2026-10-01", startTime: "19:30", endTime: "21:00" }));
  assert.throws(() => validateZoomBookingInput({ type: "EXTRA", lessonDate: "2026-10-01", startTime: "21:00", endTime: "20:00" }));
});

test("schema is additive and records access, booking lifecycle, internal lesson link, and disabled provider", async () => {
  const [sqlite, postgres] = await Promise.all([read("drizzle/0006_zoom_scheduling.sql"), read("drizzle-postgres/0010_zoom_scheduling.sql")]);
  for (const migration of [sqlite, postgres]) {
    assert.match(migration, /zoom_scheduling_enabled/);
    assert.match(migration, /zoom_booking_requests/);
    assert.match(migration, /PENDING.*BOOKED.*REJECTED.*CANCELLED/s);
    assert.match(migration, /provider_status/);
    assert.match(migration, /DISABLED/);
    assert.match(migration, /approved_lesson_id/);
    assert.doesNotMatch(migration, /DROP TABLE|DROP COLUMN/i);
  }
});

test("server route enforces access, ownership, shared schedule, approval, rejection and cancellation capacity rules", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /zoom_scheduling_enabled/);
  assert.match(route, /user\.role === "MAIN_ADMIN"/);
  assert.match(route, /Zoom Schedule access denied/);
  assert.match(route, /platform_type='ZOOM'/);
  assert.match(route, /row\.type !== "REGULAR"/);
  assert.match(route, /\["CANCELLED", "REJECTED", "REPLACED"\]/);
  assert.match(route, /status: "PENDING"/);
  assert.match(route, /Only the Main Admin can approve/);
  assert.match(route, /Only the Main Admin can reject/);
  assert.match(route, /status='BOOKED'/);
  assert.match(route, /status='REJECTED'/);
  assert.match(route, /selectedBookingTeacherAuthorized\(classId, teacherId/);
  assert.match(route, /zoomBookingTeacherScope/);
  const scheduleRead = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
  assert.doesNotMatch(scheduleRead, /getZoomMeeting|listZoomMeetings|getZoomAccessToken|createZoomMeeting|api\.zoom\.us/i);
});

test("weekly board has seven days, empty plus affordance, drawer context, compact statuses and admin review", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /from "@\/lib\/zoom-schedule-formatters\.mjs"/);
  assert.doesNotMatch(ui, /new Date\(`2000-01-01T/);
  assert.match(ui, /Array\.from\(\{ length: 7 \}/);
  assert.match(ui, /const HOURS = Array\.from\(\{ length: END_HOUR - START_HOUR \}/);
  assert.match(ui, /HOURS\.map\(\(hour\)/);
  assert.match(ui, /sticky top-0/);
  assert.equal(ZOOM_SCHEDULE_HOUR_HEIGHT, 44);
  assert.match(ui, /eventTone\(row\)/);
  assert.match(ui, /Selected slot/);
  assert.match(ui, /Lesson details/);
  assert.match(ui, /accountBusy \? "Busy" : "Book"/);
  assert.match(ui, /SheetContent/);
  assert.match(ui, /initialContext/);
  assert.match(ui, /classId: initialContext\.classId/);
  assert.match(ui, /teacherId: ""/);
  assert.match(ui, /initialContext.type === "REPLACEMENT"/);
  assert.match(ui, /clearZoomReplacementSource\(current\)/);
  assert.doesNotMatch(ui, /setActiveRescheduleDraft\(null\)/);
  assert.match(ui, /CANCELLED/);
  assert.match(ui, /PENDING/);
  assert.match(ui, /review\("approve"\)/);
  assert.match(ui, /review\("reject"\)/);
  assert.match(ui, /const start = minutes\(row\.start_time\)/);
  assert.match(ui, /const end = minutes\(row\.end_time\)/);
  assert.match(ui, /const geometry = zoomScheduleGeometry\(start, end\)/);
  assert.match(ui, /loadSchedule\(`\/api\/zoom-schedule\?weekStart=\$\{weekStart\}`, signal\)/);
  assert.doesNotMatch(ui, />Available</);
});

test("weekly board spans 6:00 am through the midnight boundary in a bounded scroll viewport", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.equal(ZOOM_SCHEDULE_START_HOUR, 6);
  assert.equal(ZOOM_SCHEDULE_END_HOUR, 24);
  assert.match(ui, /TIME_LABELS/);
  assert.match(ui, /hour % 24/);
  assert.match(ui, /data-schedule-scroll-viewport="true"/);
  assert.match(ui, /h-\[min\(620px,calc\(100dvh-17rem\)\)\]/);
  assert.match(ui, /overflow-y-auto overflow-x-auto overscroll-contain/);
  assert.match(ui, /sticky top-0/);
  assert.match(ui, /min-w-\[760px\] lg:min-w-0/);
  assert.match(ui, /grid-cols-\[68px_repeat\(7,minmax\(0,1fr\)\)\]/);
  assert.match(ui, /scrollTop = \(14 - START_HOUR\) \* HOUR_HEIGHT/);
  assert.match(ui, /initialScrollSet\.current/);
  assert.doesNotMatch(ui, /onScroll=/);
});

test("top and bottom boundary labels stay inside the scroll body while the weekday header remains sticky", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /sticky top-0 z-30 grid grid-cols-\[68px_repeat\(7,minmax\(0,1fr\)\)\]/);
  assert.match(ui, /boundary === "start" \? "translate-y-1"/);
  assert.match(ui, /boundary === "end" \? "-translate-y-full -mt-1"/);
  assert.match(ui, /data-time-boundary=\{boundary\}/);
  assert.match(ui, /style=\{\{ top: \(hour - START_HOUR\) \* HOUR_HEIGHT \}\}/);
  assert.match(ui, /style=\{\{ top: \(hour - START_HOUR\) \* HOUR_HEIGHT, height: HOUR_HEIGHT \}\}/);
});

test("Zoom lesson geometry stays proportional at 7:00 am and 11:30 pm and clips at midnight", () => {
  assert.deepEqual(zoomScheduleGeometry(7 * 60, 8 * 60), { top: HOUR_OFFSET(1), height: ZOOM_SCHEDULE_HOUR_HEIGHT - 2 });
  assert.deepEqual(zoomScheduleGeometry(23 * 60 + 30, 0), { top: HOUR_OFFSET(17.5), height: ZOOM_SCHEDULE_HOUR_HEIGHT / 2 - 2 });
  assert.deepEqual(zoomScheduleGeometry(23 * 60, 0), { top: HOUR_OFFSET(17), height: ZOOM_SCHEDULE_HOUR_HEIGHT - 2 });
  assert.equal(zoomScheduleGeometry(24 * 60, 24 * 60 + 30), null);
  function HOUR_OFFSET(hours) { return hours * ZOOM_SCHEDULE_HOUR_HEIGHT; }
});

test("Zoom week navigation uses the range trigger and clears stale date focus", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /aria-label="Jump to date" aria-expanded=\{datePickerOpen\}/);
  assert.match(ui, /weekRangeLabel\(weekStart, addDays\(weekStart, 6\)\)/);
  assert.match(ui, /role="dialog" aria-label="Jump to date"/);
  assert.match(ui, /<Popover open=\{datePickerOpen\} onOpenChange=\{setDatePickerOpen\}>/);
  assert.match(ui, /<PopoverTrigger asChild><button type="button" aria-label="Jump to date" aria-expanded=\{datePickerOpen\}/);
  assert.match(ui, /<PopoverContent role="dialog" aria-label="Jump to date"/);
  assert.match(ui, /aria-label="Select a date" type="date"/);
  assert.match(ui, /onClick=\{goToday\}>Today<\/Button>/);
  assert.match(ui, /const changeWeek = \(amount: -7 \| 7\) => \{ setFocusDate\(null\); setDatePickerOpen\(false\); setWeekStart\(addDays\(weekStart, amount\)\); \}/);
  assert.match(ui, /const chooseDate = \(value: string\).*setWeekStart\(startOfWeek\(value\)\).*setDatePickerOpen\(false\)/);
  assert.match(ui, /const goToday = \(\) => \{ const malaysiaDate = malaysiaToday\(\)/);
  assert.doesNotMatch(ui, /onClick=\{\(\) => setWeekStart\(startOfWeek\(today\)\)\}>Today/);
  assert.doesNotMatch(ui, /Custom Week/);
  assert.doesNotMatch(ui, /window\.addEventListener\("keydown"/);
});

test("Zoom Schedule ignores stale week loads and serializes booking mutations", async () => {
  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /const loadVersion = useRef\(0\), mutationInFlight = useRef\(false\)/);
  assert.match(ui, /const scheduleRead = useRef</);
  assert.match(ui, /const version = \+\+loadVersion\.current/);
  assert.match(ui, /if \(version === loadVersion\.current && !signal\?\.aborted\) \{[\s\S]*?setData\(nextData\)/);
  assert.match(ui, /if \(version === loadVersion\.current\) setError/);
  assert.match(ui, /if \(version === loadVersion\.current\) setLoading\(false\)/);
  assert.match(ui, /loadVersion\.current \+= 1/);
  assert.match(ui, /if \(mutationInFlight\.current \|\| \(form\.type === "REPLACEMENT" && !selectedAccountKey\)\) return/);
  assert.doesNotMatch(ui, /missingExtraSlot|Zoom Weekly Slot/);
  assert.match(ui, /if \(!selected\?\.booking_id \|\| mutationInFlight\.current\) return/);
  assert.equal((ui.match(/mutationInFlight\.current = true/g) ?? []).length, 4);
  assert.equal((ui.match(/mutationInFlight\.current = false/g) ?? []).length, 4);
});

test("Zoom Schedule safely normalizes supported times and rejects malformed values", () => {
  assert.equal(displayTime("8:00"), "8:00 am");
  assert.equal(displayTime("08:00"), "8:00 am");
  assert.equal(displayTime("8:30"), "8:30 am");
  assert.equal(displayTime("16:00"), "4:00 pm");
  assert.equal(minutes("8:30"), 510);
  for (const value of [null, undefined, "", "not-a-time", "24:00", "8:99"]) {
    assert.doesNotThrow(() => displayTime(value));
    assert.equal(displayTime(value), "—");
    assert.equal(minutes(value), null);
  }
});

test("Zoom Schedule date labels use safe fallbacks for malformed API values", () => {
  for (const value of [null, undefined, "", "not-a-date", "2026-02-30"]) {
    assert.doesNotThrow(() => weekRangeDate(value));
    assert.equal(weekRangeDate(value), "—");
    assert.equal(weekday(value), "—");
    assert.equal(monthDay(value), "—");
  }
});

test("Zoom date navigation resolves cross-month weeks and Today in Malaysia", () => {
  assert.equal(startOfWeek("2026-10-03"), "2026-09-28");
  assert.equal(weekRangeLabel("2026-09-28", "2026-10-04"), "28 September–4 October 2026");
  assert.equal(malaysiaToday(new Date("2026-10-03T16:30:00.000Z")), "2026-10-04");
});

test("initial Zoom Schedule render succeeds and leaves the teacher API load reachable", async () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false }, resolve: { alias: { "@": root } } });
  try {
    const { ZoomSchedule } = await vite.ssrLoadModule("/components/zoom-schedule.tsx");
    assert.doesNotThrow(() => renderToString(createElement(ZoomSchedule, { initialContext: null, clearContext() {}, notify() {} })));
  } finally {
    await vite.close();
  }

  const ui = await read("components/zoom-schedule.tsx");
  assert.match(ui, /useEffect\(\(\) => \{ const kickoff = window\.setTimeout\(\(\) => void load\(\), 0\)/);
  assert.match(ui, /loadSchedule\(`\/api\/zoom-schedule\?weekStart=\$\{weekStart\}`, signal\)/);
});

test("Class Detail opens the Schedule Lesson form; Zoom is routed from it to the existing Zoom Slot Request", async () => {
  const page = await homePageSource();
  // Both entry points use the same form for every Class; choosing Zoom hands off to Zoom Schedule.
  assert.match(page, /setScheduleLessonTarget\(\{ classRow: selectedClass, originalLesson: lesson, replacementOnly: true \}\)/);
  assert.match(page, /requestZoomSlot=\{\(handoff\) => \{/);
  assert.match(page, /zoomReplacementContext\(handoff\.originalLesson, data\.slotProviderMappings, ""\)/);
  assert.match(page, /\{ classId, type: "EXTRA", \.\.\.timing \}/);
  assert.match(page, /canRequestZoom=\{user\.role === "MAIN_ADMIN" \|\| Boolean\(user\.zoomSchedulingEnabled\)\}/);
  assert.match(page, /setScheduleLessonTarget\(\{ classRow: selectedClass \}\)/);
  assert.match(page, /<ScheduleLessonDialog/);
  assert.match(page, /<ZoomSchedule/);
  assert.match(page, /zoomSchedulingEnabled/);
});

test("Every page change scrolls to the top, so Request Zoom Slot never opens on a blank, scrolled-down Zoom Schedule", async () => {
  const page = await homePageSource();
  // The handoff switches pages from code, not from the sidebar, so the reset must follow `view` itself.
  const effect = page.match(/useLayoutEffect\(\(\) => \{\n    if \(shownView\.current === view\) return;\n    shownView\.current = view;\n    window\.scrollTo\(\{ top: 0, behavior: "instant" \}\);\n  \}, \[view\]\);/);
  assert.ok(effect, "view changes reset the window scroll before paint");
  const handoff = page.slice(page.indexOf("requestZoomSlot={(handoff) => {"));
  assert.match(handoff.slice(0, 900), /setView\("zoom"\);/);
});

test("Create Class, Attendance, Reports and Calendar integrations remain independent", async () => {
  const [page, appRoute, zoomRoute] = await Promise.all([homePageSource(), appRouteSource(), read("app/api/zoom-schedule/route.ts")]);
  const createClass = page.slice(page.indexOf('<input type="hidden" name="action" value="add_class"'), page.indexOf('{kind === "enrol"'));
  const orderedFields = ["Class Name *", "Subject *", "Notes", "Teaching Team", "<WeeklyScheduleEditor"];
  let cursor = 0;
  for (const field of orderedFields) { const next = createClass.indexOf(field, cursor); assert.ok(next >= cursor, `${field} stays in Create Class order`); cursor = next; }
  assert.doesNotMatch(createClass, /name="startDate"/);
  assert.match(page, /Start Date \*<Input type="date" required value=\{slot\.startDate\}/);
  assert.match(appRoute, /case "schedule_lesson"/);
  assert.match(appRoute, /case "start_session"/);
  assert.match(page, /view === "reports"/);
  assert.match(page, /Google Calendar/);
  assert.match(zoomRoute, /waitUntil\(syncLessonToGoogle/);
});
