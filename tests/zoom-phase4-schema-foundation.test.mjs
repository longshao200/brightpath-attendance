import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url);
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const statuses = ["DISABLED", "CREATING", "BOOKED", "PROVIDER_MISSING", "FAILED", "CANCELLED"];

test("one-off provider identity is represented consistently in both schemas and migrations", async () => {
  const [sqliteSchema, postgresSchema, sqliteMigration, postgresMigration, providerTypes] = await Promise.all([
    read("db/schema.ts"),
    read("db/schema.postgres.ts"),
    read("drizzle/0009_zoom_one_off_provider_foundation.sql"),
    read("drizzle-postgres/0013_zoom_one_off_provider_foundation.sql"),
    read("lib/zoom-booking-provider.ts"),
  ]);

  for (const source of [sqliteSchema, postgresSchema]) {
    assert.match(source, /providerMeetingId: text\("provider_meeting_id"\)/);
    assert.match(source, /providerMeetingKind: text\("provider_meeting_kind"/);
    assert.match(source, /originalLessonId: text\("original_lesson_id"\)/);
    assert.match(source, /zoom_booking_requests_provider_identity_unique/);
    assert.match(source, /providerMeetingId} is not null[^`]*providerMeetingKind} = 'ONE_OFF'/);
    assert.match(source, /zoom_booking_requests_live_replacement_source_unique/);
    assert.match(source, /originalLessonId} is not null/);
  }
  for (const migration of [sqliteMigration, postgresMigration]) {
    assert.match(migration, /provider_meeting_id/);
    assert.match(migration, /provider_account_key[^;]+provider_meeting_id/s);
    assert.match(migration, /WHERE [`"]provider_meeting_id[`"] IS NOT NULL/);
    for (const status of statuses) assert.match(migration, new RegExp(`'${status}'`));
    assert.doesNotMatch(migration, /\bUPDATE\s+[`"]?(?:brightpath[`"]?\.)?[`"]?zoom_booking_requests\b[^;]+provider_(?:account_key|meeting_id)/i);
  }
  assert.match(providerTypes, /providerAccountKey: ZoomProviderAccountKey/);
  assert.match(providerTypes, /providerMeetingId: string/);
  assert.match(providerTypes, /providerMeetingId: string \| null/);
  for (const status of statuses) assert.match(providerTypes, new RegExp(`"${status}"`));
});

test("foundation leaves recurring Zoom Class mapping semantics unchanged", async () => {
  const [sqliteMigration, postgresMigration] = await Promise.all([
    read("drizzle/0009_zoom_one_off_provider_foundation.sql"),
    read("drizzle-postgres/0013_zoom_one_off_provider_foundation.sql"),
  ]);
  for (const migration of [sqliteMigration, postgresMigration]) {
    assert.doesNotMatch(migration, /(?:ALTER|DROP|INSERT INTO|UPDATE)\s+[`"]?(?:brightpath[`"]?\.)?[`"]?zoom_class_mappings/i);
    assert.doesNotMatch(migration, /provider_host_id/);
  }
});

