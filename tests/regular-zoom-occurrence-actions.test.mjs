import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");

test("Zoom Regular dispatches Soft Cancel before legacy slot-qualified provider cleanup", () => {
  assert.match(api, /removeZoomClassOccurrence\(classId, String\(occurrence\.lesson_date\), String\(occurrence\.start_time\), text\(occurrence\.class_slot_id\) \|\| undefined\)/);
  const cancel = api.slice(api.indexOf('case "cancel_lesson"'), api.indexOf('case "restore_lesson"'));
  assert.ok(cancel.indexOf("zoomRegularSoftAction('CANCEL'") < cancel.indexOf("removeZoomClassOccurrence(classId"));
  const providerCleanup = cancel.lastIndexOf("removeZoomClassOccurrence(classId");
  assert.ok(providerCleanup < cancel.indexOf("await db.batch(statements);", providerCleanup));
});
