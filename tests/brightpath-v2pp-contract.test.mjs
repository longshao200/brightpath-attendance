import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const auth = await readFile(new URL("../lib/server-auth.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const migration = await readFile(new URL("../drizzle/0002_colorful_dagger.sql", import.meta.url), "utf8");

test("Teacher self-service remains scoped to an active Teacher profile", () => {
  assert.match(auth, /row\.role === "TEACHER".*teacher_status !== "ACTIVE"/);
  assert.match(api, /case "add_class"[\s\S]*user\.role === "TEACHER"\s*\? user\.teacherId/);
  assert.match(api, /case "edit_class"[\s\S]*ensureClassAccess\(user, classId\)/);
  assert.match(api, /case "enrol_student"[\s\S]*ensureClassAccess\(user, classId\)/);
  assert.match(api, /case "remove_enrolment"[\s\S]*ensureClassAccess\(user, classId\)/);
});

test("Student creation uses centre-wide records identified by an internal ID", () => {
  const creation = api.match(/case "add_student"[\s\S]*?case "archive_student"/)?.[0] ?? "";
  assert.match(creation, /const studentId = id\(\)/);
  assert.doesNotMatch(creation, /DUPLICATE_STUDENT|SELECT[\s\S]*FROM students[\s\S]*normalized_english_name/);
  assert.match(api, /created_by_account_id/);
  assert.match(api, /INSERT INTO enrolments/);
  assert.match(migration, /ALTER TABLE `students` ADD `created_by_account_id`/);
});

test("OPEN Session correction protects activity and regenerates QR security", () => {
  assert.match(api, /case "edit_session"/);
  assert.match(api, /status!='PENDING' OR method IS NOT NULL OR check_in_time IS NOT NULL/);
  assert.match(api, /ATTENDANCE_ACTIVITY_LOCKED/);
  assert.match(api, /CLOSED Attendance Sessions are historical and cannot be edited/);
  assert.match(api, /qr_token_hash=\?, qr_access_code=\?/);
  assert.match(api, /DELETE FROM attendance_records WHERE attendance_session_id=\?/);
});

test("Teacher UI exposes labeled self-service and safe Session actions", () => {
  assert.match(page, /Add Student/);
  assert.match(page, /Add Class/);
  assert.match(page, /Enrol Student/);
  assert.doesNotMatch(page, /aria-label="Edit Attendance Session"/);
  assert.match(page, /Continue Attendance/);
  assert.match(page, /Enlarge QR/);
  assert.match(page, /View History/);
});

test("shared data refreshes intentionally while Live Attendance uses targeted polling", () => {
  assert.match(page, /cache: init\?\.cache \?\? "no-store"/);
  const applicationLoading = page.match(/const load = useCallback[\s\S]*?function showNotice/)?.[0] ?? "";
  const liveAttendance = page.match(/function LiveSession[\s\S]*?function HistoryDetail/)?.[0] ?? "";
  assert.doesNotMatch(applicationLoading, /setInterval/);
  assert.match(applicationLoading, /setTimeout\(\(\) => void load\(\), 0\)/);
  assert.match(applicationLoading, /window\.addEventListener\("focus", refresh\)/);
  assert.match(applicationLoading, /document\.addEventListener\("visibilitychange", refresh\)/);
  assert.match(page, /if \(version !== dataVersion\.current\) return/);
  assert.match(page, /targetedActions = new Set/);
  assert.match(liveAttendance, /action: "session_roster"/);
  assert.match(liveAttendance, /window\.setTimeout\(poll, hasInitialRoster \? 5000 : 0\)/);
});

test("Teacher Dashboard and Students page count the same accessible Students", () => {
  assert.match(api, /SELECT COUNT\(\*\) AS count FROM students WHERE status='ACTIVE'/);
  assert.match(api, /WHERE s\.status='ACTIVE'[\s\S]*GROUP BY s\.id ORDER BY s\.created_at DESC/);
  assert.doesNotMatch(api, /s\.created_by_account_id=\? OR EXISTS/);
});

test("Class Edit returns to the originating Class Detail", () => {
  assert.match(page, /close\(true\)/);
  assert.match(page, /setReturnClassId\(String\(selectedClass\.id\)\)/);
  assert.match(page, /if \(!saved\) setSelectedClass\(findClass\(returnClassId\) \?\? editClass\)/);
});
