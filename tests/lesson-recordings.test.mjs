import { homePageSource } from './support/app-source.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  chooseRecordingCandidate, enqueueFinalizedZoomLessons, findLessonZoomMeeting, lessonWindow, matchLessonRecordings,
  nextRecordingCheckAt, processDueLessonRecordings, saveManualRecordingLink, validateRecordingUrl,
} from "../lib/lesson-recordings.ts";

// A D1-shaped async wrapper over node:sqlite, so the module runs against real SQL.
function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`CREATE TABLE classes(id TEXT PRIMARY KEY, platform_type TEXT, status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY, class_id TEXT, platform_type TEXT, platform_other_name TEXT, status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY, class_id TEXT, class_slot_id TEXT, type TEXT, status TEXT DEFAULT 'ACTIVE', platform_type TEXT, platform_other_name TEXT, lesson_date TEXT, start_time TEXT, end_time TEXT);
    CREATE TABLE attendance_sessions(id TEXT PRIMARY KEY, lesson_instance_id TEXT UNIQUE, class_id TEXT, status TEXT);
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY, approved_lesson_id TEXT, status TEXT, provider_account_key TEXT, provider_meeting_id TEXT);
    CREATE TABLE class_slot_provider_mappings(slot_id TEXT, provider TEXT, status TEXT, provider_account_key TEXT, external_resource_id TEXT);
    CREATE TABLE zoom_class_mappings(class_id TEXT, class_slot_id TEXT, provider_account_key TEXT, zoom_meeting_id TEXT, disposition TEXT);`);
  raw.exec(readFileSync(new URL("../drizzle/0037_lesson_recordings.sql", import.meta.url), "utf8"));
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => raw.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...values) }),
    run: async () => raw.prepare(sql).run(...values),
  });
  return { raw, db: { prepare: sql => statement(sql) } };
}

const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const recording = (uuid, date, time, extra = {}) => ({ uuid, startTime: new Date(at(date, time)).toISOString(), durationMinutes: 55, shareUrl: `https://zoom.us/rec/share/${uuid}`, ...extra });

function seedZoomLesson(raw, { lesson = "L1", session = "S1", date = "2026-12-21", start = "10:00", end = "11:00", account = "ZOOM_ACCOUNT_1", meeting = "81234567890" } = {}) {
  raw.exec(`INSERT OR IGNORE INTO classes(id,platform_type) VALUES ('C1','ZOOM')`);
  raw.prepare("INSERT INTO lesson_instances(id,class_id,type,lesson_date,start_time,end_time) VALUES (?,?,?,?,?,?)").run(lesson, "C1", "EXTRA", date, start, end);
  raw.prepare("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status) VALUES (?,?,?,'CLOSED')").run(session, lesson, "C1");
  raw.prepare("INSERT INTO zoom_booking_requests(id,approved_lesson_id,status,provider_account_key,provider_meeting_id) VALUES (?,?,'BOOKED',?,?)").run(`B-${lesson}`, lesson, account, meeting);
}

function fakeZoom(recordings, { instances, error } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      resolveMeeting: lesson => findLessonZoomMeeting({ prepare: lesson.__db }, lesson),
      listInstances: async meeting => { calls.push(["instances", meeting.meetingId]); if (error) throw error; return instances ?? recordings.map(r => ({ uuid: r.uuid, startTime: r.startTime })); },
      getRecording: async (_meeting, id) => { calls.push(["recording", id]); return recordings.find(r => r.uuid === id) ?? null; },
      classifyError: e => e?.kind ?? "RETRY",
    },
  };
}

test("lesson window is Malaysia time and handles lessons that cross midnight", () => {
  const w = lessonWindow("2026-12-21", "10:00", "11:30");
  assert.equal(new Date(w.startMs).toISOString(), "2026-12-21T02:00:00.000Z");
  assert.equal((w.endMs - w.startMs) / 60000, 90);
  const late = lessonWindow("2026-12-21", "23:30", "00:30");
  assert.equal((late.endMs - late.startMs) / 60000, 60);
  assert.equal(lessonWindow("21/12/2026", "10:00", "11:00"), null);
});

