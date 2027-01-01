import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("V2 migrations are additive, constrained, provider-neutral, and equivalent", async () => {
  const [sqlite, postgres] = await Promise.all([read("drizzle/0010_class_model_v2_foundation.sql"), read("drizzle-postgres/0014_class_model_v2_foundation.sql")]);
  for (const table of ["class_teachers", "class_weekly_slots", "class_slot_teachers", "class_slot_provider_mappings"]) {
    assert.match(sqlite, new RegExp(`CREATE TABLE .${table}.`));
    assert.match(postgres, new RegExp(`CREATE TABLE .*${table}`));
  }
  for (const sql of [sqlite, postgres]) {
    assert.match(sql, /class_slot_id/);
    assert.match(sql, /ON DELETE CASCADE/);
    assert.match(sql, /class_teachers_class_teacher_unique/);
    assert.match(sql, /class_slot_teachers_slot_teacher_unique/);
    assert.doesNotMatch(sql, /DROP (TABLE|COLUMN)|RENAME COLUMN/i);
  }
});

test("projection centralizes V2 authority and stable Slot occurrence identity", async () => {
  const [materializer, route, dates] = await Promise.all([read("lib/regular-lesson-materialization.ts"), appRouteSource(), read("lib/regular-lesson-dates.mjs")]);
  assert.match(materializer, /slotRows\.results\.length \? slotRows\.results :/);
  assert.match(materializer, /class_slot_id/);
  assert.match(route, /activeSlots\.length \? activeSlots :/);
  assert.match(route, /class_slot_teachers/);
  assert.match(dates, /classSlotId \? `regular:/);
});

test("V2 Class writes save metadata, team, Slots and Slot Teachers in one batch", async () => {
  const route = await appRouteSource();
  assert.match(route, /const relationshipWrites = slots \? v2RelationshipStatements/);
  assert.match(route, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
  assert.match(route, /await db\.batch\(\[updateClass, \.\.\.relationshipWrites\]\)/);
  assert.match(route, /relationshipWrites\.push\(db\.prepare\(`UPDATE zoom_class_mappings SET class_slot_id=\?/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
  assert.match(route, /validateTeachingTeam/);
  assert.doesNotMatch(route, /Teachers cannot assign other Teachers/);
});

test("SQLite migration enforces relationship integrity while preserving stable Slot identity", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "brightpath-v2-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "model.sqlite");
  const setup = `PRAGMA foreign_keys=ON;
    CREATE TABLE classes(id TEXT PRIMARY KEY, weekly_day INTEGER, start_time TEXT, end_time TEXT);
    CREATE TABLE teachers(id TEXT PRIMARY KEY);
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY, class_id TEXT NOT NULL, lesson_date TEXT NOT NULL);
    CREATE TABLE zoom_class_mappings(zoom_meeting_id TEXT PRIMARY KEY);
    INSERT INTO classes VALUES ('class-1',4,'20:30','22:00');
    INSERT INTO teachers VALUES ('teacher-1'),('teacher-2');`;
  const migration = await read("drizzle/0010_class_model_v2_foundation.sql");
  await writeFile(join(directory, "setup.sql"), `${setup}\n${migration}`);
  execFileSync("sqlite3", [database, `.read ${join(directory, "setup.sql")}`]);

  const sql = (statement) => execFileSync("sqlite3", [database, "PRAGMA foreign_keys=ON;", statement], { encoding: "utf8" }).trim();
  sql("INSERT INTO class_teachers(class_id,teacher_id) VALUES('class-1','teacher-1');");
  assert.throws(() => sql("INSERT INTO class_teachers(class_id,teacher_id) VALUES('class-1','teacher-1');"));
  sql("INSERT INTO class_weekly_slots(id,class_id,weekday,start_time,end_time,platform_type) VALUES('slot-a','class-1',4,'20:30','22:00','ZOOM'),('slot-b','class-1',6,'16:30','18:00','MICROSOFT_TEAMS');");
  sql("INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES('slot-b','teacher-1'),('slot-b','teacher-2');");
  assert.throws(() => sql("INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES('slot-b','teacher-2');"));
  assert.throws(() => sql("INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES('missing','teacher-1');"));
  sql("UPDATE class_weekly_slots SET weekday=0,start_time='09:00',end_time='10:00' WHERE id='slot-a';");
  assert.equal(sql("SELECT id||':'||weekday||':'||start_time FROM class_weekly_slots WHERE id='slot-a';"), "slot-a:0:09:00");
  assert.equal(sql("SELECT COUNT(*) FROM classes;"), "1");
});

test("V2 replacement, cancellation, and Attendance paths require exact occurrence identity", async () => {
  const [route, page] = await Promise.all([appRouteSource(), homePageSource()]);
  assert.match(route, /Select the exact Regular lesson occurrence being replaced/);
  assert.match(route, /SELECT id FROM lesson_instances WHERE replaces_lesson_id=\?/);
  assert.match(route, /Select the exact Weekly Slot occurrence to cancel/);
  assert.match(route, /Select the exact Weekly Slot occurrence for Attendance/);
  assert.match(page, /originalOccurrenceId/);
  assert.doesNotMatch(page, /new Map\(data\.upcoming/);
});
