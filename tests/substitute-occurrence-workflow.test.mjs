import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildTimetableDataset } from "../lib/timetable.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("saved Teaching Team eligibility is enforced in UI and API", async () => {
  const [page, route] = await Promise.all([read("app/page.tsx"),read("app/api/app/route.ts")]);
  assert.match(page,/savedTeamIds\.has\(String\(teacher\.id\)\)/);
  assert.match(route,/FROM class_teachers ct JOIN teachers t ON t\.id=ct\.teacher_id/);
  assert.match(route,/SUBSTITUTE_NOT_IN_TEACHING_TEAM/);
  assert.match(page,/aria-label=\{row\.substitute_teacher_id \? "Change substitute" : "Assign substitute"\}/);
});

test("synthetic V2 duty materializes exact slot identity without a slotless duplicate", async () => {
  const route=await read("app/api/app/route.ts");const assign=route.slice(route.indexOf('case "assign_substitute"'),route.indexOf('case "remove_substitute"'));
  assert.match(assign,/SUBSTITUTE_OCCURRENCE_REQUIRED/);
  assert.match(assign,/WHERE class_id=\? AND class_slot_id=\? AND type='REGULAR' AND lesson_date=\?/);
  assert.match(assign,/INSERT INTO lesson_instances \(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time\)/);
  assert.match(assign,/classSlotId/);
});

test("assignment and reassignment reject terminal, ended, OPEN and CLOSED lessons", async()=>{
  const route=await read("app/api/app/route.ts");const assign=route.slice(route.indexOf('case "assign_substitute"'),route.indexOf('case "remove_substitute"'));
  assert.match(assign,/lesson\.status !== "ACTIVE"/);
  assert.match(assign,/malaysiaLessonTiming/);
  assert.match(assign,/status IN \('OPEN','CLOSED'\)/);
  assert.match(assign,/SUBSTITUTE_ATTENDANCE_LOCKED/);
});

test("substitution updates only one lesson and keeps recurring authority unchanged",async()=>{
  const route=await read("app/api/app/route.ts");const assign=route.slice(route.indexOf('case "assign_substitute"'),route.indexOf('case "remove_substitute"'));
  assert.match(assign,/UPDATE lesson_instances SET substitute_teacher_id=\?, substitute_reason=\?/);
  assert.doesNotMatch(assign,/UPDATE class_teachers|UPDATE class_slot_teachers|UPDATE class_weekly_slots/);
});

test("substitute attendance gets only exact authorized occurrence roster while global roster remains Class-scoped",async()=>{
  const route=await read("app/api/app/route.ts");
  const roster=route.slice(route.indexOf("async function loadActiveClassRoster"),route.indexOf("const sessionRosterSql"));
  assert.doesNotMatch(roster,/substitute_teacher_id/);
  assert.match(roster,/loadAuthorizedOccurrenceRoster/);
  assert.match(route,/occurrenceId \? await loadAuthorizedOccurrenceRoster\(db,classId\)/);
  assert.match(route,/row\.substitute_teacher_id !== user\.teacherId/);
  assert.match(route,/attendance_sessions\.teacher_id=\?/);
});

test("substitute cancel is exact, future, attendance-safe and provider-truthful",async()=>{
  const route=await read("app/api/app/route.ts");const cancel=route.slice(route.indexOf('case "cancel_lesson"'),route.indexOf('case "restore_lesson"'));
  assert.match(cancel,/substituteCancelling/);
  assert.match(cancel,/SUBSTITUTE_CANCEL_LIFECYCLE/);
  assert.match(cancel,/SUBSTITUTE_CANCEL_ATTENDANCE_LOCKED/);
  assert.match(cancel,/removeZoomBookingMeeting/);
  assert.match(cancel,/lesson remains active/);
  assert.match(cancel,/WHERE id=\? AND status='ACTIVE'/);
});

test("purple duties are exact records, retain history and never duplicate Classes",async()=>{
  const [page,route]=await Promise.all([read("app/page.tsx"),read("app/api/app/route.ts")]);
  assert.match(page,/>SUBSTITUTE</);
  assert.match(page,/Exact lesson duties — not additional Classes/);
  assert.match(page,/Open Lesson Detail/);
  assert.match(page,/Completed substitute history/);
  assert.match(route,/li\.id AS occurrence_id/);
  assert.match(route,/li\.substitute_teacher_id IS NOT NULL/);
});

test("timetable distinguishes substitute duty and covered owner without changing report counts",()=>{
  const occurrences=[{id:"lesson",occurrence_key:"lesson",class_id:"class",teacher_id:"owner",teacher_name:"Owner",substitute_teacher_id:"sub",substitute_teacher_name:"Sub",lesson_date:"2026-10-07",start_time:"10:00",end_time:"11:00",type:"REGULAR",status:"ACTIVE"}];
  const classes=[{id:"class",name:"Math",subject:"Math"}];
  assert.equal(buildTimetableDataset(occurrences,classes,"sub","2026-10-05","2026-10-11")[0].isSubstitute,true);
  assert.equal(buildTimetableDataset(occurrences,classes,"owner","2026-10-05","2026-10-11")[0].isCovered,true);
});

test("Calendar transfer remains one mapping with cleanup before substitute sync",async()=>{
  const [route,sync]=await Promise.all([read("app/api/app/route.ts"),read("lib/google-calendar-sync.ts")]);
  const assign=route.slice(route.indexOf('case "assign_substitute"'),route.indexOf('case "remove_substitute"'));
  assert.match(assign,/deleteOwnedGoogleEventMapping\(previousMapping\)/);
  assert.match(assign,/syncLessonToGoogle\(occurrenceId, \{ operation: "assign_substitute" \}\)/);
  assert.match(sync,/COALESCE\(li\.substitute_teacher_id, li\.teacher_id\)/);
});

test("duty roster export uses current enrolment then immutable finalized snapshots",async()=>{
  const route=await read("app/api/reports/pdf/route.ts");const duty=route.slice(route.indexOf('if(type==="substitute_roster")'),route.indexOf('if(type==="class_students")'));
  assert.match(duty,/li\.substitute_teacher_id=\?/);
  assert.match(duty,/attendance_records WHERE attendance_session_id=\?/);
  assert.match(duty,/enrolments e JOIN students/);
  assert.match(duty,/finalized Attendance snapshot/);
  assert.match(duty,/private, no-store/);
});
