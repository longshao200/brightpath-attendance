import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const api = fs.readFileSync("app/api/app/route.ts", "utf8");
const page = fs.readFileSync("components/workspace/brightpath-workspace.tsx", "utf8");
const recoveryApi = fs.readFileSync("app/api/recovery/route.ts", "utf8");
const recovery = fs.readFileSync("lib/recovery.ts", "utf8");
const calendar = fs.readFileSync("lib/google-calendar-sync.ts", "utf8");
const migration = fs.readFileSync("drizzle-postgres/0007_lifecycle_recovery.sql", "utf8");

test("Replacement persists Calendar intent and reconciles the original mapping best-effort", () => {
  const action = api.match(/case "schedule_lesson"[\s\S]*?case "cancel_lesson"/)?.[0] ?? "";
  assert.match(page, /Sync to Google Calendar/);
  assert.match(page, /calendarSyncDefaultEnabled/);
  assert.match(action, /'REPLACEMENT'[\s\S]*calendar_sync_enabled/);
  assert.match(action, /deleteOwnedFutureGoogleEvent\(originalId, String\(originalDate\)\)/);
  assert.match(action, /cleanup\.status === "FAILED"[\s\S]*calendarSyncEnabled \? syncLessonToGoogle\(replacementId, \{ operation: "schedule_replacement" \}\)/);
  assert.match(calendar, /lesson_calendar_links[\s\S]*google_event_id/);
});

test("Class Calendar badge is derived by the server from intent, connection and mappings", () => {
  for (const state of ["CALENDAR_OFF", "NOT_CONNECTED", "SYNC_FAILED", "SYNCING", "CALENDAR_ON"]) assert.match(api, new RegExp(state));
  for (const label of ["Auto Sync Off", "Auto Sync On", "Calendar Not Connected", "Sync Failed", "Syncing"]) assert.match(page, new RegExp(label));
  assert.doesNotMatch(page, /Sync Issue/);
});

test("Permanent removal snapshots first, retains Attendance identity parents, and cleans owned Calendar mappings", () => {
  const action = api.match(/case "permanent_delete_class"[\s\S]*?case "enrol_student"/)?.[0] ?? "";
  assert.ok(action.indexOf("createClassRecoverySnapshot") < action.indexOf("UPDATE classes SET status='ARCHIVED'"));
  assert.doesNotMatch(action, /DELETE FROM (?:attendance_records|attendance_sessions|lesson_instances|classes)\b/);
  assert.match(action, /UPDATE recovery_snapshots SET restore_status='AVAILABLE'/);
  assert.doesNotMatch(action, /Permanent deletion is deferred/);
  assert.match(action, /deleteOwnedGoogleEventMapping/);
  assert.match(action, /calendarCleanupStatus/);
  assert.match(action, /markDeleteFailed/);
});

test("Recovery model is constrained, retained 90 days, and Main Admin-only", () => {
  assert.match(migration, /jsonb NOT NULL/);
  assert.match(migration, /'CLASS', 'STUDENT'/);
  assert.match(recovery, /RECOVERY_RETENTION_DAYS = 90/);
  assert.match(recoveryApi, /user\.role !== "MAIN_ADMIN" \|\| user\.actorRole !== "MAIN_ADMIN"/);
  assert.match(recoveryApi, /expires_at>CURRENT_TIMESTAMP/);
});

test("Class and Student restores retain identity and avoid duplicate relationships", () => {
  assert.match(recovery, /SELECT id FROM classes WHERE id=\?/);
  assert.match(recovery, /SELECT id FROM students WHERE id=\?/);
  assert.match(recovery, /ON CONFLICT\(class_id,student_id\) DO NOTHING/g);
  assert.match(recovery, /alreadyRestored/);
  assert.match(recovery, /old provider event IDs were not reused/);
  assert.match(page, /Recovery Center/);
});

test("Class recovery snapshots and restores the complete V2 scheduling graph", () => {
  for (const collection of ["classTeachers", "weeklySlots", "slotTeachers", "slotProviderMappings"]) assert.match(recovery, new RegExp(collection));
  assert.match(recovery, /INSERT INTO class_teachers/);
  assert.match(recovery, /INSERT INTO class_weekly_slots/);
  assert.match(recovery, /INSERT INTO class_slot_teachers/);
  assert.match(recovery, /INSERT INTO class_slot_provider_mappings/);
  assert.match(recovery, /class_slot_id,teacher_id,substitute_teacher_id/);
  assert.match(recovery, /Zoom schedule ownership was restored; provider reconciliation is required/);
  assert.doesNotMatch(recovery, /external_resource_id,.*mapping\.external_resource_id/);
});
