import { appRouteSource } from './support/app-source.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { cleanIds, listRemovedAttendance, removeFinalizedAttendance, restoreRemovedAttendance } from "../lib/attendance-removal.ts";

const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// D1-shaped wrapper over node:sqlite: batch() runs in one transaction, like D1 and the PostgreSQL adapter.
async function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys=ON");
  raw.exec(`CREATE TABLE classes(id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE students(id TEXT PRIMARY KEY, english_full_name TEXT);
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY, class_id TEXT REFERENCES classes(id), type TEXT, status TEXT DEFAULT 'ACTIVE', lesson_date TEXT, start_time TEXT, end_time TEXT, updated_at TEXT);
    CREATE TABLE attendance_sessions(id TEXT PRIMARY KEY, lesson_instance_id TEXT NOT NULL REFERENCES lesson_instances(id), class_id TEXT NOT NULL REFERENCES classes(id),
      teacher_id TEXT, qr_token_hash TEXT NOT NULL, qr_access_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN', lesson_note TEXT, all_marked_at TEXT,
      opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL, closed_at TEXT);
    CREATE UNIQUE INDEX attendance_sessions_lesson_unique ON attendance_sessions(lesson_instance_id);
    CREATE TABLE attendance_records(id TEXT PRIMARY KEY, attendance_session_id TEXT NOT NULL REFERENCES attendance_sessions(id), student_id TEXT NOT NULL REFERENCES students(id),
      class_id TEXT NOT NULL REFERENCES classes(id), student_name_snapshot TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', method TEXT, check_in_time TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
  raw.exec(`CREATE TABLE lesson_qr_credentials(lesson_instance_id TEXT PRIMARY KEY, active_lesson_instance_id TEXT, first_check_in_at TEXT,
      duration_minutes INTEGER, qr_expires_at TEXT, manual_activated_at TEXT, manual_cutoff_at TEXT);`);
  raw.exec(await read("drizzle/0038_removed_attendance.sql"));
  const statement = (sql, values = []) => ({
    sql, values,
    bind: (...next) => statement(sql, next),
    first: async () => raw.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...values).changes) } }),
  });
  const db = {
    prepare: sql => statement(sql),
    batch: async statements => {
      raw.exec("BEGIN");
      try {
        const results = statements.map(s => ({ results: [], meta: { changes: Number(raw.prepare(s.sql).run(...s.values).changes) } }));
        raw.exec("COMMIT");
        return results;
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    },
  };
  raw.exec(`INSERT INTO classes VALUES ('C1','Form 4 Maths','ACTIVE');
    INSERT INTO students VALUES ('st-a','Alex Tan'),('st-b','Alex Tan'),('st-c','Bea Lim');
    INSERT INTO lesson_instances(id,class_id,type,status,lesson_date,start_time,end_time) VALUES ('L1','C1','REGULAR','COMPLETED','2026-12-21','10:00','11:00'),('L2','C1','EXTRA','COMPLETED','2026-12-22','10:00','11:00');
    INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)
      VALUES ('S1','L1','C1','T1','h1','c1','CLOSED','Chapter 3','2026-12-21T03:30:00Z','2026-12-21T03:31:00Z'),
             ('S2','L2','C1','T1','h2','c2','CLOSED',NULL,'2026-12-22T03:30:00Z','2026-12-22T03:31:00Z');
    INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) VALUES
      ('R1','S1','st-a','C1','Alex Tan','PRESENT','QR'),('R2','S1','st-b','C1','Alex Tan','ABSENT','FINALIZED'),('R3','S1','st-c','C1','Bea Lim','LATE','QR'),
      ('R4','S2','st-a','C1','Alex Tan','PRESENT','QR');`);
  return { raw, db };
}

const rows = (raw, sql) => raw.prepare(sql).all().map(row => ({ ...row }));

test("remove keeps the whole Attendance aside and frees the lesson to be recorded again", async () => {
  const { raw, db } = await database();
  const before = { session: rows(raw, "SELECT * FROM attendance_sessions WHERE id='S1'"), records: rows(raw, "SELECT * FROM attendance_records WHERE attendance_session_id='S1' ORDER BY id") };
  const outcome = await removeFinalizedAttendance(db, ["S1"], "admin", Date.parse("2026-12-23T01:00:00Z"));
  assert.deepEqual(outcome, [{ id: "S1", ok: true, lessonId: "L1" }]);
  assert.equal(rows(raw, "SELECT id FROM attendance_sessions WHERE lesson_instance_id='L1'").length, 0);
  assert.equal(rows(raw, "SELECT id FROM attendance_records WHERE attendance_session_id='S1'").length, 0);
  // Finalize had marked the lesson COMPLETED; it is an unrecorded lesson again.
  assert.equal(raw.prepare("SELECT status FROM lesson_instances WHERE id='L1'").get().status, "ACTIVE");
  assert.equal(raw.prepare("SELECT status FROM lesson_instances WHERE id='L2'").get().status, "COMPLETED");
  // The other lesson is untouched.
  assert.equal(rows(raw, "SELECT id FROM attendance_records WHERE attendance_session_id='S2'").length, 1);
  const saved = raw.prepare("SELECT * FROM removed_attendance WHERE session_id='S1'").get();
  assert.equal(saved.status, "REMOVED");
  assert.equal(saved.present_count, 2);
  assert.equal(saved.absent_count, 1);
  assert.equal(saved.removed_by, "admin");
  const snapshot = JSON.parse(saved.snapshot_json);
  assert.deepEqual(snapshot.session, before.session[0]);
  assert.deepEqual(snapshot.records, before.records);
  // The lesson can be recorded again.
  raw.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,qr_token_hash,qr_access_code,status,expires_at) VALUES ('S9','L1','C1','h','c','OPEN','x')");
  const list = await listRemovedAttendance(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].class_name, "Form 4 Maths");
  assert.equal(list[0].recorded_again, 1);
});

test("restore puts back the same rows, and same-name Students stay distinct", async () => {
  const { raw, db } = await database();
  const before = { session: rows(raw, "SELECT * FROM attendance_sessions WHERE id='S1'"), records: rows(raw, "SELECT * FROM attendance_records WHERE attendance_session_id='S1' ORDER BY id") };
  await removeFinalizedAttendance(db, ["S1"], "admin");
  assert.deepEqual(await restoreRemovedAttendance(db, ["S1"], "admin2"), [{ id: "S1", ok: true, lessonId: "L1" }]);
  assert.deepEqual(rows(raw, "SELECT * FROM attendance_sessions WHERE id='S1'"), before.session);
  assert.equal(raw.prepare("SELECT status FROM lesson_instances WHERE id='L1'").get().status, "COMPLETED");
  assert.deepEqual(rows(raw, "SELECT * FROM attendance_records WHERE attendance_session_id='S1' ORDER BY id"), before.records);
  assert.deepEqual(rows(raw, "SELECT student_id,status FROM attendance_records WHERE student_name_snapshot='Alex Tan' AND attendance_session_id='S1' ORDER BY student_id"),
    [{ student_id: "st-a", status: "PRESENT" }, { student_id: "st-b", status: "ABSENT" }]);
  const saved = raw.prepare("SELECT status,restored_by FROM removed_attendance WHERE session_id='S1'").get();
  assert.deepEqual({ ...saved }, { status: "RESTORED", restored_by: "admin2" });
  assert.equal((await listRemovedAttendance(db)).length, 0);
  // It can be removed again later.
  assert.equal((await removeFinalizedAttendance(db, ["S1"], "admin"))[0].ok, true);
});

test("restore is refused once the lesson has been recorded again", async () => {
  const { raw, db } = await database();
  await removeFinalizedAttendance(db, ["S1"], "admin");
  raw.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,qr_token_hash,qr_access_code,status,expires_at) VALUES ('S9','L1','C1','h','c','CLOSED','x')");
  const [outcome] = await restoreRemovedAttendance(db, ["S1"], "admin");
  assert.equal(outcome.ok, false);
  assert.match(outcome.error, /recorded again/);
  assert.equal(rows(raw, "SELECT id FROM attendance_sessions WHERE lesson_instance_id='L1'")[0].id, "S9");
  assert.equal(raw.prepare("SELECT status FROM removed_attendance WHERE session_id='S1'").get().status, "REMOVED");
});

test("restore is refused for a cancelled lesson or a permanently removed Student, and changes nothing", async () => {
  const { raw, db } = await database();
  await removeFinalizedAttendance(db, ["S1", "S2"], "admin");
  raw.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='L1'");
  raw.exec("DELETE FROM attendance_records WHERE student_id='st-c'; DELETE FROM students WHERE id='st-c'");
  const outcomes = await restoreRemovedAttendance(db, ["S1"], "admin");
  assert.match(outcomes[0].error, /cancelled/);
  raw.exec("UPDATE lesson_instances SET status='ACTIVE' WHERE id='L1'");
  assert.match((await restoreRemovedAttendance(db, ["S1"], "admin"))[0].error, /permanently removed/);
  assert.equal(rows(raw, "SELECT id FROM attendance_sessions WHERE lesson_instance_id='L1'").length, 0);
  // S2 has no such problem and restores on its own.
  assert.equal((await restoreRemovedAttendance(db, ["S2"], "admin"))[0].ok, true);
});

test("only finalized Attendance can be removed, and a change made after reading blocks the remove", async () => {
  const { raw, db } = await database();
  raw.exec("UPDATE attendance_sessions SET status='OPEN' WHERE id='S2'");
  const [open, missing] = await removeFinalizedAttendance(db, ["S2", "nope"], "admin");
  assert.equal(open.ok, false);
  assert.equal(missing.ok, false);
  assert.equal(rows(raw, "SELECT id FROM attendance_sessions WHERE id='S2'").length, 1);
  // A correction lands between the read and the write: nothing is removed or half-removed.
  const realBatch = db.batch;
  db.batch = async statements => { raw.exec("UPDATE attendance_records SET status='ABSENT', updated_at='2099-01-01 00:00:00' WHERE id='R1'"); return realBatch(statements); };
  const [changed] = await removeFinalizedAttendance(db, ["S1"], "admin");
  assert.equal(changed.ok, false);
  assert.match(changed.error, /changed/);
  assert.equal(rows(raw, "SELECT id FROM attendance_records WHERE attendance_session_id='S1'").length, 3);
  assert.equal(rows(raw, "SELECT session_id FROM removed_attendance").length, 0);
  assert.equal(raw.prepare("SELECT status FROM lesson_instances WHERE id='L1'").get().status, "COMPLETED");
});

test("bulk ids are cleaned and capped at 100", () => {
  assert.deepEqual(cleanIds([" a ", "a", "b", ""]), ["a", "b"]);
  assert.equal(cleanIds([]), null);
  assert.equal(cleanIds("a"), null);
  assert.equal(cleanIds(Array.from({ length: 101 }, (_, i) => `s${i}`)), null);
});

test("server: only Main Admin can remove or restore, and the action is audited per lesson", async () => {
  const route = await appRouteSource();
  const block = route.slice(route.indexOf('case "remove_attendance":'), route.indexOf('case "edit_closed_attendance":'));
  assert.match(block, /if \(user\.role !== "MAIN_ADMIN"\) return Response\.json\(\{ error: "Only Main Admin can remove or restore Attendance\." \}, \{ status: 403 \}\);/);
  assert.ok(block.indexOf('user.role !== "MAIN_ADMIN"') < block.indexOf("removeFinalizedAttendance(db"));
  assert.match(block, /operationAudit\(db, user, removing \? "ATTENDANCE_REMOVED" : "ATTENDANCE_RESTORED", String\(outcome\.lessonId\)/);
  assert.match(route, /removedAttendance: user\.role === "MAIN_ADMIN" \? await listRemovedAttendance\(db\) : \[\]/);
});

test("migrations exist for both databases with locked-down PostgreSQL access", async () => {
  const pg = await read("drizzle-postgres/0044_removed_attendance.sql");
  assert.match(pg, /CREATE TABLE IF NOT EXISTS brightpath\.removed_attendance/);
  assert.match(pg, /ENABLE ROW LEVEL SECURITY/);
  assert.match(pg, /REVOKE ALL ON brightpath\.removed_attendance FROM anon, authenticated/);
  assert.doesNotMatch(pg, /DELETE ON/);
});
