import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildClassStudentsPreview, EMPTY_CLASS_STUDENTS_MESSAGE } from "../lib/class-students-view.mjs";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");

test("Class counts are normalized from the same active roster returned to the UI", () => {
  assert.match(api, /const classStudentRows = classStudents\.results/);
  assert.match(api, /const activeRosterByClass = new Map/);
  assert.match(api, /roster\.add\(String\(row\.student_id\)\)/);
  assert.match(api, /student_count: count, active_enrolment_count: count/);
  assert.match(api, /classStudents: classStudentRows/);
});

test("Class Detail and Enrol Student share one deduplicated active roster selector", () => {
  assert.match(page, /function activeRosterForClass/);
  const uses = page.match(/activeRosterForClass\(data, classRow\.id\)/g) ?? [];
  assert.equal(uses.length, 2);
  assert.match(page, /Current Roster \(\{current\.length\}\)/);
  assert.match(page, /Current Students \(\{students\.length\}\)/);
});

test("Enrol Student refetches the authorized active roster whenever it opens", () => {
  assert.match(api, /async function loadActiveClassRoster/);
  assert.match(api, /case "class_roster"[\s\S]*ensureClassAccess\(user, classId\)[\s\S]*loadActiveClassRoster\(db, user, classId\)/);
  assert.match(page, /const refreshRoster = useCallback/);
  assert.match(page, /action: "class_roster", classId: classRow\.id/);
  assert.match(page, /useEffect\(\(\) => \{[\s\S]*setTimeout\(\(\) => void refreshRoster\(\), 0\)[\s\S]*\}, \[refreshRoster\]\)/);
});

test("Central Student list can load without requiring a search term", () => {
  assert.match(api, /case "search_students"[\s\S]*const query = text\(body\.query\)/);
  assert.match(api, /\?='' OR s\.normalized_english_name LIKE/);
});

test("OPEN Attendance uses the same active roster loader", () => {
  assert.match(api, /case "session_roster"[\s\S]*sessionRosterStatement/);
  assert.match(api, /LEFT JOIN attendance_records ar/);
});

test("Current Students preview handles empty, compact, and View all states", () => {
  const empty = buildClassStudentsPreview([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.isEmpty, true);
  assert.equal(EMPTY_CLASS_STUDENTS_MESSAGE, "No students enrolled");
  assert.deepEqual(buildClassStudentsPreview(null), empty);

  const compact = buildClassStudentsPreview(Array.from({ length: 5 }, (_, index) => ({ id: index })));
  assert.equal(compact.total, 5);
  assert.equal(compact.preview.length, 5);
  assert.equal(compact.showViewAll, false);

  const expanded = buildClassStudentsPreview(Array.from({ length: 7 }, (_, index) => ({ id: index })));
  assert.equal(expanded.total, 7);
  assert.equal(expanded.preview.length, 5);
  assert.equal(expanded.showViewAll, true);
  assert.equal(expanded.actionLabel, "View all 7 students");

  assert.match(page, /<UserRoundPlus\/> Enrol Student/);
  assert.match(page, /Create New Student/);
});
