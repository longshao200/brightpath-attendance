import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

test("S2C active roster changes 0 → 1 → 0 from real enrolment state", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE classes (id TEXT PRIMARY KEY, name TEXT, teacher_id TEXT, status TEXT);
    CREATE TABLE students (id TEXT PRIMARY KEY, english_full_name TEXT, level TEXT, status TEXT);
    CREATE TABLE enrolments (
      id TEXT PRIMARY KEY,
      class_id TEXT,
      student_id TEXT,
      status TEXT,
      enrolled_at TEXT DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT
    );
    INSERT INTO classes VALUES ('class-s2c', 'S2C', 'teacher-a', 'ACTIVE');
    INSERT INTO students VALUES ('student-a', 'HO SHAOLONG', 'Form 2', 'ACTIVE');
  `);

  const currentRoster = () => db.prepare(`
    SELECT e.class_id, e.student_id, e.status AS enrolment_status,
      st.status AS student_status, st.english_full_name, st.level
    FROM enrolments e
    JOIN students st ON st.id=e.student_id
    JOIN classes c ON c.id=e.class_id
    WHERE e.class_id='class-s2c'
      AND e.status='ACTIVE'
      AND st.status='ACTIVE'
      AND c.status='ACTIVE'
  `).all();

  assert.equal(currentRoster().length, 0);

  db.prepare("INSERT INTO enrolments (id, class_id, student_id, status) VALUES (?, ?, ?, 'ACTIVE')")
    .run("enrolment-a", "class-s2c", "student-a");
  const afterAdd = currentRoster();
  assert.equal(afterAdd.length, 1);
  assert.equal(afterAdd[0].english_full_name, "HO SHAOLONG");
  assert.equal(afterAdd[0].enrolment_status, "ACTIVE");
  assert.equal(afterAdd[0].student_status, "ACTIVE");

  db.prepare("UPDATE enrolments SET status='INACTIVE', ended_at=CURRENT_TIMESTAMP WHERE class_id=? AND student_id=? AND status='ACTIVE'")
    .run("class-s2c", "student-a");
  assert.equal(currentRoster().length, 0);
});

