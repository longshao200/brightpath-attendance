import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const timetableSource = readFileSync(new URL("../lib/timetable.ts", import.meta.url), "utf8").replace(
  'import { positionTimetableIntervals, timetableMinutes, timetableVisibleRange } from "./timetable-geometry.mjs";',
  `const timetableMinutes = (value) => { const [hours, minutes] = String(value).slice(0, 5).split(":").map(Number); return hours * 60 + minutes; };
  const timetableVisibleRange = () => ({ start: 480, end: 1080 });
  const positionTimetableIntervals = (lessons) => { const laneEnds = []; const positioned = [...lessons].sort((a, b) => timetableMinutes(a.startTime) - timetableMinutes(b.startTime) || timetableMinutes(a.endTime) - timetableMinutes(b.endTime) || String(a.key).localeCompare(String(b.key))).map((lesson) => { const start = timetableMinutes(lesson.startTime); let lane = laneEnds.findIndex((end) => end <= start); if (lane < 0) lane = laneEnds.length; laneEnds[lane] = timetableMinutes(lesson.endTime); return { ...lesson, lane }; }); const laneCount = Math.max(1, laneEnds.length); return positioned.map((lesson) => ({ ...lesson, laneCount })); };`,
);
const compiledTimetable = ts.transpileModule(timetableSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { buildTimetableDataset, positionTimetableOverlaps } = await import(`data:text/javascript;base64,${Buffer.from(compiledTimetable).toString("base64")}`);

const classes = [
  { id: "class-a", name: "S3C Mathematics", subject: "Mathematics", teacher_name: "Huang Teacher", platform_type: "ZOOM" },
  { id: "class-b", name: "Form 4 Add Math", subject: "Additional Mathematics", teacher_name: "Tina", platform_type: "GOOGLE_MEET" },
  { id: "class-c", name: "Science Lab", subject: "Science", teacher_name: "Farah", platform_type: "MICROSOFT_TEAMS" },
  { id: "class-d", name: "Language Studio", subject: "English", teacher_name: "Amir", platform_type: "OTHER", platform_other_name: "In person" },
];

const occurrence = (overrides) => ({
  occurrence_key: overrides.id,
  class_id: overrides.class_id,
  teacher_id: overrides.teacher_id,
  lesson_date: "2026-09-28",
  start_time: "09:00",
  end_time: "10:00",
  type: "REGULAR",
  occurrence_status: "ACTIVE",
  ...overrides,
});

const occurrences = [
  occurrence({ id: "zoom", class_id: "class-a", teacher_id: "teacher-a" }),
  occurrence({ id: "meet", class_id: "class-b", teacher_id: "teacher-b", type: "EXTRA" }),
  occurrence({ id: "teams", class_id: "class-c", teacher_id: "teacher-c", type: "REPLACEMENT" }),
  occurrence({ id: "other", class_id: "class-d", teacher_id: "teacher-d" }),
  occurrence({ id: "cancelled-extra", class_id: "class-a", teacher_id: "teacher-a", type: "EXTRA", occurrence_status: "CANCELLED" }),
  occurrence({ id: "covered-regular", class_id: "class-b", teacher_id: "teacher-b", occurrence_status: "REPLACED" }),
];

test("centre scope includes multiple teachers, lesson types, and every supported platform", () => {
  const lessons = buildTimetableDataset(occurrences, classes, null, "2026-09-28", "2026-10-04");
  assert.deepEqual(lessons.map((lesson) => lesson.key), ["meet", "other", "zoom", "teams"]);
  assert.deepEqual(new Set(lessons.map((lesson) => lesson.teacherName)), new Set(["Huang Teacher", "Tina", "Farah", "Amir"]));
  assert.deepEqual(new Set(lessons.map((lesson) => lesson.platformType)), new Set(["ZOOM", "GOOGLE_MEET", "MICROSOFT_TEAMS", "OTHER"]));
  assert.deepEqual(new Set(lessons.map((lesson) => lesson.type)), new Set(["REGULAR", "EXTRA", "REPLACEMENT"]));
});

test("teacher scope cannot materialize another teacher's timetable", () => {
  const lessons = buildTimetableDataset(occurrences, classes, "teacher-a", "2026-09-28", "2026-10-04");
  assert.deepEqual(lessons.map((lesson) => lesson.key), ["zoom"]);
  const route = readFileSync(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
  assert.match(route, /lessonTeacherFilter = user\.role === "TEACHER"/);
  assert.doesNotMatch(route, /li\.substitute_teacher_id=\?/);
  assert.match(route, /class_teachers ct_access/);
});

test("platform filtering narrows the same bounded weekly dataset", () => {
  const lessons = buildTimetableDataset(occurrences, classes, null, "2026-09-28", "2026-10-04");
  assert.deepEqual(lessons.filter((lesson) => lesson.platformType === "GOOGLE_MEET").map((lesson) => lesson.key), ["meet"]);
});

test("mixed-platform Weekly Slots keep their own platform in either slot order", () => {
  const slots = [
    occurrence({ id: "thu-zoom", class_id: "class-a", teacher_id: "teacher-a", platform_type: "ZOOM", lesson_date: "2026-10-01", class_slot_id: "thu" }),
    occurrence({ id: "fri-other", class_id: "class-a", teacher_id: "teacher-a", platform_type: "OTHER", platform_other_name: "In person", lesson_date: "2026-10-02", class_slot_id: "fri" }),
  ];
  for (const ordered of [slots, [...slots].reverse()]) {
    const lessons = buildTimetableDataset(ordered, [classes[0]], null, "2026-09-28", "2026-10-04");
    assert.deepEqual(Object.fromEntries(lessons.map((lesson) => [lesson.key, lesson.platformType])), { "thu-zoom": "ZOOM", "fri-other": "OTHER" });
  }
  const explicit = buildTimetableDataset([occurrence({ ...slots[0], platform_type: "GOOGLE_MEET" })], [classes[0]], null, "2026-09-28", "2026-10-04");
  assert.equal(explicit[0].platformType, "GOOGLE_MEET");
});

test("creating, editing, and removing one slot preserves its sibling platform mapping", () => {
  const createdSlots = [
    { id: "thu", weekday: 4, platformType: "ZOOM", startTime: "03:00", endTime: "04:00", providerAccountKey: "ZOOM_ACCOUNT_1" },
    { id: "fri", weekday: 5, platformType: "OTHER", platformOtherName: "In person", startTime: "03:00", endTime: "04:00" },
  ];
  const project = (slots) => buildTimetableDataset(slots.map((slot) => occurrence({
    id: slot.id, class_id: "class-a", teacher_id: "teacher-a", class_slot_id: slot.id,
    lesson_date: slot.id === "thu" ? "2026-10-01" : "2026-10-02",
    start_time: slot.startTime, end_time: slot.endTime,
    platform_type: slot.platformType, platform_other_name: slot.platformOtherName,
  })), [classes[0]], null, "2026-09-28", "2026-10-04");
  const created = project(createdSlots);
  const edited = project(createdSlots.map((slot) => slot.id === "thu" ? { ...slot, endTime: "04:30" } : slot));
  const removed = project(createdSlots.filter((slot) => slot.id !== "thu"));
  assert.deepEqual(created.map((lesson) => [lesson.key, lesson.platformType]), [["thu", "ZOOM"], ["fri", "OTHER"]]);
  assert.deepEqual(edited.map((lesson) => [lesson.key, lesson.platformType, lesson.endTime]), [["thu", "ZOOM", "04:30"], ["fri", "OTHER", "04:00"]]);
  assert.deepEqual(removed.map((lesson) => [lesson.key, lesson.platformType]), [["fri", "OTHER"]]);
});

test("API occurrence projections take platform data from the matching slot", () => {
  const route = readFileSync(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  // Lesson-level override first, then the matching slot, then the Class (shared resolver).
  assert.match(route, /\$\{lessonPlatformTypeSql\(\)\} AS platform_type, \$\{lessonPlatformOtherNameSql\(\)\} AS platform_other_name/);
  assert.match(readFileSync(new URL("../lib/lesson-platform.mjs", import.meta.url), "utf8"), /COALESCE\(\$\{li\}\.platform_type,\$\{ws\}\.platform_type,\$\{c\}\.platform_type\)/);
  assert.match(route, /platform_type: rule\.platform_type \?\? rule\.platformType \?\? classRow\.platform_type/);
  assert.match(route, /class_weekly_slots ws ON ws\.id=li\.class_slot_id AND ws\.class_id=li\.class_id/);
  assert.match(route, /ON CONFLICT\(id\) DO UPDATE/);
  assert.match(page, /defaultScheduleLessonPlatform\(\{ type, originalLesson: [^}]*classRow, weeklySlots: data\.weeklySlots \}\)/);
  // Replacement default = the exact original occurrence's projected (slot-matched) Platform.
  assert.match(page, /originalLesson: type === "REPLACEMENT" \? selectedOriginal \?\? \(replacementOnly \? originalLesson : null\) : null/);
});

test("simultaneous centre lessons receive deterministic visible lanes", () => {
  const lessons = buildTimetableDataset(occurrences, classes, null, "2026-09-28", "2026-10-04");
  const positioned = positionTimetableOverlaps(lessons);
  assert.equal(positioned.length, 4);
  assert.deepEqual(positioned.map((lesson) => lesson.lane), [0, 1, 2, 3]);
  assert.ok(positioned.every((lesson) => lesson.laneCount === 4));
});

test("Main Admin dashboard excludes cancellations from the list and count until restore", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  const source = page.slice(page.indexOf("const visibleDashboardRows ="), page.indexOf("const dashboardSummary ="));
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const project = new Function("dashboardOccurrenceMap", "dashboardLessonAccess", "dashboardWeek", "dashboardTeacherId", "data", "malaysiaWeek", js + "\nreturn [dashboardLessons.map(row => row.id), currentWeekLessonCount];");
  const week = { start: "2026-09-28", end: "2026-10-04" };
  const rows = new Map([{}, { status: "CANCELLED" }, { occurrence_status: "CANCELLED" }, { attendance_state: "CANCELLED" }]
    .map((row, id) => [id, { id, lesson_date: week.start, start_time: "10:00", teacher_id: "a", ...row }]));
  const view = teacher => project(rows, () => ({ inMyLessons: true }), week, teacher, { classes: [] }, () => week);
  assert.deepEqual(view("all"), [[0], 1]);
  rows.get(2).occurrence_status = "ACTIVE";
  assert.deepEqual(view("a"), [[0, 2], 2]);
  assert.deepEqual(view("b"), [[], 2], "the centre total stays independent of the teacher filter");
});