test("provider identity migration permits shared recurring IDs but keeps one-off uniqueness and history", async () => {
  const [sqliteMigration, postgresMigration] = await Promise.all([
    read("drizzle/0020_zoom_provider_meeting_kind.sql"),
    read("drizzle-postgres/0024_zoom_provider_meeting_kind.sql"),
  ]);
  for (const migration of [sqliteMigration, postgresMigration]) {
    assert.match(migration, /provider_meeting_kind[^;]+DEFAULT ['"]ONE_OFF['"]/);
    assert.match(migration, /DROP INDEX[^;]+zoom_booking_requests_provider_identity_unique/);
    assert.match(migration, /CREATE UNIQUE INDEX[^;]+zoom_booking_requests_provider_identity_unique[^;]+provider_meeting_id[^;]+provider_meeting_kind[^;]+ONE_OFF/is);
    assert.doesNotMatch(migration, /\b(?:DELETE|UPDATE)\s+[`"]?(?:brightpath[`"]?\.)?[`"]?zoom_booking_requests\b/i);
  }
});

test("Replacement reservation migration keys live requests by exact source lesson", async () => {
  const [sqliteMigration, postgresMigration] = await Promise.all([
    read("drizzle/0021_zoom_replacement_source_identity.sql"),
    read("drizzle-postgres/0025_zoom_replacement_source_identity.sql"),
  ]);
  for (const migration of [sqliteMigration, postgresMigration]) {
    assert.match(migration, /ADD(?: COLUMN)?[^;]+original_lesson_id/);
    assert.match(migration, /DROP INDEX[^;]+zoom_booking_requests_live_replacement_source_unique/);
    assert.match(migration, /CREATE UNIQUE INDEX[^;]+zoom_booking_requests_live_replacement_source_unique[^;]+class_id[^;]+original_lesson_id/is);
    assert.match(migration, /original_lesson_id[^;]+IS NOT NULL/i);
    assert.doesNotMatch(migration, /\b(?:DELETE|UPDATE)\s+[`"]?(?:brightpath[`"]?\.)?[`"]?zoom_booking_requests\b/i);
  }
});

test("SQLite migration preserves history and enforces one-off provider identity", async (t) => {
  const available = spawnSync("sqlite3", ["-version"], { encoding: "utf8" });
  if (available.error?.code === "ENOENT") {
    t.skip("sqlite3 is unavailable");
    return;
  }
  assert.equal(available.status, 0, available.stderr);

  const directory = await mkdtemp(join(tmpdir(), "brightpath-zoom-phase4-"));
  const database = join(directory, "migration.sqlite");
  const migration = await read("drizzle/0009_zoom_one_off_provider_foundation.sql");
  const fixture = `
PRAGMA foreign_keys=ON;
CREATE TABLE classes (id text PRIMARY KEY);
CREATE TABLE teachers (id text PRIMARY KEY);
CREATE TABLE lesson_instances (id text PRIMARY KEY);
CREATE TABLE accounts (id text PRIMARY KEY);
INSERT INTO classes VALUES ('class-1');
INSERT INTO teachers VALUES ('teacher-1');
CREATE TABLE zoom_booking_requests (
  id text PRIMARY KEY NOT NULL,
  class_id text NOT NULL REFERENCES classes(id),
  teacher_id text NOT NULL REFERENCES teachers(id),
  lesson_type text NOT NULL CHECK (lesson_type IN ('REPLACEMENT','EXTRA')),
  lesson_date text NOT NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  original_occurrence_date text,
  notes text,
  status text DEFAULT 'PENDING' NOT NULL CHECK (status IN ('PENDING','BOOKED','REJECTED','CANCELLED')),
  provider_status text DEFAULT 'DISABLED' NOT NULL CHECK (provider_status IN ('DISABLED')),
  provider_account_key text CHECK (provider_account_key IS NULL OR provider_account_key IN ('ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2')),
  approved_lesson_id text REFERENCES lesson_instances(id),
  reviewed_by_account_id text REFERENCES accounts(id),
  reviewed_at text,
  created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX zoom_booking_requests_schedule_idx ON zoom_booking_requests (lesson_date,status);
CREATE INDEX zoom_booking_requests_teacher_idx ON zoom_booking_requests (teacher_id);
INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time)
VALUES ('historical','class-1','teacher-1','EXTRA','2026-10-05','09:00','10:00');
${migration}
`;
  const fixturePath = join(directory, "fixture.sql");
  await writeFile(fixturePath, fixture);

  try {
    execFileSync("sqlite3", [database, `.read ${fixturePath}`], { cwd: root, encoding: "utf8", stdio: "pipe" });
    const historical = execFileSync("sqlite3", [database, "SELECT provider_account_key IS NULL,provider_meeting_id IS NULL,provider_status FROM zoom_booking_requests WHERE id='historical';"], { encoding: "utf8" }).trim();
    assert.equal(historical, "1|1|DISABLED");

    for (const [id, account, meeting, status] of [
      ["account-1", "ZOOM_ACCOUNT_1", "meeting-X", "BOOKED"],
      ["account-2", "ZOOM_ACCOUNT_2", "meeting-X", "CREATING"],
      ["null-1", null, null, "PROVIDER_MISSING"],
      ["null-2", null, null, "FAILED"],
      ["cancelled", "ZOOM_ACCOUNT_1", "meeting-Y", "CANCELLED"],
    ]) {
      const values = [id, "class-1", "teacher-1", "EXTRA", "2026-10-05", "10:00", "11:00", status, account, meeting]
        .map((value) => value === null ? "NULL" : `'${value}'`).join(",");
      execFileSync("sqlite3", [database, `INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_status,provider_account_key,provider_meeting_id) VALUES (${values});`], { encoding: "utf8", stdio: "pipe" });
    }

    const duplicate = spawnSync("sqlite3", [database, "INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_status,provider_account_key,provider_meeting_id) VALUES ('duplicate','class-1','teacher-1','EXTRA','2026-10-05','11:00','12:00','BOOKED','ZOOM_ACCOUNT_1','meeting-X');"], { encoding: "utf8" });
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /UNIQUE constraint failed/);

    const invalidStatus = spawnSync("sqlite3", [database, "INSERT INTO zoom_booking_requests (id,class_id,teacher_id,lesson_type,lesson_date,start_time,end_time,provider_status) VALUES ('invalid','class-1','teacher-1','EXTRA','2026-10-05','12:00','13:00','UNKNOWN');"], { encoding: "utf8" });
    assert.notEqual(invalidStatus.status, 0);
    assert.match(invalidStatus.stderr, /CHECK constraint failed/);

    const count = execFileSync("sqlite3", [database, "SELECT COUNT(*) FROM zoom_booking_requests WHERE provider_meeting_id IS NULL;"], { encoding: "utf8" }).trim();
    assert.equal(count, "3");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