test("checks run at 15m, 30m, 1h, 2h and 3h after the lesson, then stop", () => {
  const w = lessonWindow("2026-12-21", "10:00", "11:00");
  const offsets = [0, 1, 2, 3, 4].map(n => (Date.parse(nextRecordingCheckAt(w, n, 0)) - w.endMs) / 60000);
  assert.deepEqual(offsets, [15, 30, 60, 120, 180]);
  assert.equal(nextRecordingCheckAt(w, 5, 0), null);
  // A late first check is never scheduled in the past.
  const now = w.endMs + 120 * 60000;
  assert.equal(nextRecordingCheckAt(w, 0, now), new Date(now).toISOString());
});

test("only https recording links are accepted, never meeting join links", () => {
  assert.equal(validateRecordingUrl("https://drive.google.com/file/d/abc/view").ok, true);
  assert.equal(validateRecordingUrl("https://zoom.us/rec/share/abc").ok, true);
  for (const bad of ["", "drive.google.com/x", "http://drive.google.com/x", "javascript:alert(1)",
    "https://us02web.zoom.us/j/81234567890", "https://meet.google.com/abc-defg-hij", "https://teams.microsoft.com/l/meetup-join/19%3a"]) {
    assert.equal(validateRecordingUrl(bad).ok, false, bad);
  }
});

test("recordings inside the lesson window match; a contested time needs a person to choose", () => {
  const w = lessonWindow("2026-12-21", "10:00", "11:00");
  const own = recording("a", "2026-12-21", "09:52");
  const restart = recording("b", "2026-12-21", "10:31");
  const otherDay = recording("c", "2026-12-14", "10:00");
  const ready = matchLessonRecordings(w, [restart, own, otherDay], []);
  assert.equal(ready.status, "READY");
  assert.deepEqual(ready.links.map(l => l.url), [own.shareUrl, restart.shareUrl]);
  assert.equal(matchLessonRecordings(w, [otherDay], []).status, "WAIT");
  assert.equal(matchLessonRecordings(w, [recording("d", "2026-12-21", "09:40")], []).status, "WAIT");
  const contested = matchLessonRecordings(w, [own], [lessonWindow("2026-12-21", "09:00", "10:00")]);
  assert.equal(contested.status, "REVIEW");
  assert.equal(contested.candidates[0].uuid, "a");
});

test("a finalized Zoom lesson is queued once, then gets its recording from the exact meeting", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw);
  raw.exec(`INSERT INTO classes(id,platform_type) VALUES ('C2','GOOGLE_MEET');
    INSERT INTO lesson_instances(id,class_id,type,lesson_date,start_time,end_time) VALUES ('L9','C2','REGULAR','2026-12-21','10:00','11:00');
    INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,status) VALUES ('S9','L9','C2','CLOSED');`);
  const now = at("2026-12-21", "11:20");
  assert.equal(await enqueueFinalizedZoomLessons(db, now), 1);
  assert.equal(await enqueueFinalizedZoomLessons(db, now), 0);
  assert.equal(raw.prepare("SELECT COUNT(*) n FROM lesson_recordings WHERE lesson_instance_id='L9'").get().n, 0);

  const zoom = fakeZoom([recording("u1", "2026-12-21", "09:58")]);
  zoom.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  const outcomes = await processDueLessonRecordings(db, zoom.deps, now);
  assert.deepEqual(outcomes, [{ lessonId: "L1", status: "READY" }]);
  const row = raw.prepare("SELECT * FROM lesson_recordings WHERE lesson_instance_id='L1'").get();
  assert.equal(row.status, "READY");
  assert.equal(row.provider_account_key, "ZOOM_ACCOUNT_1");
  assert.equal(row.zoom_meeting_id, "81234567890");
  assert.equal(JSON.parse(row.links_json)[0].url, "https://zoom.us/rec/share/u1");
  assert.deepEqual(zoom.calls[0], ["instances", "81234567890"]);
});

