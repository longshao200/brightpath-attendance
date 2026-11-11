// Phase 3B-2 coordinated integration suite (LOCAL ONLY, mocks only).
//
// The UNCHANGED legacy Worker and the Shared API Worker (through the Teacher/Admin portal
// Service Bindings) each run against their own identical PostgreSQL fixture AND their own
// identical, deterministic Zoom / Google / Resend mock (tests/provider-mocks.mjs) and local
// R2 bucket. One ordered scenario covering the provider-integrated flows runs on both sides;
// normalized HTTP responses AND the provider call logs must be identical, and absolute
// business invariants are asserted on the API side (no duplicate meetings, exact account +
// meeting reuse, Teacher View Google denial, token refresh, local R2 backup, portal URLs).
//
// A mock PASS proves source-level behavioural equivalence with the legacy Worker; it is NOT
// evidence of real Zoom / Google / Resend / Cloudflare behaviour.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, comparable } from "./compare.mjs";
import { apiRoot, CLASS_ONE_TIMES, HOSTS, IDS, mytDate, PERSONAS, postgresAvailable, requester, startPostgres, startTopology } from "./harness.mjs";
import { createProviderMocks, MOCK_ENV, seededImportMeeting } from "./provider-mocks.mjs";

const today = mytDate();
const tomorrow = mytDate(1);
const tomorrowWeekday = new Date(`${tomorrow}T00:00:00Z`).getUTCDay();
const IMPORT = seededImportMeeting({ weekday: tomorrowWeekday, startDate: tomorrow });
const IMPORTED_CLASS = "5b2a0d6e-0000-4000-8000-00000000c001";
const ZOOM2_CLASS = "5b2a0d6e-0000-4000-8000-00000000c002";
const IMPORTED_SLOT = "5b2a0d6e-0000-4000-8000-00000000a001";
const ZOOM2_SLOT = "5b2a0d6e-0000-4000-8000-00000000a002";
const BOOKING_EXTRA = "5b2a0d6e-0000-4000-8000-00000000b001";
const BOOKING_REPLACEMENT = "5b2a0d6e-0000-4000-8000-00000000b002";
const VARIANT = { name: "api-portal-urls", hosts: { teacher: "teacher-urls.portal.invalid", admin: "admin-urls.portal.invalid" },
  bindings: { TEACHER_PORTAL_BASE_URL: "https://teacher-portal.example.invalid", ADMIN_PORTAL_BASE_URL: "https://admin-portal.example.invalid", PUBLIC_QR_BASE_URL: "https://qr.example.invalid" } };

const ADMIN_SIDE = new Set(["admin", "viewAsOne", "viewAsTwo"]);
const GOOGLE_EVENT = /brightpath[a-v0-9]{8,}/g;
const ZOOM_TOKEN = /mock-zoom-token-(ZOOM_ACCOUNT_[12])-\d+/g;
const normalizeCall = (key) => key.replace(GOOGLE_EVENT, "brightpath<event>").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>").replace(ZOOM_TOKEN, "mock-zoom-token-$1");
// remainingMs is a live countdown (like *_ms timings), so its value is timing-dependent.
const deepNormalize = (value) => JSON.parse(JSON.stringify(comparable(value)).replace(GOOGLE_EVENT, "brightpath<event>").replace(/"remainingMs":\d+/g, '"remainingMs":"<ms>"').replace(/(=)1\d{12}(; Path=)/g, "$1<epoch-ms>$2"));

const app = (persona, action, fields = {}) => ({ persona, method: "POST", path: "/api/app", action, body: typeof fields === "function" ? (ctx) => ({ action, ...fields(ctx) }) : { action, ...fields } });
const zoomSchedule = (persona, fields) => ({ persona, method: "POST", path: "/api/zoom-schedule", body: typeof fields === "function" ? (ctx) => fields(ctx) : fields });
const get = (persona, path) => ({ persona, method: "GET", path });
const slot = (id, providerAccountKey, startDate, startTime, endTime) => ({ id, startDate, startTime, endTime, platformType: "ZOOM", providerAccountKey, teacherIds: [IDS.teacherOne], assignmentMode: "FIXED", status: "ACTIVE" });
const importedClass = (mutationId, extra = {}) => ({ mutationId, name: "Integration Imported Class", subject: "Zoom", startDate: tomorrow, calendarSyncEnabled: false,
  weeklySlots: [slot(IMPORTED_SLOT, "ZOOM_ACCOUNT_1", tomorrow, "10:00", "11:00")], importSource: { providerAccountKey: "ZOOM_ACCOUNT_1", meetingId: String(IMPORT.id), hostId: IMPORT.host_id }, ...extra });

// Exact lesson lookup on that side's own database: { id, date, slot } (ids differ per side by design).
const lesson = (ctx, classId, type, offset = 0, extra = "") => {
  const [id = "", date = "", slotId = ""] = ctx.q(`SELECT id, lesson_date, COALESCE(class_slot_id,'') FROM lesson_instances WHERE class_id='${classId}' AND type='${type}' AND status='ACTIVE' ${extra} ORDER BY lesson_date, id OFFSET ${offset} LIMIT 1`).split("|");
  return { id, date, slot: slotId };
};
const link = (persona, classId, offset, id) => ({ id, ...zoomSchedule(persona, (ctx) => { const l = lesson(ctx, classId, "REGULAR", offset); return { action: "meeting_link", classId, occurrenceId: l.id, classSlotId: l.slot, lessonDate: l.date, type: "REGULAR" }; }) });
const ZOOM_GET_MEETING = /^GET api\.zoom\.us\/v2\/meetings\/\d+$/;
// Google flows use the Account 2 Weekly-Slot Class (Teacher One), whose future Regular lessons are materialized.
const calendarLesson = (ctx) => lesson(ctx, ZOOM2_CLASS, "REGULAR", 0, `AND lesson_date>'${today}'`);

