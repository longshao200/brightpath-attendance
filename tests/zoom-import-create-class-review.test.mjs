import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { constructZoomClassPrefill, zoomMeetingClassPrefill } from "../lib/zoom-import-prefill.mjs";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const meeting = (providerAccountKey = "ZOOM_ACCOUNT_1") => ({
  providerAccountKey,
  meetingId: "2152",
  hostId: "host-1",
  topic: "2026 S3C 高三文商数学补习",
  weeklySchedules: [
    { weekday: 1, startDate: "2026-10-12", startTime: "20:00", endTime: "22:00" },
    { weekday: 4, startDate: "2026-10-08", startTime: "20:00", endTime: "22:00" },
  ],
});

test("Account 1 and Account 2 identities prefill every generated Zoom slot", () => {
  for (const account of ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_2"]) {
    let id = 0;
    const prefill = constructZoomClassPrefill(meeting(account), () => `slot-${++id}`);
    assert.equal(prefill.weeklySlots.length, 2);
    assert.deepEqual(prefill.weeklySlots.map((slot) => slot.providerAccountKey), [account, account]);
    assert.deepEqual(prefill.weeklySlots.map((slot) => slot.platformType), ["ZOOM", "ZOOM"]);
    assert.deepEqual(prefill.importSource, {
      providerAccountKey: account,
      meetingId: "2152",
      hostId: "host-1",
      topic: "2026 S3C 高三文商数学补习",
    });
  }
});

test("one multi-day provider series becomes one editable Class prefill with dated slots", () => {
  let id = 0;
  const prefill = constructZoomClassPrefill(meeting(), () => `slot-${++id}`);
  assert.equal(prefill.name, "2026 S3C 高三文商数学补习");
  assert.equal(prefill.subject, "", "arbitrary provider titles must not invent a Subject");
  assert.deepEqual(prefill.weeklySlots.map(({ weekday, startDate, startTime, endTime }) => ({ weekday, startDate, startTime, endTime })), [
    { weekday: 1, startDate: "2026-10-12", startTime: "20:00", endTime: "22:00" },
    { weekday: 4, startDate: "2026-10-08", startTime: "20:00", endTime: "22:00" },
  ]);
});

test("normal Create Class editor owns imported draft Teachers, slots and final save", async () => {
  const page = await read("app/page.tsx");
  assert.match(page, /function RecordDialog/);
  assert.match(page, /classPrefill\?\.weeklySlots/);
  assert.match(page, /TeacherPicker/);
  assert.match(page, /WeeklyScheduleEditor/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /setClassSlots/);
  assert.match(page, /submit\(\{ \.\.\.values,[\s\S]*weeklySlots: classSlots,[\s\S]*importSource/);
  assert.doesNotMatch(await read("components/zoom-import.tsx"), /method: "POST"|action: "add_class"/);
});

test("normal add_class validates account ownership, maps existing meeting, and skips duplicate creation", async () => {
  const [route, sync] = await Promise.all([read("app/api/app/route.ts"), read("lib/zoom-class-sync.ts")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.match(add, /weeklySlotInputs\(body\.weeklySlots\)/);
  assert.match(add, /importedProviderAccountKey/);
  assert.match(add, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(add, /INSERT INTO zoom_class_mappings/);
  assert.match(add, /UPDATE class_slot_provider_mappings SET external_resource_id=\?,status='ACTIVE'/);
  assert.match(add, /const importingExistingZoomMeeting = usesImportedMeeting/);
  assert.match(add, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
  assert.match(add, /const zoomSync = importingExistingZoomMeeting[\s\S]*meetingId: importedMeetingId/);
  assert.match(add, /hasV2ZoomSlots[\s\S]*await reconcileZoomClassSlots/);
  assert.doesNotMatch(add, /zoomImportSource|rawImportSource/);
  assert.match(sync, /if \(current\?\.zoom_meeting_id && current\.reconciliation_state !== "PROVIDER_MISSING"\)[\s\S]*await updateZoomMeeting/);
  assert.ok(sync.indexOf("if (current?.zoom_meeting_id") < sync.indexOf("const created = await createZoomMeeting", sync.indexOf("reconcileZoomClassSlots")));
});

test("import retry identity is stable across independently opened draft slots", () => {
  const first = constructZoomClassPrefill(meeting(), () => "slot-a");
  const retry = zoomMeetingClassPrefill(meeting(), () => "slot-b");
  assert.equal(first.mutationId, retry.mutationId);
});

test("selected Zoom imports are reviewed in the normal Create Class editor", async () => {
  const [ui, page] = await Promise.all([read("components/zoom-import.tsx"), read("app/page.tsx")]);
  assert.match(ui, /selectedMeetings/);
  assert.match(ui, /function review\(meetings: Row\[\]\)/);
  assert.match(ui, /openCreateClass\(drafts\)/);
  assert.match(page, /function reviewZoomImports\(drafts: ZoomClassPrefill\[\]\)/);
  assert.match(page, /setImportClassQueue\(drafts\)/);
  assert.match(page, /<ZoomSchedule[\s\S]*createClassFromZoom=\{reviewZoomImports\}/);
  assert.match(page, /classPrefill=\{dialog === "class" \? importClassQueue\[importClassIndex\] \?\? null : null\}/);
  assert.match(page, /setDialog\("class"\)/);
  assert.match(page, /key=\{dialog === "class" && importClassQueue\.length \? `zoom-import-\$\{importClassIndex\}` : dialog\}/);
});

test("associated meetings expose exact-id Class navigation without Link or Unlink", async () => {
  const ui = await read("components/zoom-import.tsx");
  assert.match(ui, /Already used by BrightPath/);
  assert.match(ui, /openClassDetail\?\.\(String\(meeting\.classId\)\)/);
  assert.doesNotMatch(ui, /Link Existing Class|Link existing Class|Unlink/);
});

test("import-created Classes retain ordinary lifecycle and full V2 recovery architecture", async () => {
  const [page, recovery] = await Promise.all([read("app/page.tsx"), read("lib/recovery.ts")]);
  for (const action of ["edit_class", "remove_class", "restore_class", "permanent_delete_class"]) assert.match(page, new RegExp(action));
  for (const graph of ["classTeachers", "weeklySlots", "slotTeachers", "slotProviderMappings"]) assert.match(recovery, new RegExp(graph));
  assert.match(recovery, /RECOVERY_RETENTION_DAYS = 90/);
});
