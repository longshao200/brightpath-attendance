import { appRouteSource } from './app-source.mjs';
import {zoomMeetingJoinUrl} from '../../lib/zoom-schedule-projection.mjs';
import * as classFeedback from '../../lib/class-lifecycle-feedback.mjs';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { compile, required, teacher } from './route-runtime.mjs';
import { normalizePlatform } from '../../lib/platform.mjs';

const qrMigration = await readFile(new URL('../../drizzle/0019_lesson_qr_credentials.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../../drizzle/0022_qr_effective_lesson.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../../drizzle/0025_qr_manual_activation.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../../drizzle/0026_attendance_all_marked_grace.sql', import.meta.url), 'utf8') + '\n' + await readFile(new URL('../../drizzle/0037_lesson_recordings.sql', import.meta.url), 'utf8');
export const route = await appRouteSource();
const restoredSource=(await readFile(new URL('../../lib/zoom-restore-provider.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const recoverySource = await readFile(new URL('../../lib/recovery.ts', import.meta.url), 'utf8');
export const between = (source, first, last) => source.slice(source.indexOf(first), source.indexOf(last, source.indexOf(first)));
export function action(name) {
 const marker = `case "${name}": {`; const begin=route.indexOf(marker);
 if(begin<0) throw new Error(`Retired action ${name} has no implementation`);
 const tail=route.slice(begin+marker.length); const end=tail.search(/\n      (?:case "|default:)/);
 const body = tail.slice(0,end).trim().slice(0,-1);
 // Sliced actions must include their real enclosing timing helper. The fixture
 // supplies authentication directly, so its auth duration is zero.
 if (body.includes("cancellationResponse(")) {
  const helper=route.match(/  function cancellationResponse[\s\S]*?\n  }\n/)?.[0];
  if(!helper)throw new Error("Cancel response helper was not linked");
  return `const startedAt=performance.now();const authMs=0;const operation=${JSON.stringify(name)};${helper}\n${body}`;
 }
 return body;
}
export function fixture(context) {
  const sqlite = new DatabaseSync(':memory:');
  context?.after(() => sqlite.close());
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE teachers(id TEXT PRIMARY KEY,english_name TEXT,status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE accounts(id TEXT PRIMARY KEY,role TEXT);
    CREATE TABLE classes(id TEXT PRIMARY KEY,name TEXT,subject TEXT,teacher_id TEXT REFERENCES teachers(id),previous_teacher_id TEXT,
      weekly_day INTEGER,start_date TEXT,start_time TEXT,end_time TEXT,location TEXT,platform_type TEXT,platform_other_name TEXT,
      calendar_sync_enabled INTEGER DEFAULT 0,notes TEXT,status TEXT DEFAULT 'ACTIVE',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE students(id TEXT PRIMARY KEY,english_full_name TEXT,preferred_name TEXT,level TEXT,status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE enrolments(id TEXT PRIMARY KEY,class_id TEXT REFERENCES classes(id),student_id TEXT REFERENCES students(id),
      status TEXT DEFAULT 'ACTIVE',enrolled_at TEXT DEFAULT CURRENT_TIMESTAMP,ended_at TEXT,UNIQUE(class_id,student_id));
    CREATE TABLE class_teachers(class_id TEXT REFERENCES classes(id) ON DELETE CASCADE,teacher_id TEXT REFERENCES teachers(id),created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(class_id,teacher_id));
    CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY,class_id TEXT REFERENCES classes(id) ON DELETE CASCADE,weekday INTEGER,start_date TEXT,
      start_time TEXT,end_time TEXT,assignment_mode TEXT,platform_type TEXT,platform_other_name TEXT,status TEXT DEFAULT 'ACTIVE',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,end_date TEXT,meet_code TEXT);
    CREATE TABLE class_slot_teachers(slot_id TEXT REFERENCES class_weekly_slots(id) ON DELETE CASCADE,teacher_id TEXT REFERENCES teachers(id),created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(slot_id,teacher_id));
    CREATE TABLE class_slot_provider_mappings(id TEXT PRIMARY KEY,slot_id TEXT REFERENCES class_weekly_slots(id) ON DELETE CASCADE,provider TEXT,
      provider_account_key TEXT,external_resource_id TEXT,status TEXT,created_at TEXT,updated_at TEXT,UNIQUE(slot_id,provider));
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY,platform_type TEXT,platform_other_name TEXT,team_assignment INTEGER NOT NULL DEFAULT 0,class_id TEXT REFERENCES classes(id),class_slot_id TEXT REFERENCES class_weekly_slots(id),
      teacher_id TEXT REFERENCES teachers(id),substitute_teacher_id TEXT REFERENCES teachers(id),substitute_reason TEXT,type TEXT,status TEXT DEFAULT 'ACTIVE',lesson_date TEXT,
      start_time TEXT,end_time TEXT,original_occurrence_date TEXT,replaces_lesson_id TEXT,reason TEXT,calendar_sync_enabled INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE attendance_sessions(id TEXT PRIMARY KEY,lesson_instance_id TEXT REFERENCES lesson_instances(id) UNIQUE,class_id TEXT REFERENCES classes(id),
      teacher_id TEXT REFERENCES teachers(id),qr_token_hash TEXT,qr_access_code TEXT,status TEXT,lesson_note TEXT,opened_at TEXT,expires_at TEXT,closed_at TEXT);
    CREATE TABLE attendance_records(id TEXT PRIMARY KEY,attendance_session_id TEXT REFERENCES attendance_sessions(id),student_id TEXT REFERENCES students(id),
      class_id TEXT REFERENCES classes(id),student_name_snapshot TEXT,status TEXT,method TEXT,check_in_time TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(attendance_session_id,student_id));
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id TEXT REFERENCES accounts(id),action TEXT,entity_type TEXT,entity_id TEXT,metadata TEXT);
    CREATE TABLE recovery_snapshots(id TEXT PRIMARY KEY,entity_type TEXT,entity_id TEXT,snapshot_version INTEGER,snapshot_json TEXT,
      deleted_by_account_id TEXT,deleted_by_role TEXT,expires_at TEXT,restore_status TEXT,calendar_cleanup_status TEXT,restored_at TEXT,restored_by_account_id TEXT);
    CREATE TABLE lesson_calendar_links(id TEXT,lesson_instance_id TEXT,teacher_id TEXT,provider TEXT,google_calendar_id TEXT,google_event_id TEXT,sync_status TEXT,last_error_code TEXT);
    CREATE TABLE zoom_booking_requests(id TEXT,original_platform_type TEXT,team_assignment INTEGER NOT NULL DEFAULT 0,class_id TEXT,lesson_type TEXT,lesson_date TEXT,original_occurrence_date TEXT,original_lesson_id TEXT,provider_account_key TEXT,provider_meeting_id TEXT,provider_meeting_kind TEXT,provider_status TEXT,status TEXT,approved_lesson_id TEXT);
    CREATE TABLE zoom_class_mappings(id TEXT,class_id TEXT,provider_account_key TEXT,zoom_meeting_id TEXT,disposition TEXT);
    INSERT INTO teachers VALUES ('alice','QA Alice','ACTIVE'),('bob','QA Bob','ACTIVE'),('outsider','QA Outsider','ACTIVE');
    INSERT INTO accounts VALUES ('alice','TEACHER'),('bob','TEACHER'),('outsider','TEACHER'),('admin','MAIN_ADMIN');
    INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,platform_other_name) VALUES ('qa-class','QA Class','QA Subject','alice',4,'2026-10-01','20:00','21:00','OTHER','QA Room');
    INSERT INTO class_teachers(class_id,teacher_id) VALUES ('qa-class','alice'),('qa-class','bob');
    INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,platform_other_name) VALUES
      ('qa-slot','qa-class',4,'2026-10-01','20:00','21:00','TEAM','OTHER','QA Room'),
      ('qa-sibling-slot','qa-class',4,'2026-10-01','18:00','19:00','TEAM','OTHER','QA Room');
    INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time) VALUES
      ('qa-occurrence','qa-class','qa-slot','bob','REGULAR','ACTIVE','2026-10-08','20:00','21:00'),
      ('qa-sibling','qa-class','qa-sibling-slot','alice','REGULAR','ACTIVE','2026-10-08','18:00','19:00');
    INSERT INTO students VALUES ('qa-student','QA Student',NULL,'F4','ACTIVE'),('qa-untouched','QA Untouched',NULL,'F3','ACTIVE'),('qa-pending','QA Pending',NULL,NULL,'ACTIVE');
    INSERT INTO enrolments(id,class_id,student_id) VALUES ('qa-enrolment','qa-class','qa-student'),('qa-enrolment2','qa-class','qa-untouched'),('qa-enrolment3','qa-class','qa-pending');
    INSERT INTO attendance_sessions VALUES ('qa-session','qa-occurrence','qa-class','bob','qa-hash','qa-token','OPEN','QA original note','2026-10-08T12:00:00Z','2026-10-08T13:00:00Z',NULL);
    INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method,check_in_time) VALUES
      ('qa-record','qa-session','qa-student','qa-class','QA Student snapshot','PRESENT','QR','2026-10-08T12:01:00Z'),
      ('qa-record2','qa-session','qa-untouched','qa-class','QA Untouched snapshot','PRESENT','QR','2026-10-08T12:02:00Z');
  `);
  const queries = [];
  let batches = Promise.resolve();
  const db = {
    prepare(sql) {
      // This fixture represents a lesson in progress, independent of host time.
      sql=sql.replace(/strftime\('%Y-%m-%dT%H:%M:%fZ','now'\) \/\* qr-clock \*\//g,"'2026-10-08T12:05:00.000Z'");
      queries.push(sql);
      let bindings = [];
      const execute = () => {
        const statement = sqlite.prepare(sql);
        if (statement.columns().length) return { results: statement.all(...bindings), meta: { changes: 0 } };
        return { results: [], meta: { changes: Number(statement.run(...bindings).changes) } };
      };
      return { bind(...values) { bindings = values.map(v => v === undefined ? null : v); return this; },
        async first() { return execute().results[0] ?? null; }, async all() { return execute(); }, async run() { return execute(); } };
    },
    // One in-memory connection: batches started together take turns, as their own connections would allow.
    async batch(statements) {
      const turn = batches.then(async () => {
        sqlite.exec('BEGIN');
        try { const results = []; for (const s of statements) results.push(await s.run()); sqlite.exec('COMMIT'); return results; }
        catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      });
      batches = turn.catch(() => {});
      return turn;
    },
  };
  sqlite.exec(qrMigration);
  let count = 0;
  const deps = { ...classFeedback,zoomMeetingJoinUrl, getDb: () => db, db, required, text: v => String(v ?? '').trim(), id: () => `qa-generated-${++count}`, Response, normalizePlatform };
  Object.assign(deps,compile(restoredSource,deps,'return {cancelRestoredZoomProvider,archiveRestoredZoomClassOccurrences,restoreArchivedZoomClassOverrides,restoredZoomLessonProjection};'));
  Object.assign(deps, compile(between(route, 'async function ensureClassAccess(', 'function malaysiaNow('), deps,
    'return {ensureClassAccess,ensureClassLifecycleAccess,ensureLessonAttendanceAccess,lessonActionAuthorized,loadActiveClassRoster,studentMembershipStatement,sessionRosterStatement,projectSessionRoster,attendanceCorrectionAudit,closedAttendanceProjection,classDeletionMemberships};'));
  const recovery = compile(recoverySource.replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), deps, 'return { createClassRecoverySnapshot, restoreSnapshot, markDeleteFailed };');
  Object.assign(deps, recovery, {
    removeFutureZoomClassBookings: async () => ({ status: 'SKIPPED', removed: 0, failed: 0, failures: [] }),
    resetZoomToWeeklySchedule: async () => ({ ok: true }), resumeZoomAfterReset: async () => ({ ok: true }),
    removeZoomBookingMeeting: async () => ({}), removeZoomClassMeeting: async () => ({ status: 'SKIPPED' }),
    runBoundedCalendarCleanup: async () => ({ results: [], status: 'NOT_REQUIRED', failed: 0 }), deleteOwnedGoogleEventMapping: async () => ({}),
  });
  const handler = (name, next) => compile(`async function run(user,body) { ${action(name,next)} }`, deps, 'return run;');
  return { sqlite, db, queries, deps, recovery, teacher,
    remove: handler('permanent_delete_class','enrol_student'), mark: handler('set_attendance','save_lesson_note'),
    correct: handler('edit_closed_attendance','close_session'), finalize: handler('close_session','default'),
    admin: { id: 'admin', role: 'MAIN_ADMIN', actorRole: 'MAIN_ADMIN' } };
}
