import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { lessonIdentity } from "../lib/lesson-identity.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("non-Zoom creation skips the provider while a Zoom Class requests one recurring meeting", async () => {
  const [route, sync, api] = await Promise.all([read("app/api/app/route.ts"), read("lib/zoom-class-sync.ts"), read("lib/zoom-api.ts")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.match(add, /platform\.platformType === "ZOOM" && !importingExistingZoomMeeting \? await safeReconcileZoomClassMeeting/);
  assert.match(sync, /createZoomMeeting\(token, host\.id, providerInput\(classRow\)\)/);
  assert.equal((sync.match(/createZoomMeeting\(/g) ?? []).length, 1);
  assert.match(api, /type: input\.recurrence \? 8 : 2/);
  assert.match(sync, /recurrence: \{ type: 2 as const, repeatInterval: 1/);
  assert.match(sync, /timezone: MALAYSIA_TIMEZONE/);
});

test("provider mapping is written after creation and existing identity prevents duplicates", async () => {
  const sync = await read("lib/zoom-class-sync.ts");
  assert.ok(sync.indexOf("const created = await createZoomMeeting") < sync.indexOf('INSERT INTO zoom_class_mappings'));
  assert.ok(sync.indexOf("if (existing?.zoom_meeting_id)") < sync.indexOf("createZoomMeeting(token"));
  assert.match(sync, /updateZoomMeeting\(token, Number\(existing\.zoom_meeting_id\)/);
  assert.match(sync, /DELETE FROM zoom_class_mappings[\s\S]*createZoomMeeting/);
  assert.match(sync, /deleteZoomMeeting\(token, created\.data\.id\)\.catch/);
});

test("provider failures preserve BrightPath writes and expose retry status", async () => {
  const [route, page] = await Promise.all([read("app/api/app/route.ts"), read("app/page.tsx")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.ok(add.indexOf("INSERT INTO classes") < add.indexOf("const zoomSync = platform.platformType"));
  assert.match(route, /case "retry_zoom_class_setup"/);
  assert.match(page, /Zoom Meeting/);
  assert.match(page, /Setup failed/);
  assert.match(page, /Retry Zoom setup/);
  assert.match(page, /Class created\. Zoom setup failed\. Retry from Class details\./);
});

test("edit updates one mapped meeting and failure does not revert the Class", async () => {
  const route = await read("app/api/app/route.ts");
  const edit = route.slice(route.indexOf('case "edit_class"'), route.indexOf('case "retry_zoom_class_setup"'));
  assert.ok(edit.indexOf("UPDATE classes SET") < edit.indexOf("safeReconcileZoomClassMeeting"));
  assert.doesNotMatch(edit, /createZoomMeeting/);
  assert.match(edit, /zoomSync: zoomSync\.status/);
});

test("archive removes provider mapping explicitly, restore reconciles once, and permanent delete refuses unsafe cleanup", async () => {
  const route = await read("app/api/app/route.ts");
  const archive = route.slice(route.indexOf('case "remove_class"'), route.indexOf('case "restore_class"'));
  const restore = route.slice(route.indexOf('case "restore_class"'), route.indexOf('case "permanent_delete_class"'));
  const remove = route.slice(route.indexOf('case "permanent_delete_class"'), route.indexOf('case "enrol_student"'));
  assert.match(archive, /removeZoomClassMeeting\(classId, "archive"\)/);
  assert.match(restore, /safeReconcileZoomClassMeeting\(classId, user\.id\)/);
  assert.match(remove, /removeZoomClassMeeting\(classId, "permanent_delete"\)/);
  assert.match(remove, /Zoom meeting cleanup failed\. The Class was not permanently removed/);
});

test("Zoom Schedule uses database subject for regular, extra, replacement and pending cards without provider reads", async () => {
  const [route, component] = await Promise.all([read("app/api/zoom-schedule/route.ts"), read("components/zoom-schedule.tsx")]);
  assert.match(route, /c\.name AS class_name,c\.subject/);
  assert.match(route, /class_name: classRow\.name, subject: classRow\.subject/);
  assert.match(component, /title=\{lessonIdentity\(row\)\}/);
  assert.match(component, /truncate text-\[10px\]/);
  assert.match(component, /selected\.subject \?\? "No subject"/);
  assert.doesNotMatch(route, /getZoomMeeting|listZoomMeetings|getZoomAccessToken/);
});

test("lesson identity supports Chinese and long subjects without deriving from Zoom topic", () => {
  assert.equal(lessonIdentity({ class_name: "S2C", subject: "华文" }), "S2C · 华文");
  const long = lessonIdentity({ class_name: "S2C", subject: "Advanced Mathematical Problem Solving and Applied Statistics" });
  assert.equal(long, "S2C · Advanced Mathematical Problem Solving and Applied Statistics");
  assert.equal(lessonIdentity({ class_name: "S2C", subject: "" }), "S2C");
});

test("Extra and Replacement approval remains lesson-level and does not create recurring meetings", async () => {
  const route = await read("app/api/zoom-schedule/route.ts");
  assert.match(route, /lesson_type='REPLACEMENT'|booking\.lesson_type === "REPLACEMENT"/);
  assert.match(route, /'EXTRA','ACTIVE'/);
  assert.doesNotMatch(route, /createZoomMeeting/);
});

test("Create Class from Zoom links the imported meeting without creating a duplicate provider meeting", async () => {
  const [ui, route] = await Promise.all([read("components/zoom-import.tsx"), read("app/api/app/route.ts")]);
  assert.match(ui, /skipZoomProviderSetup: true/);
  assert.match(route, /body\.skipZoomProviderSetup === true && user\.role === "MAIN_ADMIN"/);
});