// Ordered scenario. Steps run on the legacy side, then the API side, each with its own
// database and mock; `inject` queues ONE provider failure that the step must consume.
const STEPS = [
  // ---- Zoom: hosts and import listing from both mocked accounts
  { id: "zoom-hosts:admin", ...get("admin", "/api/zoom-hosts") },
  { id: "zoom-import:list:admin", ...get("admin", "/api/zoom-import") },
  { id: "zoom-import:list:teacherOne", ...get("teacherOne", "/api/zoom-import") },
  // ---- Zoom Import: exact account + meeting identity reused, never re-created
  { id: "import:wrong-account", ...app("admin", "add_class", { ...importedClass("5b2a0d6e-0000-4000-8000-00000000c0ff"), weeklySlots: [slot("5b2a0d6e-0000-4000-8000-00000000a0ff", "ZOOM_ACCOUNT_2", tomorrow, "10:00", "11:00")], importSource: { providerAccountKey: "ZOOM_ACCOUNT_2", meetingId: String(IMPORT.id) } }) },
  { id: "import:class", ...app("admin", "add_class", importedClass(IMPORTED_CLASS)) },
  { id: "import:retry-same-mutation", ...app("admin", "add_class", importedClass(IMPORTED_CLASS)) },
  { id: "import:duplicate-meeting", ...app("admin", "add_class", { ...importedClass("5b2a0d6e-0000-4000-8000-00000000c003"), name: "Integration Duplicate Import", weeklySlots: [slot("5b2a0d6e-0000-4000-8000-00000000a003", "ZOOM_ACCOUNT_1", tomorrow, "10:00", "11:00")] }) },
  { id: "import:teacherTwo-denied", ...app("teacherTwo", "add_class", { ...importedClass("5b2a0d6e-0000-4000-8000-00000000c004"), weeklySlots: [{ ...slot("5b2a0d6e-0000-4000-8000-00000000a004", "ZOOM_ACCOUNT_1", tomorrow, "10:00", "11:00"), teacherIds: [IDS.teacherTwo] }] }) },
  // ---- New Zoom Class on Account 2: exactly one meeting created on Account 2
  // Google Calendar sync is ON for this Class: creation also creates one Google event per future lesson (deferred).
  { id: "zoom2:create-class", ...app("admin", "add_class", { mutationId: ZOOM2_CLASS, name: "Integration Account Two Class", subject: "Zoom", startDate: tomorrow, calendarSyncEnabled: true, weeklySlots: [slot(ZOOM2_SLOT, "ZOOM_ACCOUNT_2", tomorrow, "14:00", "15:00")] }), settle: true },
  { id: "zoom2:retry-same-mutation", ...app("admin", "add_class", { mutationId: ZOOM2_CLASS, name: "Integration Account Two Class", subject: "Zoom", startDate: tomorrow, calendarSyncEnabled: true, weeklySlots: [slot(ZOOM2_SLOT, "ZOOM_ACCOUNT_2", tomorrow, "14:00", "15:00")] }), settle: true },
  { id: "zoom2:sync-saved", ...app("admin", "sync_saved_class_zoom", { classId: ZOOM2_CLASS, changedZoomSlotIds: [] }) },
  { id: "zoom2:retry-setup", ...app("admin", "retry_zoom_class_setup", { classId: ZOOM2_CLASS }) },
  { id: "zoom2:reconcile", ...app("admin", "reconcile_zoom_class_provider", { classId: ZOOM2_CLASS }) },
  // ---- Provider error on reconcile: Zoom 500; the association is retained and nothing is created
  { id: "zoom2:reconcile-provider-error", inject: { match: ZOOM_GET_MEETING, status: 500, body: { code: 500, message: "mock failure" } }, ...app("admin", "reconcile_zoom_class_provider", { classId: ZOOM2_CLASS }) },
  { id: "zoom2:reconcile-after-error", ...app("admin", "reconcile_zoom_class_provider", { classId: ZOOM2_CLASS }) },
  // ---- Zoom Schedule board, meeting links (exact occurrence) and the Substitute rule
  { id: "zoom-schedule:board:admin", ...get("admin", `/api/zoom-schedule?weekStart=${today}`) },
  { id: "zoom-schedule:board:teacherOne", ...get("teacherOne", `/api/zoom-schedule?weekStart=${today}`) },
  link("teacherOne", IMPORTED_CLASS, 0, "meeting-link:teacherOne"),
  link("teacherTwo", IMPORTED_CLASS, 0, "meeting-link:teacherTwo-denied"),
  { id: "substitute:qr-download:before-assignment", ...get("teacherTwo", `/api/qr-download?classId=${IMPORTED_CLASS}`) },
  { ...link("teacherTwo", IMPORTED_CLASS, 3, "substitute:meeting-link:exact-occurrence"),
    // Seed one exact Substitute occurrence (no API action assigns Substitutes) and give Teacher Two
    // Zoom Schedule access, so only the occurrence-specific Substitute rule decides access.
    before: (ctx) => ctx.q(`UPDATE teachers SET zoom_scheduling_enabled=1 WHERE id='${IDS.teacherTwo}'; UPDATE lesson_instances SET substitute_teacher_id='${IDS.teacherTwo}', substitute_reason='Integration Substitute' WHERE id='${lesson(ctx, IMPORTED_CLASS, "REGULAR", 3).id}'`) },
  link("teacherTwo", IMPORTED_CLASS, 4, "substitute:meeting-link:sibling-denied"),
  { id: "substitute:qr-download:exact-occurrence", ...get("teacherTwo", `/api/qr-download?classId=${IMPORTED_CLASS}`) },
  { id: "substitute:app-get:teacherTwo", ...get("teacherTwo", "/api/app"), after: (ctx) => ctx.q(`UPDATE teachers SET zoom_scheduling_enabled=0 WHERE id='${IDS.teacherTwo}'`) },
  // ---- Extra (request -> approve creates exactly one meeting) on non-Zoom Class One, with a
  //      provider failure during verification: the created meeting is removed, the booking stays
  //      recoverable, and the retry creates exactly one live meeting.
  { id: "extra:submit:teacherOne", ...zoomSchedule("teacherOne", { action: "submit", bookingId: BOOKING_EXTRA, classId: IDS.classOne, teacherId: IDS.teacherOne, type: "EXTRA", lessonDate: mytDate(2), startTime: "18:00", endTime: "19:00", providerAccountKey: "ZOOM_ACCOUNT_2", calendarSyncEnabled: false }) },
  { id: "extra:approve:teacherOne-denied", ...zoomSchedule("teacherOne", { action: "approve", bookingId: BOOKING_EXTRA, providerAccountKey: "ZOOM_ACCOUNT_2" }) },
  { id: "extra:approve:provider-error", inject: { match: ZOOM_GET_MEETING, status: 500, body: { code: 500, message: "mock failure" } }, ...zoomSchedule("admin", { action: "approve", bookingId: BOOKING_EXTRA, providerAccountKey: "ZOOM_ACCOUNT_2" }) },
  { id: "extra:approve:retry", ...zoomSchedule("admin", { action: "approve", bookingId: BOOKING_EXTRA, providerAccountKey: "ZOOM_ACCOUNT_2" }) },
  { id: "extra:approve:again", ...zoomSchedule("admin", { action: "approve", bookingId: BOOKING_EXTRA, providerAccountKey: "ZOOM_ACCOUNT_2" }) },
  { id: "extra:booking-status:admin", ...zoomSchedule("admin", { action: "booking_status", bookingId: BOOKING_EXTRA }) },
  // ---- Zoom Regular -> Zoom Replacement on the imported meeting (exact occurrence, no new meeting), then remove it
  { id: "replacement:submit:admin", ...zoomSchedule("admin", (ctx) => ({ action: "submit", bookingId: BOOKING_REPLACEMENT, classId: IMPORTED_CLASS, teacherId: IDS.teacherOne, type: "REPLACEMENT", lessonDate: mytDate(3), startTime: "16:00", endTime: "17:00", providerAccountKey: "ZOOM_ACCOUNT_1", originalLessonId: lesson(ctx, IMPORTED_CLASS, "REGULAR", 0).id, calendarSyncEnabled: false })) },
  { id: "replacement:remove", ...app("admin", "cancel_lesson", (ctx) => { const l = lesson(ctx, IMPORTED_CLASS, "REPLACEMENT", 0); return { classId: IMPORTED_CLASS, occurrenceId: l.id, lessonDate: l.date }; }) },
  // ---- Cancel / Restore of one exact imported Regular occurrence (second week)
  { id: "regular:cancel", ...app("admin", "cancel_lesson", (ctx) => { const l = lesson(ctx, IMPORTED_CLASS, "REGULAR", 1); return { classId: IMPORTED_CLASS, occurrenceId: l.id, lessonDate: l.date }; }) },
  { id: "regular:restore", ...app("admin", "restore_lesson", (ctx) => ({ classId: IMPORTED_CLASS, occurrenceId: ctx.q(`SELECT id FROM lesson_instances WHERE class_id='${IMPORTED_CLASS}' AND type='REGULAR' AND status='CANCELLED' ORDER BY lesson_date LIMIT 1`) })) },
  // ---- Google Calendar: OAuth state, callback, token storage, sync, refresh, ownership, Teacher View
  { id: "google:get:teacherOne", ...get("teacherOne", "/api/google-calendar") },
  { id: "google:get:viewAsOne-denied", ...get("viewAsOne", "/api/google-calendar") },
  { id: "google:connect:viewAsOne-denied", ...get("viewAsOne", "/api/google-calendar/connect") },
  { id: "google:connect:teacherOne", ...get("teacherOne", "/api/google-calendar/connect") },
  { id: "google:callback:foreign-session", ...get("teacherTwo", "/api/google-calendar/callback?code=mock-auth-code&state=STATE"), state: true },
  { id: "google:callback:teacherOne", ...get("teacherOne", "/api/google-calendar/callback?code=mock-auth-code&state=STATE"), state: true, settle: true },
  { id: "google:callback:replay", ...get("teacherOne", "/api/google-calendar/callback?code=mock-auth-code&state=STATE"), state: true },
  { id: "google:get:connected", ...get("teacherOne", "/api/google-calendar") },
  { id: "google:sync-lesson", ...app("teacherOne", "set_lesson_calendar_sync", (ctx) => ({ classId: ZOOM2_CLASS, occurrenceId: calendarLesson(ctx).id, enabled: true })), settle: true },
  { id: "google:retry-after-expiry", before: (ctx) => ctx.q(`UPDATE teacher_calendar_connections SET token_expires_at='2000-01-01T00:00:00.000Z' WHERE teacher_id='${IDS.teacherOne}'`),
    ...app("teacherOne", "retry_calendar_sync", (ctx) => ({ classId: ZOOM2_CLASS, occurrenceId: calendarLesson(ctx).id })), settle: true },
  { id: "google:provider-error", inject: { match: /^PATCH www\.googleapis\.com\/calendar\/v3\//, status: 500, body: { error: { code: 500, errors: [{ reason: "backendError" }] } } },
    ...app("teacherOne", "retry_calendar_sync", (ctx) => ({ classId: ZOOM2_CLASS, occurrenceId: calendarLesson(ctx).id })), settle: true },
  { id: "google:retry-after-error", ...app("teacherOne", "retry_calendar_sync", (ctx) => ({ classId: ZOOM2_CLASS, occurrenceId: calendarLesson(ctx).id })), settle: true },
  { id: "google:cancel-lesson", ...app("teacherOne", "cancel_lesson", (ctx) => { const l = calendarLesson(ctx); return { classId: ZOOM2_CLASS, occurrenceId: l.id, lessonDate: l.date }; }), settle: true },
  { id: "google:disconnect:viewAsOne-denied", method: "POST", persona: "viewAsOne", path: "/api/google-calendar/disconnect", body: {} },
  { id: "google:disconnect:teacherOne", method: "POST", persona: "teacherOne", path: "/api/google-calendar/disconnect", body: {}, settle: true },
  { id: "google:get:disconnected", ...get("teacherOne", "/api/google-calendar") },
  // ---- Email (Resend mock): password reset, account recovery, Teacher access
  { id: "email:forgot-password:teacher", method: "POST", persona: "signedOut", path: "/api/auth/forgot-password", body: { email: "teacher.one@example.invalid" }, settle: true },
  { id: "email:forgot-password:admin", method: "POST", persona: "signedOut", path: "/api/auth/forgot-password", body: { email: "fx-admin@example.invalid" }, portal: "admin", settle: true },
  { id: "email:account-recovery:admin", method: "POST", persona: "signedOut", path: "/api/auth/account-recovery", body: { action: "request", purpose: "PASSWORD_RESET", email: "fx-admin@example.invalid" }, portal: "admin", settle: true },
  { id: "email:resend-activation", ...app("admin", "resend_activation_email", { teacherId: IDS.teacherTwo }), settle: true },
  // ---- R2 (local Miniflare bucket): manual recovery point + listing; Teacher View refused
  { id: "r2:create:viewAsOne-denied", method: "POST", persona: "viewAsOne", path: "/api/system-recovery", body: { action: "create" } },
  { id: "r2:create:admin", method: "POST", persona: "admin", path: "/api/system-recovery", body: { action: "create" } },
  { id: "r2:list:admin", ...get("admin", "/api/system-recovery") },
  // ---- Public QR: start a QR session, public lookup by the issued token, QR download listing
  { id: "qr:start", ...app("teacherOne", "start_session", { classId: IDS.classOne, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" }) },
  { id: "qr:public-get", method: "GET", persona: "signedOut", path: (ctx) => `/api/qr?token=${encodeURIComponent(new URL(ctx.raw["qr:start"]?.qrUrl ?? "https://x.invalid/").searchParams.get("token") ?? "")}` },
  { id: "qr:download", method: "GET", persona: "teacherOne", path: `/api/qr-download?classId=${IDS.classOne}` },
];

// Second compared segment (runs AFTER the Cron test has finalized Class One's QR session):
// a SUCCESS path for every /api/app action the golden suite reaches only through denial or
// validation, so success and denial are both evidenced per action.
const NEW_TEACHER_EMAIL = "integration.new.teacher@example.invalid";
const newTeacher = (ctx) => ctx.q(`SELECT id FROM teachers WHERE email='${NEW_TEACHER_EMAIL}'`);
const DISPOSABLE_CLASS = "5b2a0d6e-0000-4000-8000-00000000c005";
const DISPOSABLE_SLOT = "5b2a0d6e-0000-4000-8000-00000000a005";
const OPERATION = "5b2a0d6e-0000-4000-8000-0000000000e1";
const BULK_OPERATION = "5b2a0d6e-0000-4000-8000-0000000000e4";
const extraToday = (ctx) => lesson(ctx, IDS.classTwo, "EXTRA", 0, `AND lesson_date='${today}'`);
const openSession = (ctx) => ctx.q(`SELECT id FROM attendance_sessions WHERE class_id='${IDS.classTwo}' AND status='OPEN' LIMIT 1`);
const editBody = (ctx, l, classId, operationId, startTime, endTime) => {
  const [lessonDate, start, end, status, updatedAt] = ctx.q(`SELECT lesson_date, start_time, end_time, status, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM lesson_instances WHERE id='${l.id}'`).split("|");
  return { classId, occurrenceId: l.id, operationId, expected: { lesson_date: lessonDate, start_time: start, end_time: end, status, updated_at: updatedAt }, lessonDate, startTime, endTime };
};
const ACTION_STEPS = [
  // Teacher lifecycle on a NEW pending Teacher (Main Admin only)
  { id: "action:add_teacher", ...app("admin", "add_teacher", { englishName: "Integration New Teacher", email: NEW_TEACHER_EMAIL }), settle: true },
  { id: "action:copy_activation_link", ...app("admin", "copy_activation_link", (ctx) => ({ teacherId: newTeacher(ctx) })) },
  { id: "action:remove_teacher", ...app("admin", "remove_teacher", (ctx) => ({ teacherId: newTeacher(ctx), confirmed: true })) },
  { id: "action:restore_teacher", ...app("admin", "restore_teacher", (ctx) => ({ teacherId: newTeacher(ctx) })) },
  { id: "action:delete_teacher", ...app("admin", "delete_teacher", (ctx) => ({ teacherId: newTeacher(ctx), confirmed: true })) },
  { id: "action:preview_permanent_delete_teacher", ...app("admin", "preview_permanent_delete_teacher", (ctx) => ({ teacherId: newTeacher(ctx) })) },
  { id: "action:permanent_delete_teacher", ...app("admin", "permanent_delete_teacher", (ctx) => ({ teacherId: newTeacher(ctx), confirmed: true, previewToken: ctx.raw["action:preview_permanent_delete_teacher"]?.preview?.previewToken ?? "" })) },
  // Class lifecycle on a disposable non-Zoom Class: Archive/Restore are distinct from Permanent Remove
  { id: "action:add_class:disposable", ...app("admin", "add_class", { mutationId: DISPOSABLE_CLASS, name: "Integration Disposable Class", subject: "Art", startDate: mytDate(14), calendarSyncEnabled: false,
    weeklySlots: [{ id: DISPOSABLE_SLOT, startDate: mytDate(14), startTime: "08:00", endTime: "09:00", platformType: "OTHER", platformOtherName: "Room 1", teacherIds: [IDS.teacherTwo], assignmentMode: "FIXED", status: "ACTIVE" }] }) },
  { id: "action:remove_class", ...app("admin", "remove_class", { classId: DISPOSABLE_CLASS }) },
  { id: "action:restore_class", ...app("admin", "restore_class", { classId: DISPOSABLE_CLASS }) },
  { id: "action:remove_class:again", ...app("admin", "remove_class", { classId: DISPOSABLE_CLASS }) },
  { id: "action:permanent_delete_class", ...app("admin", "permanent_delete_class", { classId: DISPOSABLE_CLASS }) },
  { id: "action:edit_class", ...app("admin", "edit_class", { classId: IDS.classTwo, name: "Fixture Class Two Renamed", subject: "Science", startDate: "2026-11-03", startTime: "16:00", endTime: "17:00", platformType: "OTHER", platformOtherName: "Room 2", calendarSyncEnabled: false }) },
  // A non-Zoom Extra TODAY (own date) on Class Two, then its live attendance session lifecycle
  { id: "action:schedule_lesson", ...app("admin", "schedule_lesson", { classId: IDS.classTwo, teacherId: IDS.teacherTwo, type: "EXTRA", lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, allowSimilar: true, calendarSyncEnabled: false }) },
  { id: "action:start_session:extra", ...app("teacherTwo", "start_session", (ctx) => ({ classId: IDS.classTwo, occurrenceId: extraToday(ctx).id, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" })) },
  { id: "action:refresh_shared_sessions", ...app("teacherTwo", "refresh_shared_sessions", (ctx) => ({ sessionIds: [openSession(ctx)] })) },
  { id: "action:edit_session", ...app("teacherTwo", "edit_session", (ctx) => ({ sessionId: openSession(ctx), targetOccurrenceId: extraToday(ctx).id, targetClassId: IDS.classTwo, targetLessonDate: today })) },
  // Deactivate QR resets the open session's QR; a fresh session is then started and closed.
  { id: "action:deactivate_qr", ...app("teacherTwo", "deactivate_qr", (ctx) => ({ occurrenceId: extraToday(ctx).id, sessionId: openSession(ctx) })) },
  { id: "action:start_session:extra-again", ...app("teacherTwo", "start_session", (ctx) => ({ classId: IDS.classTwo, occurrenceId: extraToday(ctx).id, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" })) },
  { id: "action:close_session:extra", ...app("teacherTwo", "close_session", (ctx) => ({ sessionId: openSession(ctx), preserveSavedLessonNote: true })) },
  // Closed Attendance edit on the session the Cron finalized; no-op void on a Class with no open session
  { id: "action:edit_closed_attendance", ...app("teacherOne", "edit_closed_attendance", (ctx) => ({ sessionId: ctx.q(`SELECT id FROM attendance_sessions WHERE class_id='${IDS.classOne}' AND status='CLOSED' ORDER BY id LIMIT 1`), records: [], lessonNote: "Edited after automatic finalization" })) },
  { id: "action:void_empty_class_sessions", ...app("admin", "void_empty_class_sessions", { classId: IMPORTED_CLASS }) },
  // edit_scheduled_lesson: the occurrence-edit path exists only with ZOOM_LIFECYCLE_V3="true", which
  // neither the legacy nor the API Staging config sets; with it unset the action's only outcome is the
  // rule refusal MANUAL_REBOOKING_REQUIRED (cancel, then add a new schedule). Compared here as such.
  { id: "action:edit_scheduled_lesson", ...app("admin", "edit_scheduled_lesson", (ctx) => editBody(ctx, lesson(ctx, IDS.classOne, "EXTRA", 0), IDS.classOne, "5b2a0d6e-0000-4000-8000-0000000000e3", "19:00", "20:00")) },
  // Exact Weekly Slot occurrence beyond the materialized window (Account 1 imported slot, 10 weeks out),
  // and the cancellation-state read of the Replacement removed earlier in the scenario.
  { id: "action:ensure_regular_occurrence", ...app("teacherOne", "ensure_regular_occurrence", { classId: IMPORTED_CLASS, classSlotId: IMPORTED_SLOT, lessonDate: mytDate(71) }) },
  { id: "action:lesson_cancellation_state", ...app("admin", "lesson_cancellation_state", (ctx) => ({ classId: IMPORTED_CLASS, occurrenceId: ctx.q(`SELECT id FROM lesson_instances WHERE class_id='${IMPORTED_CLASS}' AND type='REPLACEMENT' ORDER BY lesson_date LIMIT 1`), bookingId: BOOKING_REPLACEMENT })) },
  // Student bulk operations and their status reads
  { id: "action:bulk_students", ...app("admin", "bulk_students", { mode: "archive", operationId: BULK_OPERATION, studentIds: [IDS.studentThree] }) },
  { id: "action:student_bulk_status", ...app("admin", "student_bulk_status", { mode: "archive", operationId: BULK_OPERATION, studentIds: [IDS.studentThree] }) },
  { id: "action:student_removal_status", ...app("admin", "student_removal_status", { operationId: OPERATION, studentIds: [IDS.studentThree], compact: true }) },
  { id: "action:student_removal_supersession_status", ...app("admin", "student_removal_supersession_status", { operationId: OPERATION, studentIds: [IDS.studentThree] }) },
];

describe("integration: provider-integrated flows, legacy Worker vs Shared API Worker (mocks only)", { skip: postgresAvailable() ? false : "BLOCKED: local PostgreSQL 16 server binaries unavailable" }, () => {
  let pg, topo, send;
  const mocks = { legacy: createProviderMocks("legacy", { seedMeetings: [IMPORT] }), api: createProviderMocks("api", { seedMeetings: [IMPORT] }) };
  const results = [];
  const db = { legacy: "fixture_legacy", api: "fixture_api" };
  before(async () => {
    pg = await startPostgres();
    try {
      topo = await startTopology(pg, { providers: mocks, r2: true, extraEnv: { ...MOCK_ENV, ENVIRONMENT: "staging" }, apiVariants: [VARIANT] });
    } catch (error) { pg.stop(); pg = null; throw error; }
    send = requester(topo.mf);
  });
  after(async () => {
    mkdirSync(join(apiRoot, ".runtime"), { recursive: true });
    writeFileSync(join(apiRoot, ".runtime", "integration-evidence.json"), JSON.stringify({ steps: results.length, mismatches: results.filter((r) => !r.equal).map((r) => r.id), calls: { legacy: mocks.legacy.calls, api: mocks.api.calls }, blocked: { legacy: mocks.legacy.blocked, api: mocks.api.blocked }, emails: { legacy: mocks.legacy.emails, api: mocks.api.emails }, results }, null, 2));
    await topo?.dispose(); pg?.stop();
  });

  // Background provider work (waitUntil) must finish before the next step on both sides.
  const settle = async (mock) => { let last = -1; for (let i = 0; i < 100 && last !== mock.calls.length; i += 1) { last = mock.calls.length; await new Promise((r) => setTimeout(r, 150)); } };

  // Runs an ordered step list on the legacy side then the API side (own database + own mock
  // each), recording normalized responses and provider call logs. Returns this run's mismatches.
  const ctx = { legacy: { raw: {}, state: null }, api: { raw: {}, state: null } };
  async function runSteps(steps) {
    const mismatches = [];
    for (const step of steps) {
      const side = {}, calls = {};
      for (const name of ["legacy", "api"]) {
        const sideCtx = { ...ctx[name], q: (sql) => pg.query(db[name], sql) };
        if (step.before) step.before(sideCtx);
        if (step.inject) mocks[name].failNext(step.inject.match, step.inject.status, step.inject.body);
        const host = name === "legacy" ? HOSTS.legacy : step.portal === "admin" || ADMIN_SIDE.has(step.persona) ? HOSTS.admin : HOSTS.teacher;
        let path = typeof step.path === "function" ? step.path(sideCtx) : step.path;
        if (step.state) path = path.replace("STATE", encodeURIComponent(ctx[name].state ?? ""));
        const body = typeof step.body === "function" ? step.body(sideCtx) : step.body;
        const before = mocks[name].calls.length;
        const response = await send(host, path, { method: step.method, cookies: PERSONAS[step.persona], headers: step.method !== "GET" ? { "content-type": "application/json" } : {}, body });
        side[name] = await capture(response);
        if (step.after) step.after(sideCtx);
        if (step.settle) await settle(mocks[name]);
        calls[name] = mocks[name].calls.slice(before).map((c) => `${c.status} ${normalizeCall(c.key)}`).sort();
        // An injected failure that no request consumed would silently leak into a later step.
        if (step.inject) assert.equal(mocks[name].pendingFailures(), 0, `${step.id} (${name}): injected provider failure was not exercised`);
        if (side[name].raw && typeof side[name].raw === "object") ctx[name].raw[step.id] = side[name].raw;
        const location = side[name].location ?? "";
        if (step.id === "google:connect:teacherOne" && location) ctx[name].state = new URL(location).searchParams.get("state");
      }
      const equalBody = JSON.stringify(deepNormalize(side.legacy)) === JSON.stringify(deepNormalize(side.api));
      const equalCalls = JSON.stringify(calls.legacy) === JSON.stringify(calls.api);
      const record = { id: step.id, action: step.body && typeof step.body === "object" ? step.body.action : step.action, equal: equalBody && equalCalls, apiStatus: side.api.status, apiRaw: side.api.raw, apiLocation: side.api.location, legacy: deepNormalize(side.legacy), ...(equalBody ? {} : { api: deepNormalize(side.api) }), calls: calls.legacy, ...(equalCalls ? {} : { apiCalls: calls.api }) };
      results.push(record);
      if (!record.equal) mismatches.push({ id: record.id, legacy: record.legacy, api: record.api, calls: record.calls, apiCalls: record.apiCalls });
    }
    return mismatches;
  }

  test("identical scenario yields identical normalized responses AND identical provider call logs", async () => {
    assert.deepEqual(await runSteps(STEPS), []);
  });

  // Absolute checks read the API side's RAW response (the comparison view masks fields named `code`).
  const result = (id) => { const r = results.find((x) => x.id === id); assert.ok(r, `step ${id} ran`); return { status: r.apiStatus, body: r.apiRaw, location: r.apiLocation }; };
  const stepCalls = (id) => results.find((x) => x.id === id)?.calls ?? [];
  const creates = (id) => stepCalls(id).filter((c) => / POST api\.zoom\.us\/v2\/users\/[^/]+\/meetings$/.test(c));

  test("Zoom Import reuses the exact account + meeting ID and never creates a duplicate meeting", () => {
    assert.equal(result("import:class").status, 201, JSON.stringify(result("import:class").body));
    assert.equal(result("import:retry-same-mutation").status, 200);
    assert.equal(result("import:retry-same-mutation").body.retried, true);
    assert.equal(result("import:duplicate-meeting").status, 409);
    assert.equal(result("import:duplicate-meeting").body.code, "ZOOM_MEETING_ALREADY_USED");
    assert.equal(result("import:teacherTwo-denied").status, 403);
    assert.equal(result("import:wrong-account").status, 400, "Account 2 cannot see Account 1's meeting (Zoom 404/3001)");
    assert.deepEqual(stepCalls("import:wrong-account"), [`404 GET api.zoom.us/v2/meetings/${IMPORT.id}`]);
    for (const id of ["import:wrong-account", "import:class", "import:retry-same-mutation", "import:duplicate-meeting", "import:teacherTwo-denied"]) assert.deepEqual(creates(id), [], `${id}: no meeting create`);
    assert.equal(pg.query(db.api, `SELECT provider_account_key, zoom_meeting_id, disposition FROM zoom_class_mappings WHERE class_id='${IMPORTED_CLASS}'`), `ZOOM_ACCOUNT_1|${IMPORT.id}|LINKED`);
    assert.equal(pg.query(db.api, `SELECT count(*) FROM zoom_class_mappings WHERE zoom_meeting_id='${IMPORT.id}'`), "1");
  });

  test("a new Zoom Class creates exactly one meeting on its own account; retry, sync, reconcile and a provider error never duplicate", () => {
    assert.equal(result("zoom2:create-class").status, 201, JSON.stringify(result("zoom2:create-class").body));
    assert.deepEqual(creates("zoom2:create-class"), ["201 POST api.zoom.us/v2/users/mock-host-2a/meetings"], "created on Account 2's host");
    for (const id of ["zoom2:retry-same-mutation", "zoom2:sync-saved", "zoom2:retry-setup", "zoom2:reconcile", "zoom2:reconcile-provider-error", "zoom2:reconcile-after-error"]) assert.deepEqual(creates(id), [], `${id}: no duplicate meeting`);
    assert.equal(result("zoom2:reconcile-provider-error").status, 502);
    assert.equal(result("zoom2:reconcile-provider-error").body.zoomProviderStatus, "FAILED");
    assert.equal(result("zoom2:reconcile-after-error").body.zoomProviderStatus, "MATCHED", "association retained after the provider error");
    assert.equal(mocks.api.liveMeetings().filter((m) => m.topic?.startsWith("Integration Account Two Class")).length, 1);
    assert.equal(pg.query(db.api, `SELECT provider_account_key FROM zoom_class_mappings WHERE class_id='${ZOOM2_CLASS}' AND disposition='LINKED'`), "ZOOM_ACCOUNT_2");
  });

  test("Extra: Teacher requests, only the Main Admin approves; a verification failure leaves no orphan and the retry creates exactly one meeting", () => {
    assert.equal(result("extra:submit:teacherOne").status, 201, JSON.stringify(result("extra:submit:teacherOne").body));
    assert.equal(result("extra:submit:teacherOne").body.status, "PENDING");
    assert.deepEqual(creates("extra:submit:teacherOne"), [], "a request alone creates nothing");
    assert.equal(result("extra:approve:teacherOne-denied").status, 403);
    assert.equal(result("extra:approve:provider-error").status, 502);
    assert.equal(stepCalls("extra:approve:provider-error").filter((c) => c.startsWith("204 DELETE api.zoom.us/v2/meetings/")).length, 1, "the unverified new meeting is removed");
    assert.equal(result("extra:approve:retry").status, 200);
    assert.equal(result("extra:approve:retry").body.status, "BOOKED");
    assert.equal(result("extra:approve:retry").body.providerAccountKey, "ZOOM_ACCOUNT_2");
    assert.notEqual(result("extra:approve:again").status, 200, "a booked request cannot be approved twice");
    assert.deepEqual(creates("extra:approve:again"), []);
    const extraMeetings = mocks.api.liveMeetings().filter((m) => String(m.id) === String(result("extra:approve:retry").body.providerMeetingId));
    assert.equal(extraMeetings.length, 1, "exactly one live Extra meeting");
    assert.equal(pg.query(db.api, `SELECT type, lesson_date FROM lesson_instances WHERE id='${result("extra:approve:retry").body.lessonId}'`), `EXTRA|${mytDate(2)}`, "Extra has its own date");
  });

  test("Zoom Replacement PATCHes the exact source occurrence (no new meeting); remove, cancel and restore touch only that occurrence", () => {
    assert.equal(result("replacement:submit:admin").status, 201, JSON.stringify(result("replacement:submit:admin").body));
    assert.equal(result("replacement:submit:admin").body.providerMeetingId, String(IMPORT.id), "same imported meeting");
    for (const id of ["replacement:submit:admin", "replacement:remove", "regular:cancel", "regular:restore"]) assert.deepEqual(creates(id), [], `${id}: no new meeting`);
    assert.equal(stepCalls("replacement:submit:admin").filter((c) => c.startsWith(`204 PATCH api.zoom.us/v2/meetings/${IMPORT.id}?occurrence_id=`)).length, 1, "one exact occurrence PATCH");
    assert.equal(stepCalls("replacement:submit:admin").filter((c) => c.startsWith(`204 PATCH api.zoom.us/v2/meetings/${IMPORT.id}`) && !c.includes("occurrence_id=")).length, 0, "never a series PATCH");
    const replacement = pg.query(db.api, `SELECT r.replaces_lesson_id = s.id, r.status FROM lesson_instances r JOIN lesson_instances s ON s.class_id=r.class_id AND s.type='REGULAR' WHERE r.class_id='${IMPORTED_CLASS}' AND r.type='REPLACEMENT' ORDER BY s.lesson_date LIMIT 1`);
    assert.equal(replacement, "t|CANCELLED", "the Replacement references its exact Regular source and was removed");
    assert.equal(result("regular:cancel").status, 200); assert.equal(result("regular:cancel").body.status, "CANCELLED");
    assert.equal(result("regular:restore").status, 200); assert.equal(result("regular:restore").body.status, "ACTIVE");
    assert.equal(pg.query(db.api, `SELECT count(*) FROM lesson_instances WHERE class_id='${IMPORTED_CLASS}' AND type='REGULAR' AND status='CANCELLED'`), "0", "only the exact occurrence was affected, and it is restored");
    assert.equal(mocks.api.liveMeetings().filter((m) => m.id === IMPORT.id).length, 1, "imported meeting still exists");
  });

  test("Substitute access is occurrence-specific (QR download); Zoom Schedule meeting links stay Class-team scoped", () => {
    assert.equal(result("substitute:qr-download:before-assignment").status, 403, "not on the team, no Substitute duty yet");
    assert.equal(result("substitute:qr-download:exact-occurrence").status, 200, JSON.stringify(result("substitute:qr-download:exact-occurrence").body));
    const substituteId = pg.query(db.api, `SELECT id FROM lesson_instances WHERE substitute_teacher_id='${IDS.teacherTwo}'`);
    const listed = result("substitute:qr-download:exact-occurrence").body.occurrences.map((o) => o.id);
    assert.ok(listed.every((id) => id === substituteId), `only the exact Substitute occurrence is offered: ${JSON.stringify(listed)}`);
    // Observation (unchanged, identical in both Workers): canAccessZoomClass ignores the occurrence,
    // so a Substitute who is not on the Class team gets no Zoom Schedule meeting link.
    assert.equal(result("substitute:meeting-link:exact-occurrence").status, 404);
    assert.equal(result("substitute:meeting-link:sibling-denied").status, 404);
    assert.equal(result("meeting-link:teacherOne").body.meetingUrl, `https://mock.zoom.us/j/${IMPORT.id}`);
  });

  test("Google Calendar: session-bound single-use OAuth state, token storage + refresh, event create/update/delete, failures, Teacher View denied", () => {
    assert.equal(result("google:get:viewAsOne-denied").status, 403);
    assert.equal(result("google:connect:viewAsOne-denied").status, 403);
    assert.equal(result("google:disconnect:viewAsOne-denied").status, 403);
    assert.equal(result("google:connect:teacherOne").status, 302);
    assert.match(result("google:connect:teacherOne").location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
    assert.match(result("google:connect:teacherOne").location, /redirect_uri=https%3A%2F%2Flegacy\.invalid%2Fapi%2Fgoogle-calendar%2Fcallback/, "callback URI is the configured legacy one");
    assert.match(result("google:callback:foreign-session").location, /calendar=invalid_state/);
    assert.deepEqual(stepCalls("google:callback:foreign-session"), [], "no token exchange for a foreign session");
    assert.match(result("google:callback:teacherOne").location, /calendar=connected/);
    assert.match(result("google:callback:replay").location, /calendar=invalid_state/, "state is single-use");
    assert.ok(stepCalls("google:callback:teacherOne").includes("200 POST oauth2.googleapis.com/token"));
    assert.ok(stepCalls("zoom2:create-class").some((c) => c.startsWith("200 POST www.googleapis.com/calendar/v3/calendars/primary/events")), "events created for the new Class");
    assert.ok(stepCalls("google:callback:teacherOne").some((c) => c.includes("/events")), "reconnect resyncs future lessons to the new calendar");
    assert.ok(stepCalls("google:retry-after-expiry").includes("200 POST oauth2.googleapis.com/token"), "expired access token refreshed");
    assert.equal(result("google:retry-after-expiry").body.calendarSync, "SYNCED");
    assert.equal(result("google:provider-error").body.calendarSync, "FAILED");
    assert.equal(result("google:retry-after-error").body.calendarSync, "SYNCED");
    assert.ok(stepCalls("google:cancel-lesson").some((c) => c.startsWith("204 DELETE www.googleapis.com/calendar/v3/")), "cancel deletes the owned event");
    assert.ok(stepCalls("google:disconnect:teacherOne").includes("200 POST oauth2.googleapis.com/revoke"));
    assert.equal(pg.query(db.api, `SELECT count(*) FROM teacher_calendar_connections WHERE teacher_id='${IDS.teacherOne}'`), "0");
  });

  test("Email: every Resend call is mocked; with portal variables unset, links keep the legacy APP_BASE_URL", () => {
    assert.equal(mocks.api.emails.length, 4);
    assert.equal(mocks.api.emails.length, mocks.legacy.emails.length);
    for (const email of mocks.api.emails) {
      const links = `${email.html ?? ""} ${email.text ?? ""}`.match(/https:\/\/[^\s"'<>]+/g) ?? [];
      assert.ok(links.length > 0, email.subject);
      for (const link of links) assert.ok(link.startsWith(`${MOCK_ENV.APP_BASE_URL}/`), link);
    }
  });

  test("R2: the manual recovery point is written to the local SYSTEM_BACKUPS bucket only; Teacher View refused", async () => {
    assert.equal(result("r2:create:viewAsOne-denied").status, 403);
    assert.equal(result("r2:create:admin").status, 201, JSON.stringify(result("r2:create:admin").body));
    assert.equal(result("r2:create:admin").body.status, "HEALTHY");
    const listed = await (await topo.mf.getR2Bucket("SYSTEM_BACKUPS", "api")).list();
    assert.ok(listed.objects.length >= 1, "backup object present in the local API bucket");
    assert.equal(result("r2:list:admin").body.latest.id, result("r2:create:admin").body.id);
  });

  test("Public QR: the issued token works on the public route; links keep the request origin when PUBLIC_QR_BASE_URL is unset", () => {
    assert.equal(result("qr:start").status, 201);
    assert.match(result("qr:start").body.qrUrl, /^https:\/\/teacher\.portal\.invalid\/qr\?token=/);
    assert.equal(result("qr:public-get").status, 200);
    assert.ok(result("qr:public-get").body.students.length >= 1);
  });

  test("no request left the machine: every outbound call hit a mock, nothing else was attempted", () => {
    assert.deepEqual(mocks.api.blocked, []);
    assert.deepEqual(mocks.legacy.blocked, []);
  });

  test("Cron handover readiness: the API's scheduled() finalizes due QR attendance exactly like the legacy Cron owner", async () => {
    // The API Worker's deploy config declares NO Cron trigger (single owner = legacy Worker).
    // This proves only that its scheduled() is behaviourally ready if ownership is moved later.
    // Make the open QR session due the way the legacy Cron sees it: its QR credential expired.
    const due = `UPDATE lesson_qr_credentials SET qr_expires_at = now() - INTERVAL '10 minutes' WHERE lesson_instance_id IN (SELECT lesson_instance_id FROM attendance_sessions WHERE class_id='${IDS.classOne}' AND status='OPEN')`;
    const state = (database) => pg.query(database, `SELECT status FROM attendance_sessions WHERE class_id='${IDS.classOne}' ORDER BY id`);
    for (const database of [db.legacy, db.api]) { pg.query(database, due); assert.equal(state(database), "OPEN"); }
    const run = async (worker) => (await topo.mf.getWorker(worker)).scheduled({ cron: "* * * * *", scheduledTime: new Date() });
    const [legacyRun, apiRun] = [await run("legacy"), await run("api")];
    assert.equal(legacyRun.outcome, "ok"); assert.equal(apiRun.outcome, "ok");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && (state(db.legacy) === "OPEN" || state(db.api) === "OPEN")) await new Promise((r) => setTimeout(r, 100));
    assert.notEqual(state(db.legacy), "OPEN", "legacy Cron owner finalized");
    assert.equal(state(db.api), state(db.legacy), "API scheduled() reached the same final state");
    assert.deepEqual(mocks.api.blocked, []);
  });

  test("action success paths: every remaining /api/app action runs identically on both Workers", async () => {
    assert.deepEqual(await runSteps(ACTION_STEPS), []);
  });

  test("portal URL model: with variables set, Teacher/Admin/QR links use their portal bases (API variant only)", async () => {
    // The scenario already sent resets to these accounts; age them past the existing 30-second resend cooldown.
    pg.query(db.api, "UPDATE password_reset_tokens SET created_at = created_at - INTERVAL '1 hour'");
    const before = mocks.api.emails.length;
    const teacher = await send(VARIANT.hosts.teacher, "/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: { email: "teacher.one@example.invalid" } });
    const admin = await send(VARIANT.hosts.admin, "/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: { email: "fx-admin@example.invalid" } });
    assert.equal(teacher.status, 200); assert.equal(admin.status, 200);
    await settle(mocks.api);
    pg.query(db.api, "UPDATE password_reset_tokens SET created_at = created_at - INTERVAL '1 hour'");
    const recovery = await send(VARIANT.hosts.admin, "/api/auth/account-recovery", { method: "POST", headers: { "content-type": "application/json" }, body: { action: "request", purpose: "PASSWORD_RESET", email: "fx-admin@example.invalid" } });
    assert.equal(recovery.status, 200);
    await settle(mocks.api);
    const links = mocks.api.emails.slice(before).map((email) => (`${email.html ?? ""} ${email.text ?? ""}`.match(/https:\/\/[^\s"'<>]+/) ?? [""])[0]);
    assert.ok(links.some((link) => link.startsWith(VARIANT.bindings.TEACHER_PORTAL_BASE_URL)), JSON.stringify(links));
    assert.ok(links.some((link) => link.startsWith(`${VARIANT.bindings.ADMIN_PORTAL_BASE_URL}/reset-password`)), JSON.stringify(links));
    assert.ok(links.some((link) => link.startsWith(`${VARIANT.bindings.ADMIN_PORTAL_BASE_URL}/account-recovery`)), `Main Admin account recovery -> Admin portal: ${JSON.stringify(links)}`);
    assert.ok(links.some((link) => link.startsWith(`${VARIANT.bindings.TEACHER_PORTAL_BASE_URL}/reset-password`)), JSON.stringify(links));
    assert.equal(links.filter((link) => link.startsWith(MOCK_ENV.APP_BASE_URL)).length, 0, "no legacy base when portals are configured");
    // Teacher activation link (copied by the Main Admin) and Teacher password-reset link use the Teacher portal.
    pg.query(db.api, "INSERT INTO teachers (id, english_name, email, status) VALUES ('fx-teacher-pending-urls', 'Fixture Pending Urls', 'pending.urls@example.invalid', 'PENDING_ACTIVATION')");
    const copied = await send(VARIANT.hosts.admin, "/api/app", { method: "POST", cookies: PERSONAS.admin, headers: { "content-type": "application/json" }, body: { action: "copy_activation_link", teacherId: "fx-teacher-pending-urls" } });
    assert.ok(JSON.stringify(await copied.json()).includes(`${VARIANT.bindings.TEACHER_PORTAL_BASE_URL}/`), "activation link on the Teacher portal");
    const reset = await send(VARIANT.hosts.admin, "/api/app", { method: "POST", cookies: PERSONAS.admin, headers: { "content-type": "application/json" }, body: { action: "reset_teacher_password", teacherId: IDS.teacherOne } });
    assert.match((await reset.json()).passwordResetUrl ?? "", new RegExp(`^${VARIANT.bindings.TEACHER_PORTAL_BASE_URL.replace(/\./g, "\\.")}/reset-teacher\\?token=`));
    // Public QR link: a fresh QR session on the variant uses PUBLIC_QR_BASE_URL.
    await send(VARIANT.hosts.teacher, "/api/app", { method: "POST", cookies: PERSONAS.teacherOne, headers: { "content-type": "application/json" }, body: { action: "close_session", sessionId: pg.query(db.api, `SELECT id FROM attendance_sessions WHERE class_id='${IDS.classOne}' AND status='OPEN' LIMIT 1`), preserveSavedLessonNote: true } });
    const started = await send(VARIANT.hosts.teacher, "/api/app", { method: "POST", cookies: PERSONAS.teacherOne, headers: { "content-type": "application/json" }, body: { action: "start_session", classId: IDS.classOne, lessonDate: today, startTime: CLASS_ONE_TIMES.start, endTime: CLASS_ONE_TIMES.end, attendanceMode: "QR" } });
    const body = await started.json();
    assert.ok([200, 201].includes(started.status), `start_session on the variant: ${started.status} ${JSON.stringify(body)}`);
    assert.ok(String(body.qrUrl ?? "").startsWith(`${VARIANT.bindings.PUBLIC_QR_BASE_URL}/qr?token=`), JSON.stringify(body.qrUrl));
  });
});
