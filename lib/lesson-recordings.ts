import { lessonPlatformTypeSql } from "./lesson-platform.mjs";
import { isZoomProviderAccountKey } from "./zoom-provider-accounts.mjs";
import { zoomSeriesReferenceSql } from "./zoom-slot-reference.mjs";

// Recording links for finalized lessons.
// Zoom lessons: after Finalize, BrightPath looks for the cloud recording of the
// exact meeting the lesson used and attaches its share link. Google Meet, Teams
// and Other lessons: the teacher pastes the recording link by hand.
// Finalizing attendance never waits for any of this, and a link pasted by hand
// is never replaced by a later Zoom check.

type Row = Record<string, unknown>;
type Statement = {
  bind(...values: unknown[]): Statement;
  first<T = Row>(): Promise<T | null>;
  all<T = Row>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};
export type RecordingDb = { prepare(sql: string): Statement };

export type RecordingStatus = "PENDING" | "READY" | "REVIEW" | "NOT_FOUND" | "NO_ACCESS" | "MANUAL";
export type RecordingLink = { label: string; url: string; startTime?: string };
export type RecordingCandidate = { uuid: string; startTime: string; durationMinutes: number; url: string };
export type PastInstance = { uuid: string; startTime: string };
export type MeetingRecording = { uuid: string; startTime: string; durationMinutes: number; shareUrl: string };
export type ZoomMeetingRef = { account: string; meetingId: string };
export type Window = { startMs: number; endMs: number };

/** Minutes after the scheduled end of the lesson when Zoom is checked again.
 * After the last check (3 hours) the lesson asks for a pasted link instead. */
export const RECORDING_CHECK_OFFSETS_MIN = [15, 30, 60, 120, 180] as const;
/** A Zoom meeting may start this many minutes before the lesson and still belong to it. */
export const RECORDING_EARLY_START_MIN = 15;
/** Finalized Zoom lessons older than this many days are not looked up automatically. */
export const RECORDING_LOOKBACK_DAYS = 3;
const ACTIVE_CHECK_STATUSES = "('PENDING','NO_ACCESS')";

const MINUTE = 60_000;