test("no recording yet waits for the next check, and gives up after the last one", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw);
  let now = at("2026-12-21", "11:20");
  await enqueueFinalizedZoomLessons(db, now);
  const zoom = fakeZoom([], { instances: [] });
  zoom.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  for (let n = 0; n < 5; n++) {
    await processDueLessonRecordings(db, zoom.deps, now);
    const row = raw.prepare("SELECT status,next_check_at,attempts FROM lesson_recordings").get();
    assert.equal(row.attempts, n + 1);
    if (n < 4) { assert.equal(row.status, "PENDING"); now = Date.parse(row.next_check_at); }
    else { assert.equal(row.status, "NOT_FOUND"); assert.equal(row.next_check_at, null); }
  }
});

test("a pasted link always wins over a later Zoom check", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw);
  const now = at("2026-12-21", "11:20");
  await enqueueFinalizedZoomLessons(db, now);
  await saveManualRecordingLink(db, { lessonId: "L1", sessionId: "S1", url: "https://drive.google.com/x", userId: "u", nowMs: now });
  const zoom = fakeZoom([recording("u1", "2026-12-21", "10:00")]);
  zoom.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  assert.deepEqual(await processDueLessonRecordings(db, zoom.deps, now + 3600000), []);
  const row = raw.prepare("SELECT status,links_json FROM lesson_recordings").get();
  assert.equal(row.status, "MANUAL");
  assert.equal(JSON.parse(row.links_json)[0].url, "https://drive.google.com/x");
  assert.equal(zoom.calls.length, 0);
  // Removing the pasted link leaves the lesson as "no recording"; the row is never deleted.
  await saveManualRecordingLink(db, { lessonId: "L1", sessionId: "S1", url: null, userId: "u", nowMs: now });
  assert.equal(raw.prepare("SELECT status FROM lesson_recordings").get().status, "NOT_FOUND");
});

test("a link pasted while still waiting for Zoom stops the checks", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw);
  const now = at("2026-12-21", "11:20");
  await enqueueFinalizedZoomLessons(db, now);
  assert.equal(raw.prepare("SELECT status FROM lesson_recordings").get().status, "PENDING");
  await saveManualRecordingLink(db, { lessonId: "L1", sessionId: "S1", url: "https://drive.google.com/y", userId: "u", nowMs: now });
  const zoom = fakeZoom([recording("u1", "2026-12-21", "10:00")]);
  zoom.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  for (const hours of [1, 2, 3]) assert.deepEqual(await processDueLessonRecordings(db, zoom.deps, now + hours * 3600000), []);
  assert.equal(zoom.calls.length, 0);
  assert.equal(raw.prepare("SELECT status FROM lesson_recordings").get().status, "MANUAL");
});

test("History asks for a link once Zoom stops checking, and allows one while waiting", async () => {
  const page = homePageSource();
  const cell = page.slice(page.indexOf("function RecordingCell"), page.indexOf("function RecordingLinkDialog"));
  assert.match(cell, /status === "PENDING"[\s\S]*?Waiting for Zoom[\s\S]*?Add link/);
  assert.match(cell, /status === "NOT_FOUND"[\s\S]*?Please attach link/);
});

test("another lesson on the same meeting at a nearby time sends both recordings to review", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw, { lesson: "L1", session: "S1", start: "10:00", end: "11:00" });
  seedZoomLesson(raw, { lesson: "L2", session: "S2", start: "11:00", end: "12:00" });
  const now = at("2026-12-21", "12:30");
  await enqueueFinalizedZoomLessons(db, now);
  const recs = [recording("first", "2026-12-21", "10:01"), recording("second", "2026-12-21", "10:55")];
  const zoom = fakeZoom(recs);
  zoom.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  const outcomes = await processDueLessonRecordings(db, zoom.deps, now);
  assert.deepEqual(outcomes.map(o => o.status), ["REVIEW", "REVIEW"]);
  assert.equal(await chooseRecordingCandidate(db, { lessonId: "L1", uuid: "nope", userId: "u", nowMs: now }), false);
  assert.equal(await chooseRecordingCandidate(db, { lessonId: "L1", uuid: "first", userId: "u", nowMs: now }), true);
  const row = raw.prepare("SELECT status,links_json FROM lesson_recordings WHERE lesson_instance_id='L1'").get();
  assert.equal(row.status, "READY");
  assert.equal(JSON.parse(row.links_json)[0].url, "https://zoom.us/rec/share/first");
});

