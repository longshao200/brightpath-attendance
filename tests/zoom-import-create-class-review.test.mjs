import { appRouteSource, homePageSource } from './support/app-source.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import { importReviewReturn, constructZoomClassPrefill, forwardZoomImportReview, queueZoomClassReview, zoomMeetingClassPrefill } from "../lib/zoom-import-prefill.mjs";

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
  const page = await homePageSource();
  assert.match(page, /function RecordDialog/);
  assert.match(page, /classPrefill\?\.weeklySlots/);
  assert.match(page, /TeacherPicker/);
  assert.match(page, /WeeklyScheduleEditor/);
  assert.match(page, /Add another weekly time/);
  assert.match(page, /setClassSlots/);
  assert.match(page, /submit\(\{ \.\.\.values,[\s\S]*weeklySlots: savedSlots,[\s\S]*importSource/);
  assert.doesNotMatch(await read("components/zoom-import.tsx"), /method: "POST"|action: "add_class"/);
});

test("normal add_class validates account ownership, maps existing meeting, and skips duplicate creation", async () => {
  const [route, sync] = await Promise.all([appRouteSource(), read("lib/zoom-class-sync.ts")]);
  const add = route.slice(route.indexOf('case "add_class"'), route.indexOf('case "edit_class"'));
  assert.match(add, /weeklySlotInputs\(body\.weeklySlots\)/);
  assert.match(add, /importedProviderAccountKey/);
  assert.match(add, /ZOOM_MEETING_ALREADY_USED/);
  assert.match(add, /INSERT INTO zoom_class_mappings/);
  assert.match(add, /UPDATE class_slot_provider_mappings SET external_resource_id=\?,status='ACTIVE'/);
  assert.match(add, /const importingExistingZoomMeeting = usesImportedMeeting/);
  assert.match(add, /await db\.batch\(\[insertClass, \.\.\.relationshipWrites, \.\.\.importWrites\]\)/);
  assert.match(add, /const zoomSync = hasV2ZoomSlots\s*\?\s*await reconcileZoomClassSlots/);
  assert.match(add, /hasV2ZoomSlots[\s\S]*await reconcileZoomClassSlots/);
  assert.doesNotMatch(add, /zoomImportSource|rawImportSource/);
  assert.match(sync, /if \(current\?\.zoom_meeting_id\)[\s\S]*await getZoomMeeting[\s\S]*await updateZoomMeeting/);
  assert.ok(sync.indexOf("if (current?.zoom_meeting_id") < sync.indexOf("const created = await createZoomMeeting", sync.indexOf("reconcileZoomClassSlots")));
});

test("import retry identity is stable across independently opened draft slots", () => {
  const first = constructZoomClassPrefill(meeting(), () => "slot-a");
  const retry = zoomMeetingClassPrefill(meeting(), () => "slot-b");
  assert.equal(first.mutationId, retry.mutationId);
});

test("Create BrightPath Class button forwards one multi-slot draft into normal review", async () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const vite = await createServer({ root, configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false }, resolve: { alias: { "@": root } } });
  try {
    const { createZoomImportClickHandler, ZoomImportCreateClassButton } = await vite.ssrLoadModule("/components/zoom-import.tsx");
    const ui = await read("components/zoom-import.tsx");
    assert.match(ui, /<ZoomImportCreateClassButton onClick=\{createZoomImportClickHandler\(meeting, review\)\}\/\>/);
    const preview = { ...meeting(), disposition: "UNLINKED", supported: true };
    let forwarded;
    const events = [];
    const reviewClick = createZoomImportClickHandler(preview, (meetings) => {
      forwardZoomImportReview(meetings, {
        closePanel: () => events.push("closed"),
        clearSelection: () => events.push("cleared"),
        openCreateClass: (drafts) => { forwarded = drafts; events.push("forwarded"); },
      }, (() => { let slot = 0; return () => `slot-${++slot}`; })());
    });

    assert.match(renderToString(createElement(ZoomImportCreateClassButton, { onClick: reviewClick })), /Create BrightPath Class/);
    reviewClick();
    assert.deepEqual(events, ["closed", "cleared", "forwarded"]);
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].weeklySlots.length, 2);
    assert.deepEqual(forwarded[0].weeklySlots.map((slot) => slot.providerAccountKey), ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_1"]);
    assert.equal(forwarded[0].importSource.meetingId, "2152");

    let queue, index = 4, dialog = "zoom";
    assert.equal(queueZoomClassReview(forwarded, {
      setQueue: (drafts) => { queue = drafts; },
      resetIndex: () => { index = 0; },
      openClassDialog: () => { dialog = "class"; },
    }), true);
    assert.equal(queue, forwarded);
    assert.equal(index, 0);
    assert.equal(dialog, "class");
  } finally {
    await vite.close();
  }
});

test("selected Zoom imports are reviewed in the normal Create Class editor", async () => {
  const [ui, page] = await Promise.all([read("components/zoom-import.tsx"), homePageSource()]);
  assert.match(ui, /selectedMeetings/);
  assert.match(ui, /function review\(meetings: Row\[\]\)/);
  assert.match(ui, /forwardZoomImportReview\(meetings/);
  assert.match(page, /function reviewZoomClasses\(drafts: ZoomClassPrefill\[\], resume:/);
  assert.match(page, /if \(id !== view && typeof window !== "undefined"\) window\.scrollTo\(\{ top: 0/);
  assert.match(page, /slot\.assignmentMode !== "TEAM" && .*<DraftTeachers ids=\{slot\.teacherIds\}/);
  assert.match(page, /if \(!saved && importClassQueue\.length\) resumeImport\.current\?\.\(importClassIndex\)/);
  const drafts = ["A", "B"].map(account => ({ importSource: { account, id: "42" } }));
  const key = source => source.account + source.id;
  const checked = ["A42", "B42"];
  assert.deepEqual(importReviewReturn(drafts, 0, checked, key).selection, checked);
  assert.deepEqual(importReviewReturn(drafts, 1, checked, key), { saved: new Set(["A42"]), selection: ["B42"] });
  const resume = ui.slice(ui.indexOf("(savedCount) => {"), ui.indexOf("const selectedMeetings"));
  assert.ok(resume.startsWith("(savedCount) => {"));
  assert.doesNotMatch(resume, /\bload(?:Account)?\(/);
  assert.match(ui, /panel\.scrollTo\(\{ top: restoreTop/);
  assert.match(page, /queueZoomClassReview\(drafts/);
  assert.match(page, /<ZoomSchedule[\s\S]*createClassFromZoom=\{reviewZoomClasses\}/);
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
  const [page, recovery] = await Promise.all([homePageSource(), read("lib/recovery.ts")]);
  for (const action of ["edit_class", "remove_class", "restore_class", "permanent_delete_class"]) assert.match(page, new RegExp(action));
  for (const graph of ["classTeachers", "weeklySlots", "slotTeachers", "slotProviderMappings"]) assert.match(recovery, new RegExp(graph));
  assert.match(recovery, /RECOVERY_RETENTION_DAYS = 90/);
});
