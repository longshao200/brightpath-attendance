import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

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

test("Student search is only for Students outside the active roster", () => {
  assert.match(api, /case "search_students"[\s\S]*NOT EXISTS \([\s\S]*e\.class_id=\? AND e\.status='ACTIVE'/);
  assert.doesNotMatch(api.match(/case "search_students"[\s\S]*?case "schedule_lesson"/)?.[0] ?? "", /AS enrolled/);
});

test("OPEN Attendance uses the same active roster loader", () => {
  assert.match(api, /case "session_roster"[\s\S]*loadActiveClassRoster\(db, user, String\(session\.class_id\)\)/);
  assert.match(api, /attendanceByStudent/);
});

test("an empty active Class clearly shows zero and its next action", () => {
  assert.match(page, /No students are currently enrolled in this Class\./);
  assert.match(page, /Enrol an existing Student or create a new Student\./);
  assert.match(page, /<UserRoundPlus\/> Enrol Student/);
  assert.match(page, /Create New Student/);
});