test("missing Zoom access is retried and kept apart from Zoom being down", async () => {
  const { raw, db } = database();
  seedZoomLesson(raw);
  const now = at("2026-12-21", "11:20");
  await enqueueFinalizedZoomLessons(db, now);
  const denied = fakeZoom([], { error: { kind: "NO_ACCESS" } });
  denied.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  await processDueLessonRecordings(db, denied.deps, now);
  let row = raw.prepare("SELECT status,last_error,next_check_at FROM lesson_recordings").get();
  assert.equal(row.status, "NO_ACCESS");
  assert.equal(row.last_error, "no_access");
  assert.ok(row.next_check_at);
  const down = fakeZoom([], { error: { kind: "RETRY" } });
  down.deps.resolveMeeting = lesson => findLessonZoomMeeting(db, lesson);
  await processDueLessonRecordings(db, down.deps, Date.parse(row.next_check_at));
  row = raw.prepare("SELECT status,last_error FROM lesson_recordings").get();
  assert.equal(row.status, "PENDING");
  assert.equal(row.last_error, "zoom_unavailable");
});

test("a Weekly Slot lesson uses that slot's own Zoom meeting, not another slot's", async () => {
  const { raw, db } = database();
  raw.exec(`INSERT INTO classes(id,platform_type) VALUES ('C1','ZOOM');
    INSERT INTO class_weekly_slots(id,class_id,platform_type) VALUES ('W1','C1','ZOOM'),('W2','C1','ZOOM');
    INSERT INTO class_slot_provider_mappings VALUES ('W1','ZOOM','ACTIVE','ZOOM_ACCOUNT_3','81111111111'),('W2','ZOOM','ACTIVE','ZOOM_ACCOUNT_4','82222222222');
    INSERT INTO zoom_class_mappings VALUES ('C1','W1','ZOOM_ACCOUNT_3','81111111111','LINKED'),('C1','W2','ZOOM_ACCOUNT_4','82222222222','LINKED');`);
  const meeting = await findLessonZoomMeeting(db, { id: "L1", class_id: "C1", class_slot_id: "W2", type: "REGULAR" });
  assert.deepEqual(meeting, { account: "ZOOM_ACCOUNT_4", meetingId: "82222222222" });
  // A restored meeting replaces the old one.
  const restored = await findLessonZoomMeeting(db, { id: "L1", class_id: "C1", class_slot_id: "W2", type: "REGULAR" },
    async rows => rows.map(r => ({ ...r, zoom_restore_state: "VERIFIED", provider_account_key: "ZOOM_ACCOUNT_4", zoom_meeting_id: "83333333333" })));
  assert.deepEqual(restored, { account: "ZOOM_ACCOUNT_4", meetingId: "83333333333" });
  assert.equal(await findLessonZoomMeeting(db, { id: "L1", class_id: "C1", class_slot_id: "W9", type: "REGULAR" }), null);
});

test("migrations exist for both databases with locked-down Postgres access", () => {
  const pg = readFileSync(new URL("../drizzle-postgres/0043_lesson_recordings.sql", import.meta.url), "utf8");
  assert.match(pg, /CREATE TABLE IF NOT EXISTS brightpath\.lesson_recordings/);
  assert.match(pg, /ENABLE ROW LEVEL SECURITY/);
  assert.match(pg, /REVOKE ALL ON brightpath\.lesson_recordings FROM anon, authenticated/);
  for (const journal of ["../drizzle/meta/_journal.json", "../drizzle-postgres/meta/_journal.json"]) {
    const tags = JSON.parse(readFileSync(new URL(journal, import.meta.url), "utf8")).entries.map(e => e.tag);
    assert.ok(tags.some(t => t.endsWith("_lesson_recordings")), journal);
  }
});
