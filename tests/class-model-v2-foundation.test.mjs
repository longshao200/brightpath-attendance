import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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
  const [materializer, route, dates] = await Promise.all([read("lib/regular-lesson-materialization.ts"), read("app/api/app/route.ts"), read("lib/regular-lesson-dates.mjs")]);
  assert.match(materializer, /slotRows\.results\.length \? slotRows\.results :/);
  assert.match(materializer, /class_slot_id/);
  assert.match(route, /activeSlots\.length \? activeSlots :/);
  assert.match(route, /class_slot_teachers/);
  assert.match(dates, /classSlotId \? `regular:/);
});

test("V2 Class writes save metadata, team, Slots and Slot Teachers in one batch", async () => {
  const route = await read("app/api/app/route.ts");
  assert.match(route, /await db\.batch\(\[insertClass, \.\.\.\(slots \? v2RelationshipStatements/);
  assert.match(route, /await db\.batch\(\[updateClass, \.\.\.\(slots \? v2RelationshipStatements/);
  assert.match(route, /UPDATE class_weekly_slots SET status='DISABLED'/);
  assert.match(route, /Teachers cannot assign other Teachers/);
});