/** Lesson date and times are Malaysia time (UTC+8, no daylight saving). */
export function lessonWindow(lessonDate: unknown, startTime: unknown, endTime: unknown): Window | null {
  const date = String(lessonDate ?? "");
  const start = String(startTime ?? "").slice(0, 5);
  const end = String(endTime ?? "").slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return null;
  const startMs = Date.parse(`${date}T${start}:00+08:00`);
  let endMs = Date.parse(`${date}T${end}:00+08:00`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (endMs <= startMs) endMs += 24 * 60 * MINUTE;
  return { startMs, endMs };
}

/** When to check next, given how many checks are already done. Null means give up. */
export function nextRecordingCheckAt(window: Window, attemptsDone: number, nowMs: number): string | null {
  const offset = RECORDING_CHECK_OFFSETS_MIN[attemptsDone];
  if (offset === undefined) return null;
  return new Date(Math.max(window.endMs + offset * MINUTE, nowMs)).toISOString();
}

const JOIN_LINK_PATTERNS: { host: RegExp; path: RegExp }[] = [
  { host: /(^|\.)zoom\.(us|com)$/i, path: /^\/(j|s|w|wc|my)\//i },
  { host: /(^|\.)zoomgov\.com$/i, path: /^\/(j|s|w|wc|my)\//i },
  { host: /^meet\.google\.com$/i, path: /^\// },
  { host: /^teams\.microsoft\.com$/i, path: /^\/l\/meetup-join\//i },
  { host: /^teams\.live\.com$/i, path: /^\/meet\//i },
];

/** A recording share link must be https and must not be a meeting join link. */
export function validateRecordingUrl(input: unknown): { ok: true; url: string } | { ok: false; error: string } {
  const text = String(input ?? "").trim();
  if (!text) return { ok: false, error: "Paste the recording link." };
  if (text.length > 2048) return { ok: false, error: "This link is too long." };
  let url: URL;
  try { url = new URL(text); } catch { return { ok: false, error: "Use a full https:// link." }; }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return { ok: false, error: "Use a full https:// link." };
  if (JOIN_LINK_PATTERNS.some(rule => rule.host.test(url.hostname) && rule.path.test(url.pathname))) {
    return { ok: false, error: "That is a meeting join link, not a recording." };
  }
  return { ok: true, url: url.toString() };
}

export type MatchResult =
  | { status: "READY"; links: RecordingLink[] }
  | { status: "REVIEW"; candidates: RecordingCandidate[] }
  | { status: "WAIT" };

/**
 * Decide which recordings belong to the lesson. A recording belongs to it when
 * its meeting started inside the lesson window. If another lesson that uses the
 * same meeting also claims that time, a person must choose (REVIEW). Several
 * recordings inside the window (the meeting dropped and restarted) are all kept.
 */
export function matchLessonRecordings(window: Window, recordings: MeetingRecording[], otherWindows: Window[]): MatchResult {
  const early = RECORDING_EARLY_START_MIN * MINUTE;
  const inside = (ms: number, w: Window) => ms >= w.startMs - early && ms <= w.endMs;
  const seen = new Set<string>();
  const mine = recordings
    .filter(r => r.shareUrl && !seen.has(r.uuid) && seen.add(r.uuid))
    .filter(r => inside(Date.parse(r.startTime), window))
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  if (!mine.length) return { status: "WAIT" };
  const contested = mine.some(r => otherWindows.some(w => inside(Date.parse(r.startTime), w)));
  if (contested) {
    return { status: "REVIEW", candidates: mine.map(r => ({ uuid: r.uuid, startTime: r.startTime, durationMinutes: r.durationMinutes, url: r.shareUrl })) };
  }
  return { status: "READY", links: mine.map((r, i) => ({ label: i ? `Zoom (${i + 1})` : "Zoom", url: r.shareUrl, startTime: r.startTime })) };
}

export function parseJsonList<T>(value: unknown): T[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch { return []; }
}

const malaysiaDate = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

/** Add a PENDING row for each recently finalized Zoom lesson that has none yet. */
export async function enqueueFinalizedZoomLessons(db: RecordingDb, nowMs: number, limit = 50) {
  const since = malaysiaDate(nowMs - RECORDING_LOOKBACK_DAYS * 24 * 60 * MINUTE);
  const rows = (await db.prepare(`SELECT s.id AS session_id, li.id AS lesson_id, li.lesson_date, li.start_time, li.end_time
    FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=li.class_id
    LEFT JOIN class_weekly_slots ws ON ws.id=li.class_slot_id AND ws.class_id=li.class_id
    WHERE s.status='CLOSED' AND li.lesson_date>=? AND ${lessonPlatformTypeSql()}='ZOOM'
      AND li.status NOT IN ('CANCELLED','REPLACED')
      AND NOT EXISTS (SELECT 1 FROM lesson_recordings lr WHERE lr.lesson_instance_id=li.id)
    ORDER BY li.lesson_date, li.start_time LIMIT ?`).bind(since, limit).all<Row>()).results;
  let added = 0;
  const now = new Date(nowMs).toISOString();
  for (const row of rows) {
    const window = lessonWindow(row.lesson_date, row.start_time, row.end_time);
    if (!window) continue;
    await db.prepare(`INSERT INTO lesson_recordings (lesson_instance_id,attendance_session_id,status,window_start,window_end,links_json,candidates_json,attempts,next_check_at,created_at,updated_at)
      VALUES (?,?,'PENDING',?,?,'[]','[]',0,?,?,?) ON CONFLICT(lesson_instance_id) DO NOTHING`)
      .bind(row.lesson_id, row.session_id, new Date(window.startMs).toISOString(), new Date(window.endMs).toISOString(),
        nextRecordingCheckAt(window, 0, nowMs), now, now).run();
    added++;
  }
  return added;
}

const validMeeting = (account: unknown, meetingId: unknown): ZoomMeetingRef | null =>
  isZoomProviderAccountKey(account) && /^\d{9,12}$/.test(String(meetingId ?? "")) ? { account: String(account), meetingId: String(meetingId) } : null;

/**
 * The Zoom meeting a lesson used: an approved booking (Extra or Replacement),
 * else the Weekly Slot or Class meeting. A lesson whose meeting was recreated
 * by Zoom Restore uses the restored meeting (from `project`).
 */
export async function findLessonZoomMeeting(db: RecordingDb, lesson: Row, project?: (rows: Row[]) => Promise<Row[]>): Promise<ZoomMeetingRef | null> {
  const booking = await db.prepare(`SELECT provider_account_key, provider_meeting_id FROM zoom_booking_requests
    WHERE approved_lesson_id=? AND status='BOOKED' AND provider_meeting_id IS NOT NULL LIMIT 1`).bind(lesson.id).first<Row>();
  let found = booking ? validMeeting(booking.provider_account_key, booking.provider_meeting_id) : null;
  if (!found && lesson.type === "REGULAR" && lesson.class_slot_id) {
    const slot = await db.prepare(`SELECT pm.provider_account_key, m.zoom_meeting_id
      FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id
      JOIN class_slot_provider_mappings pm ON pm.slot_id=ws.id AND pm.provider='ZOOM' AND pm.status='ACTIVE'
      JOIN zoom_class_mappings m ON m.class_id=c.id AND ((m.class_slot_id=ws.id AND pm.external_resource_id=m.zoom_meeting_id) OR ${zoomSeriesReferenceSql('pm.external_resource_id', 'm.zoom_meeting_id', 'ws.id')}) AND m.provider_account_key=pm.provider_account_key AND m.disposition='LINKED'
      WHERE ws.id=? AND ws.class_id=? AND ws.platform_type='ZOOM' LIMIT 1`).bind(lesson.class_slot_id, lesson.class_id).first<Row>();
    found = slot ? validMeeting(slot.provider_account_key, slot.zoom_meeting_id) : null;
  } else if (!found && lesson.type === "REGULAR") {
    const classMeeting = await db.prepare(`SELECT m.provider_account_key, m.zoom_meeting_id
      FROM classes c JOIN zoom_class_mappings m ON m.class_id=c.id AND m.class_slot_id IS NULL AND m.disposition='LINKED'
      WHERE c.id=? AND c.platform_type='ZOOM' LIMIT 1`).bind(lesson.class_id).first<Row>();
    found = classMeeting ? validMeeting(classMeeting.provider_account_key, classMeeting.zoom_meeting_id) : null;
  }
  if (project) {
    const [projected] = await project([{ ...lesson, provider_account_key: found?.account ?? null, zoom_meeting_id: found?.meetingId ?? null }]);
    if (projected?.zoom_restore_state) return validMeeting(projected.provider_account_key, projected.zoom_meeting_id);
  }
  return found;
}

/** Windows of other lessons that could have used the same Zoom meeting around this lesson. */
async function otherLessonWindows(db: RecordingDb, row: Row, meeting: ZoomMeetingRef): Promise<Window[]> {
  const dates = [String(row.lesson_date)];
  const sameClass = (await db.prepare(`SELECT li.lesson_date, li.start_time, li.end_time FROM lesson_instances li
    WHERE li.class_id=? AND li.lesson_date=? AND li.id<>? AND li.status NOT IN ('CANCELLED','REPLACED')`)
    .bind(row.class_id, dates[0], row.lesson_instance_id).all<Row>()).results;
  const sameMeeting = (await db.prepare(`SELECT li.lesson_date, li.start_time, li.end_time FROM zoom_booking_requests b
    JOIN lesson_instances li ON li.id=b.approved_lesson_id
    WHERE b.status='BOOKED' AND b.provider_account_key=? AND b.provider_meeting_id=? AND li.lesson_date=? AND li.id<>?
      AND li.status NOT IN ('CANCELLED','REPLACED')`)
    .bind(meeting.account, meeting.meetingId, dates[0], row.lesson_instance_id).all<Row>()).results;
  const queued = (await db.prepare(`SELECT window_start, window_end FROM lesson_recordings
    WHERE provider_account_key=? AND zoom_meeting_id=? AND lesson_instance_id<>? AND window_end>=? AND window_start<=?`)
    .bind(meeting.account, meeting.meetingId, row.lesson_instance_id, String(row.window_start), String(row.window_end)).all<Row>()).results;
  return [
    ...[...sameClass, ...sameMeeting].map(l => lessonWindow(l.lesson_date, l.start_time, l.end_time)).filter((w): w is Window => !!w),
    ...queued.map(q => ({ startMs: Date.parse(String(q.window_start)), endMs: Date.parse(String(q.window_end)) }))
      .filter(w => Number.isFinite(w.startMs) && Number.isFinite(w.endMs)),
  ];
}

export type ZoomErrorKind = "MISSING" | "NO_ACCESS" | "RETRY";
export type RecordingDeps = {
  resolveMeeting(lesson: Row): Promise<ZoomMeetingRef | null>;
  listInstances(meeting: ZoomMeetingRef): Promise<PastInstance[]>;
  /** The recording of one meeting instance (uuid), or of the latest instance when given the meeting ID. */
  getRecording(meeting: ZoomMeetingRef, uuidOrMeetingId: string): Promise<MeetingRecording | null>;
  classifyError(error: unknown): ZoomErrorKind;
};

async function collectRecordings(deps: RecordingDeps, meeting: ZoomMeetingRef, window: Window): Promise<MeetingRecording[]> {
  const early = RECORDING_EARLY_START_MIN * MINUTE;
  const instances = (await deps.listInstances(meeting))
    .filter(i => { const ms = Date.parse(i.startTime); return ms >= window.startMs - early && ms <= window.endMs; });
  const lookups = instances.length ? instances.map(i => i.uuid) : [meeting.meetingId];
  const found: MeetingRecording[] = [];
  for (const id of lookups) {
    try {
      const recording = await deps.getRecording(meeting, id);
      if (recording) found.push(recording);
    } catch (error) {
      if (deps.classifyError(error) !== "MISSING") throw error;
    }
  }
  return found;
}

/** Check every due Zoom lesson once. Each lesson is handled on its own, so one failure never blocks another. */
export async function processDueLessonRecordings(db: RecordingDb, deps: RecordingDeps, nowMs: number, limit = 8) {
  const now = new Date(nowMs).toISOString();
  const due = (await db.prepare(`SELECT lr.lesson_instance_id, lr.status, lr.provider_account_key, lr.zoom_meeting_id, lr.window_start, lr.window_end, lr.attempts,
      li.id, li.class_id, li.class_slot_id, li.type, li.status AS lesson_status, li.lesson_date, li.start_time, li.end_time
    FROM lesson_recordings lr JOIN lesson_instances li ON li.id=lr.lesson_instance_id
    WHERE lr.status IN ${ACTIVE_CHECK_STATUSES} AND lr.next_check_at IS NOT NULL AND lr.next_check_at<=?
    ORDER BY lr.next_check_at LIMIT ?`).bind(now, limit).all<Row>()).results;
  const outcomes: { lessonId: string; status: RecordingStatus | "WAIT" }[] = [];
  for (const row of due) {
    const lessonId = String(row.lesson_instance_id);
    const window = { startMs: Date.parse(String(row.window_start)), endMs: Date.parse(String(row.window_end)) };
    const attempts = Number(row.attempts ?? 0) + 1;
    const later = Number.isFinite(window.endMs) ? nextRecordingCheckAt(window, attempts, nowMs) : null;
    // Only touch rows still waiting on Zoom: a link pasted meanwhile wins.
    const update = (sql: string, ...values: unknown[]) => db.prepare(`UPDATE lesson_recordings SET ${sql}, attempts=?, last_checked_at=?, updated_at=?
      WHERE lesson_instance_id=? AND status IN ${ACTIVE_CHECK_STATUSES}`).bind(...values, attempts, now, now, lessonId).run();
    const waitOrGiveUp = async (status: "PENDING" | "NO_ACCESS", reason: string) => {
      const final = later ? status : status === "NO_ACCESS" ? "NO_ACCESS" : "NOT_FOUND";
      await update("status=?, next_check_at=?, last_error=?", final, later, reason);
      outcomes.push({ lessonId, status: later ? "WAIT" : final });
    };
    try {
      if (!Number.isFinite(window.startMs) || !Number.isFinite(window.endMs) || ["CANCELLED", "REPLACED"].includes(String(row.lesson_status))) {
        await update("status='NOT_FOUND', next_check_at=NULL, last_error=?", "lesson_not_eligible");
        outcomes.push({ lessonId, status: "NOT_FOUND" });
        continue;
      }
      const meeting = validMeeting(row.provider_account_key, row.zoom_meeting_id) ?? await deps.resolveMeeting(row);
      if (!meeting) { await waitOrGiveUp("PENDING", "no_meeting"); continue; }
      if (meeting.meetingId !== String(row.zoom_meeting_id ?? "") || meeting.account !== String(row.provider_account_key ?? "")) {
        await db.prepare(`UPDATE lesson_recordings SET provider_account_key=?, zoom_meeting_id=?, updated_at=? WHERE lesson_instance_id=? AND status IN ${ACTIVE_CHECK_STATUSES}`)
          .bind(meeting.account, meeting.meetingId, now, lessonId).run();
      }
      const recordings = await collectRecordings(deps, meeting, window);
      const result = matchLessonRecordings(window, recordings, await otherLessonWindows(db, row, meeting));
      if (result.status === "READY") {
        await update("status='READY', links_json=?, candidates_json='[]', next_check_at=NULL, last_error=NULL", JSON.stringify(result.links));
        outcomes.push({ lessonId, status: "READY" });
      } else if (result.status === "REVIEW") {
        await update("status='REVIEW', candidates_json=?, next_check_at=NULL, last_error=NULL", JSON.stringify(result.candidates));
        outcomes.push({ lessonId, status: "REVIEW" });
      } else {
        await waitOrGiveUp("PENDING", "not_ready");
      }
    } catch (error) {
      const kind = deps.classifyError(error);
      await waitOrGiveUp(kind === "NO_ACCESS" ? "NO_ACCESS" : "PENDING", kind === "NO_ACCESS" ? "no_access" : "zoom_unavailable")
        .catch(() => undefined);
    }
  }
  return outcomes;
}

export async function runLessonRecordingChecks(db: RecordingDb, deps: RecordingDeps, nowMs = Date.now()) {
  await enqueueFinalizedZoomLessons(db, nowMs);
  return processDueLessonRecordings(db, deps, nowMs);
}

/** Save, replace or clear the recording link of a finalized lesson. */
export async function saveManualRecordingLink(db: RecordingDb, input: { lessonId: string; sessionId: string; url: string | null; userId: string; nowMs: number }) {
  const now = new Date(input.nowMs).toISOString();
  if (!input.url) {
    // Rows are never deleted: the lesson simply goes back to "no recording".
    await db.prepare(`UPDATE lesson_recordings SET status='NOT_FOUND', links_json='[]', updated_by=?, updated_at=? WHERE lesson_instance_id=? AND status='MANUAL'`)
      .bind(input.userId, now, input.lessonId).run();
    return;
  }
  const links = JSON.stringify([{ label: "Recording", url: input.url }]);
  await db.prepare(`INSERT INTO lesson_recordings (lesson_instance_id,attendance_session_id,status,links_json,candidates_json,attempts,updated_by,created_at,updated_at)
    VALUES (?,?,'MANUAL',?,'[]',0,?,?,?)
    ON CONFLICT(lesson_instance_id) DO UPDATE SET status='MANUAL', links_json=excluded.links_json, candidates_json='[]', next_check_at=NULL,
      last_error=NULL, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .bind(input.lessonId, input.sessionId, links, input.userId, now, now).run();
}

/** Pick one of the Zoom recordings offered for review. */
export async function chooseRecordingCandidate(db: RecordingDb, input: { lessonId: string; uuid: string; userId: string; nowMs: number }) {
  const row = await db.prepare(`SELECT candidates_json FROM lesson_recordings WHERE lesson_instance_id=? AND status='REVIEW'`).bind(input.lessonId).first<Row>();
  const candidate = row ? parseJsonList<RecordingCandidate>(row.candidates_json).find(c => c.uuid === input.uuid) : undefined;
  if (!candidate) return false;
  const now = new Date(input.nowMs).toISOString();
  await db.prepare(`UPDATE lesson_recordings SET status='READY', links_json=?, candidates_json='[]', updated_by=?, updated_at=? WHERE lesson_instance_id=? AND status='REVIEW'`)
    .bind(JSON.stringify([{ label: "Zoom", url: candidate.url, startTime: candidate.startTime }]), input.userId, now, input.lessonId).run();
  return true;
}
