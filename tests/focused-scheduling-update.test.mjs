import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Weekly Schedules have additive per-schedule start dates with legacy fallback", async () => {
  const [schema, migration, materializer, route] = await Promise.all([
    read("db/schema.ts"), read("drizzle/0011_weekly_schedule_start_date.sql"),
    read("lib/regular-lesson-materialization.ts"), read("app/api/app/route.ts"),
  ]);
  assert.match(schema, /startDate: text\("start_date"\)/);
  assert.match(migration, /ADD COLUMN `start_date` text/);
  assert.match(materializer, /COALESCE\(s\.start_date,c\.start_date\) AS start_date/);
  assert.match(route, /rule\.start_date \?\? classRow\.start_date/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
});

test("Class editor uses natural scheduling terminology and permits one optional Teacher", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /Weekly Schedule/);
  assert.match(page, /Start Date \*/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /__unassigned/);
  assert.doesNotMatch(page, />Slot \{index \+ 1\}</);
  assert.doesNotMatch(page, /Provider automation is not configured/);
});

test("Create and Edit Class share the numbered, compact three-section presentation", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, />1<\/span><h3 className="font-semibold text-slate-900">Basic Information/);
  assert.match(page, />2<\/span><div><h3 className="font-semibold text-slate-900">Teachers/);
  assert.match(page, />3<\/span><div><h3 className="font-semibold text-slate-900">Weekly Schedule/);
  assert.match(page, /lg:grid-cols-\[1\.05fr_1\.2fr_\.85fr_\.85fr_1\.2fr_1fr_auto\]/);
  assert.match(page, /sm:max-w-6xl/);
  assert.doesNotMatch(page, /weekly time<\/p>/);
});

test("single occurrence cancellation, Replacement context, and Extra Date remain focused", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("app/page.tsx")]);
  assert.match(route, /UPDATE lesson_instances SET status='CANCELLED'/);
  assert.match(route, /status='REPLACED'/);
  assert.match(route, /type === "EXTRA"/);
  assert.match(page, /Replacement Date \*/);
  assert.match(page, /type="date" required value=\{lessonDate\}/);
  assert.match(page, /This will cancel only this lesson/);
});
