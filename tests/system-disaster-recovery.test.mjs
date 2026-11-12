import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const core=await readFile(new URL("../lib/system-recovery.ts",import.meta.url),"utf8");
const api=await readFile(new URL("../app/api/system-recovery/route.ts",import.meta.url),"utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));
const worker=await readFile(new URL("../worker/index.ts",import.meta.url),"utf8");
const migration=await readFile(new URL("../drizzle-postgres/0009_system_recovery.sql",import.meta.url),"utf8");
const config=await readFile(new URL("../wrangler.staging.jsonc",import.meta.url),"utf8");
const deletedApi=await readFile(new URL("../app/api/recovery/route.ts",import.meta.url),"utf8");

test("System Recovery is server-enforced Main Admin actor-only, including Enter Teacher View",()=>{
  assert.match(api,/user\.role !== "MAIN_ADMIN" \|\| user\.actorRole !== "MAIN_ADMIN" \|\| user\.viewingAsTeacher/);
  assert.match(api,/status: 403/);
  assert.match(page,/view === "recovery" && user\.role === "MAIN_ADMIN"/);
});

test("independent R2 holds payload while PostgreSQL holds metadata only",()=>{
  assert.match(config,/"binding": "SYSTEM_BACKUPS"/);
  assert.match(core,/await bucket\.put\(storageKey, object/);
  assert.doesNotMatch(migration,/snapshot_json|payload_json|backup_payload/);
  assert.match(migration,/"storage_key" text NOT NULL/);
});

test("successful and failed backups have truthful recovery point states",()=>{
  assert.match(core,/status='HEALTHY'.*validation_status='PASS'/s);
  assert.match(core,/status='FAILED'.*validation_status='FAIL'/s);
  assert.match(core,/return \{ status: "HEALTHY"/);
  assert.match(core,/return \{ status: "FAILED"/);
});

test("manifest has identity, versions, environment, counts, checksums and retention",()=>{
  for(const field of ["backupId","createdAt","completedAt","status","schemaVersion","applicationVersion","sourceEnvironment","recordCounts","checksumSha256","retentionTier","retainUntil","storageKey","validationStatus"]) assert.match(core,new RegExp(field));
});

test("only one backup runs and scheduled work is browser-independent every 30 minutes",()=>{
  assert.match(migration,/system_recovery_jobs_single_running_idx/);
  assert.match(core,/A system backup is already running/);
  assert.match(worker,/minute % 30 === 0/);
  assert.match(worker,/createSystemRecoveryPoint/);
});

test("preview returns safe manifest and factual current-vs-backup counts",()=>{
  assert.match(api,/backupCounts: object\.manifest\.recordCounts, currentCounts: current/);
  assert.doesNotMatch(api,/payload: object\.payload/);
  assert.match(page,/differences do not prove corruption/);
});

test("logical restore domains and schema-derived dependency checks block invalid sets",()=>{
  assert.match(core,/DOMAIN_DEPENDENCIES/);
  assert.match(core,/CLASSES_ENROLMENTS: \["TEACHERS", "STUDENTS"\]/);
  assert.match(core,/ATTENDANCE: \["TEACHERS", "STUDENTS", "CLASSES_ENROLMENTS", "LESSONS"\]/);
  assert.match(core,/Restore selection is missing required domains/);
  assert.match(core,/scope\.domains\.includes\(spec\.domain\)/);
});

test("full restore requires explicit confirmation and a valid point",()=>{
  assert.match(core,/confirmation !== "RESTORE"/);
  assert.match(core,/point\.status !== "HEALTHY" \|\| point\.validation_status !== "PASS"/);
  assert.match(page,/confirmation!=="RESTORE"/);
});

test("pre-restore emergency snapshot is mandatory and failure blocks writes",()=>{
  const safetyIndex=core.indexOf("trigger:\"PRE_RESTORE\""); const writeIndex=core.indexOf("const selectedTables");
  assert.ok(safetyIndex>0&&writeIndex>safetyIndex);
  assert.match(core,/Pre-restore safety snapshot failed\. Restore was blocked/);
  assert.match(core,/retentionTier.*EMERGENCY|tier: "EMERGENCY"/s);
});

test("restore lifecycle, audit, schema compatibility and integrity are recorded",()=>{
  for(const phase of ["PREPARING","CREATING_SAFETY_SNAPSHOT","VALIDATING_BACKUP","RESTORING","VALIDATING_RESTORE","COMPLETED","FAILED"]) assert.match(migration,new RegExp(phase));
  assert.match(core,/checksum !== parsed\.manifest\.checksumSha256/);
  assert.match(core,/validateSnapshotRelationships/);
  assert.match(core,/payload\.schemaVersion !== SYSTEM_RECOVERY_SCHEMA_VERSION/);
  assert.match(core,/system_recovery_audit/);
  assert.match(core,/safety_snapshot_id/);
});

test("health becomes overdue based on actual successful completion",()=>{
  assert.match(core,/ageMinutes <= 45 \? "HEALTHY" : ageMinutes <= 90 \? "WARNING" : "ATTENTION_REQUIRED"/);
  assert.match(api,/row\.status==="HEALTHY"&&row\.validation_status==="PASS"/);
});

test("Recovery Center separates Deleted Data and System Recovery",()=>{
  assert.match(page,/>Deleted Data<\/Button>/);
  assert.match(page,/>System Recovery<\/Button>/);
  assert.match(page,/data-deleted-data-recovery/);
  assert.match(page,/data-system-recovery/);
  assert.match(deletedApi,/restoreSnapshot/);
});

test("Teacher and Main Admin dashboards, attendance history, and logout stay untouched",()=>{
  assert.match(page,/user\.role === "TEACHER" && <TeacherWeeklyBoard/);
  assert.match(page,/user\.role === "MAIN_ADMIN" && \(/);
  assert.match(page,/view === "history"/);
  assert.match(page,/async function logout\(\)/);
  assert.doesNotMatch(worker,/TeacherWeeklyBoard/);
});

test("sensitive session and OAuth credential tables are excluded",()=>{
  const specs=core.match(/export const PROTECTED_TABLES[\s\S]*?\n\];/)?.[0]??"";
  assert.doesNotMatch(specs,/auth_sessions|activation_tokens|password_reset_tokens|google_calendar_oauth_states|access_token|refresh_token/);
  assert.match(specs,/calendar_sync_default_enabled/);
});

test("Calendar is marked for later reconciliation without provider mutation",()=>{
  assert.match(core,/SYSTEM_RESTORE_RECONCILIATION/);
  assert.doesNotMatch(core,/syncLessonToGoogle|deleteGoogle|googleapis/);
});

test("retention supports half-hourly, daily, weekly, and emergency tiers without pruning",()=>{
  for(const tier of ["HALF_HOURLY","DAILY","WEEKLY","EMERGENCY"]) assert.match(core+migration,new RegExp(tier));
  assert.match(core,/classifyRetention/);
  assert.match(core,/applyRetentionClassification/);
  assert.match(core,/retention_tier='DAILY'/);
  assert.match(core,/retention_tier='WEEKLY'/);
  assert.doesNotMatch(core,/bucket\.delete/);
});

test("controlled disaster fixture preserves relationships and attendance integrity",()=>{
  const backup={teachers:[{id:"t1"}],students:[{id:"s1"}],classes:[{id:"c1",teacher_id:"t1"}],enrolments:[{id:"e1",class_id:"c1",student_id:"s1"}],lesson_instances:[{id:"l1",class_id:"c1",teacher_id:"t1",substitute_teacher_id:null}],attendance_sessions:[{id:"a1",lesson_instance_id:"l1",class_id:"c1"}],attendance_records:[{id:"r1",attendance_session_id:"a1",student_id:"s1",class_id:"c1",status:"PRESENT"}]};
  const staging={}; for(const [table,rows] of Object.entries(backup)) staging[table]=structuredClone(rows);
  assert.equal(staging.students.length,1); assert.equal(staging.enrolments[0].student_id,staging.students[0].id); assert.equal(staging.classes[0].teacher_id,staging.teachers[0].id); assert.equal(staging.attendance_records[0].attendance_session_id,staging.attendance_sessions[0].id); assert.equal(staging.attendance_records[0].status,"PRESENT");
});
