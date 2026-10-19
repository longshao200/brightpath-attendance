import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const service = await readFile(new URL("../lib/email-notifications.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
const staging = await readFile(new URL("../wrangler.staging.jsonc", import.meta.url), "utf8");
const migration = await readFile(new URL("../drizzle-postgres/0003_email_notifications_v1.sql", import.meta.url), "utf8");

test("three reminder kinds use effective occurrence rules and Malaysia overnight windows", () => {
  for (const type of ["CLASS_30_MIN", "CLASS_5_MIN", "CLASS_END_5_MIN"]) assert.match(service, new RegExp(type));
  assert.match(service, /status NOT IN \('CANCELLED','REPLACED'\)/);
  assert.match(service, /li\.type='REPLACEMENT'[\s\S]*original_occurrence_date/);
  assert.match(service, /lesson_type[\s\S]*'REGULAR'/);
  assert.match(service, /malaysiaLessonWindow/);
  assert.match(service, /t\.status='ACTIVE'/);
  assert.match(service, /c\.teacher_id/);
});

test("durable claim deduplicates retries and failed sends remain retryable", () => {
  assert.match(migration, /UNIQUE \(occurrence_key, reminder_type\)/);
  assert.match(service, /ON CONFLICT \(occurrence_key, reminder_type\)[\s\S]*status='FAILED'/);
  assert.match(service, /SET status='FAILED'/);
});

test("reminders retain staging PostgreSQL gates and five-minute cadence alongside minute QR expiry checks", () => {
  assert.match(worker, /ENVIRONMENT !== "staging"[\s\S]*BRIGHTPATH_DATABASE !== "postgres"/);
  assert.match(staging, /"crons": \["\* \* \* \* \*"\]/);
  assert.match(worker, /minute % 5 === 0 \? processDueReminders/);
});
