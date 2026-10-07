import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const zoom = await readFile(new URL("../app/api/zoom-schedule/route.ts", import.meta.url), "utf8");

test("Teacher Create defaults its Teaching Team and first schedule to the signed-in Teacher", () => {
  assert.match(page, /defaultTeacherIds = data\.user\.role === "TEACHER" && data\.user\.teacherId \? \[data\.user\.teacherId\] : \[\]/);
  assert.match(page, /teacherIds: defaultTeacherIds/);
  assert.match(page, /lockedTeacherId=\{data\.user\.role === "TEACHER" \? data\.user\.teacherId : null\}/);
  assert.match(page, /placeholder="\+ Add Teacher"/);
});

test("active Teacher roster supports an immediate multi-Teacher team without duplicates", () => {
  assert.match(api, /FROM teachers WHERE status='ACTIVE' ORDER BY english_name/);
  assert.match(page, /!selected\.includes\(String\(teacher\.id\)\)/);
  assert.match(api, /A Teacher cannot be added to the Teaching Team twice/);
  assert.match(api, /inactive or unauthorized Teacher/);
  assert.doesNotMatch(api, /Teachers cannot assign other Teachers to a Class/);
});

test("each schedule selects one fixed team member or the explicit Teaching Team mode", () => {
  assert.match(page, /team\.includes\(String\(teacher\.id\)\)/);
  assert.match(page, /teacherId === "__team" \? \{ assignmentMode: "TEAM", teacherIds: \[\] \}/);
  assert.match(page, /<SelectItem value="__team">Teaching Team<\/SelectItem>/);
  assert.match(page, /preferredTeacherId && team\.includes\(preferredTeacherId\) \? preferredTeacherId : team\[0\]/);
  assert.match(page, /setSlots\(\[\.\.\.slots,/);
  assert.match(api, /supports one Teacher/);
  assert.match(api, /must select a Teacher or Teaching Team/);
  assert.match(api, /Every Weekly Schedule Teacher must belong to the Teaching Team/);
});

test("removing a Teacher clears affected draft schedule assignments and self remains locked", () => {
  assert.match(page, /slot\.teacherIds\.filter\(\(id\) => teacherIds\.includes\(id\)\)/);
  assert.match(page, /teacherId !== lockedTeacherId/);
});

test("Zoom account is schedule-local, static, required, persisted, and hydrated independently", () => {
  assert.match(page, /slot\.platformType === "ZOOM"[\s\S]*Zoom Account \*/);
  assert.match(page, /ZOOM_PROVIDER_ACCOUNTS\.map/);
  assert.doesNotMatch(page, />Zoom Host \*</);
  assert.match(api, /Weekly Schedule \$\{index \+ 1\} Zoom Account/);
  assert.match(api, /INSERT INTO class_slot_provider_mappings/);
  assert.match(api, /UPDATE class_slot_provider_mappings SET status='DISABLED'/);
  assert.match(api, /ON CONFLICT\(slot_id,provider\) DO UPDATE/);
  assert.match(page, /data\.slotProviderMappings\.find/);
});

test("Zoom board routes regular occurrences with slot-qualified provider accounts", () => {
  assert.match(zoom, /class_slot_provider_mappings pm ON pm\.slot_id=ws\.id/);
  assert.match(zoom, /class_slot_provider_mappings pm ON pm\.slot_id=li\.class_slot_id/);
  assert.match(zoom, /String\(row\.class_slot_id/);
  assert.match(zoom, /regular\?\.provider_account_key \?\? classRow\.provider_account_key/);
});

test("Class form does not fetch live Zoom hosts and adding a row has no API request", () => {
  const editorStart = page.indexOf("function WeeklyScheduleEditor");
  const editorEnd = page.indexOf('type View =', editorStart);
  const editor = page.slice(editorStart, editorEnd);
  assert.doesNotMatch(editor, /api\(/);
  const recordStart = page.indexOf("function RecordDialog");
  const recordEnd = page.indexOf("function ClassEditDialog", recordStart);
  assert.doesNotMatch(page.slice(recordStart, recordEnd), /api\("\/api\/zoom-hosts"\)/);
});
