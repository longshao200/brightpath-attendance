import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const schema = await readFile(new URL("../db/schema.postgres.ts", import.meta.url), "utf8");
const model = await readFile(new URL("../lib/timetable.ts", import.meta.url), "utf8");
const migration = await readFile(new URL("../drizzle-postgres/0008_lesson_substitute_teacher.sql", import.meta.url), "utf8");

test("substitute assignment is occurrence scoped and preserves class ownership", () => {
  assert.match(schema, /substituteTeacherId: text\("substitute_teacher_id"\)/);
  assert.match(migration, /ALTER TABLE "brightpath"\."lesson_instances"/);
  assert.doesNotMatch(migration, /ALTER TABLE .*classes/);
  assert.match(api, /case "assign_substitute"/);
  assert.match(api, /const classRow = await ensureClassAccess\(user, classId\)/);
  assert.doesNotMatch(api, /Only the Main Admin can (?:assign|remove) a Substitute Teacher/);
  assert.match(api, /status='ACTIVE'/);
  assert.match(api, /SUBSTITUTE_CONFLICT/);
});

test("authorized Class Teachers can manage a substitute while unrelated Teachers remain forbidden", () => {
  assert.match(api, /c\.teacher_id=\? OR EXISTS \(SELECT 1 FROM class_teachers/);
  assert.match(api, /class_weekly_slots ws JOIN class_slot_teachers st/);
  assert.match(api, /Class not found or access denied/);
  assert.match(api, /case "remove_substitute"[\s\S]*ensureClassAccess\(user, String\(lesson\.class_id\)\)/);
});

test("substitute responsibility and attendance access are lesson scoped", () => {
  assert.match(model, /row\.substitute_teacher_id/);
  assert.match(model, /isSubstitute/);
  assert.match(model, /isCovered/);
  assert.match(api, /ensureLessonAttendanceAccess/);
  assert.match(api, /row\.substitute_teacher_id !== user\.teacherId/);
  assert.match(api, /actualTeacherId = classRow\.substitute_teacher_id \?\? classRow\.teacher_id/);
});

test("finalized substitute history cannot be reassigned or removed", () => {
  assert.match(api, /status='CLOSED'/);
  assert.match(api, /OPEN or CLOSED Attendance cannot (?:change|remove) Substitute/);
  assert.match(api, /case "remove_substitute"/);
});
