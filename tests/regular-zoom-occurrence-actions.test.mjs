import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const zoom = await readFile(new URL("../components/zoom-schedule.tsx", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
const calendar = await readFile(new URL("../lib/google-calendar-sync.ts", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("active Regular Zoom occurrence exposes occurrence-only actions", () => {
  assert.match(zoom, /selected\.status === "ACTIVE"[\s\S]*Assign Substitute Teacher/);
  assert.match(zoom, /Cancel Lesson/);
  assert.match(zoom, /Only this exact occurrence will be cancelled/);
  assert.doesNotMatch(zoom, />Cancel Class</);
  assert.match(zoom, /startsWith\("regular:"\) \? "" : selected\.id/);
});

test("cancelled Zoom occurrences remain visible and hide active actions", () => {
  assert.match(zoom, /selected\.status === "ACTIVE"/);
  assert.match(zoom, /selected\.status === "ACTIVE" && Boolean\(selected\.can_manage_substitute\)/);
  assert.match(zoom, /Boolean\(data\?\.canApprove\) && <Button[^>]*>[\s\S]*Cancel Lesson/);
  assert.match(api, /UPDATE lesson_instances SET status='CANCELLED'/);
});

test("substitute Calendar ownership follows the effective occurrence Teacher", () => {
  assert.match(calendar, /COALESCE\(li\.substitute_teacher_id, li\.teacher_id\) AS teacher_id/);
  assert.match(api, /deleteOwnedGoogleEventMapping\(previousMapping\)/);
  assert.match(api, /operation: "assign_substitute"/);
  assert.match(api, /operation: "remove_substitute"/);
  assert.ok(api.indexOf("UPDATE lesson_instances SET substitute_teacher_id=?") < api.indexOf('operation: "assign_substitute"'));
});

test("lesson surfaces show effective and regular Teacher context", () => {
  assert.match(zoom, /Regular Teacher/);
  assert.match(zoom, /substitute_teacher_name/);
  assert.match(page, /Substitute for \{String\(row\.teacher_name/);
});

test("Regular cancellation cleans only the resolved Zoom provider occurrence after the durable update", () => {
  assert.match(api, /removeZoomClassOccurrence\(classId, String\(occurrence\.lesson_date\), String\(occurrence\.start_time\)\)/);
  assert.ok(api.indexOf("await db.batch(statements);") < api.indexOf("removeZoomClassOccurrence(classId"));
});
