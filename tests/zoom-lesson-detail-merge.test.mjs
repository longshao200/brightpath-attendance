import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8");
const detail = page.match(/function ClassDetail[\s\S]*?function ReportsPanel/)?.[0] ?? "";

test("Class lesson detail has one responsive DialogContent and no merge artifacts", () => {
  assert.equal((detail.match(/data-class-lesson-details="true"/g) ?? []).length, 1);
  assert.match(detail, /data-class-lesson-details="true" className="max-h-\[94vh\] overflow-y-auto rounded-2xl sm:max-w-6xl"/);
  assert.equal((detail.match(/<DialogContent/g) ?? []).length, 1);
  assert.equal((detail.match(/<\/DialogContent>/g) ?? []).length, 1);
  assert.doesNotMatch(page, /^(?:<<<<<<<|=======|>>>>>>>)/m);
});

test("merged lesson detail retains provider, attendance and cancellation behavior", () => {
  for (const behavior of [
    "slotProviderInfo",
    "Retry Zoom setup",
    "Add Schedule",
    "Cancel Lesson",
    "CancelLessonDialog",
    "View Replacement",
    "Start QR",
    "Continue Attendance",
    "View Attendance",
  ]) assert.match(detail, new RegExp(behavior.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(detail, /Assign substitute|Change substitute|Remove Substitute|Reschedule/);
  assert.match(detail, /data\.user\.role !== "MAIN_ADMIN"/);
  assert.match(detail, /class_slot_provider_mappings|slotProviderMappings/);
});
