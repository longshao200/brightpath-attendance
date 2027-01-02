import * as zoomMeetingResolver from '../../lib/zoom-meeting-resolver.mjs';
import {currentMalaysiaDate,deterministicRegularLessonId} from '../../lib/regular-lesson-dates.mjs';
import { retireAutoArchiveStatement } from '../../lib/class-auto-archive.ts';
import * as lessonPlatform from '../../lib/lesson-platform.mjs';
import {timeDatabaseOperation,withDatabaseTimings,withoutDatabaseTimings} from '../../lib/database-operation-timing.ts';
import { unchangedZoomReturn, captureZoomOccurrence, locateZoomOccurrence, runZoomOccurrenceV3, zoomOccurrenceRows, ZoomV3Blocked } from '../../lib/zoom-occurrence-v3.mjs';
import {readFileSync} from 'node:fs';
import {zoomMeetingJoinUrl} from '../../lib/zoom-schedule-projection.mjs';
import ts from 'typescript';
import {occurrenceAt} from '../../lib/zoom-class-lifecycle.mjs';
import {validateZoomBookingInput} from '../../lib/zoom-scheduling.mjs';
import { DatabaseSync } from 'node:sqlite';
import { isZoomProviderAccountSelectable, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, ZOOM_PROVIDER_ACCOUNTS, zoomAccountRequiresHostIdentity, zoomProviderAccountLabel } from '../../lib/zoom-provider-accounts.mjs';
import * as zoomAccountMigration from '../../lib/zoom-account-migration.mjs';
import {withTeacherLabelColor} from '../../lib/teacher-label-colors.server.ts';
import * as attendanceRemoval from '../../lib/attendance-removal.ts';
import * as googleMeet from '../../lib/google-meet.mjs';
import * as sharedMeeting from '../../lib/zoom-shared-meeting.mjs';
import { weeklySlotDuplicateError } from '../../lib/weekly-slot-duplicates.mjs';
import { zoomWeeklyRuleError } from '../../lib/zoom-weekly-rule.mjs';
import * as zoomSlotReference from '../../lib/zoom-slot-reference.mjs';
const keptHelperSource=readFileSync(new URL('../../lib/zoom-kept-lessons.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const extraSourceHelper=readFileSync(new URL('../../lib/zoom-extra-source.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const overrideHelperSource=readFileSync(new URL('../../lib/zoom-occurrence-overrides.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

const restoreHelperSource=readFileSync(new URL('../../lib/zoom-restore-provider.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const restoreHelperJavascript=ts.transpileModule(restoreHelperSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const restoreHelperNames=['createFreshZoomRestoreMeeting','cancelRestoredZoomProvider','archiveRestoredZoomClassOccurrences','restoreArchivedZoomClassOverrides','restoredZoomLessonProjection'];

const replacementHelperSource=readFileSync(new URL('../../lib/zoom-replacement-cancellation.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

const recoveryHelperSource=readFileSync(new URL('../../lib/zoom-replacement-source-recovery.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

const bookingLifecycleSource=readFileSync(new URL('../../lib/zoom-replacement-booking-lifecycle.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const v3HelperSource=readFileSync(new URL('../../lib/zoom-lifecycle-v3.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const extraHelperSource=readFileSync(new URL('../../lib/zoom-extra-booking-lifecycle.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const extraHelperNames=['approveExtraZoomBooking','extraZoomMeetingResource','processApprovedZoomExtras','processExtraZoomBooking','resolveExtraZoomSeries','recurringExtraIdentity','verifyRecurringExtraProvider','withRecurringExtraLock','recurringExtraTimeBusy','recurringExtraCommitGuard','cancelUnpublishedExtra','returnCancelledExtraLoan'];
const archiveLessonsSource=readFileSync(new URL('../../lib/class-archive-lessons.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
export function compile(source, dependencies = {}, result = '') {
  dependencies = { retireAutoArchiveStatement, ...lessonPlatform, ...zoomAccountMigration, ...zoomSlotReference, ...zoomMeetingResolver, isZoomProviderAccountSelectable, ZOOM_SELECTABLE_PROVIDER_ACCOUNTS, isZoomProviderAccountKey, zoomAccountRequiresHostIdentity, ZOOM_PROVIDER_ACCOUNTS, zoomProviderAccountLabel, ...dependencies };
  if(/timeDatabaseOperation|withDatabaseTimings/.test(source))dependencies={timeDatabaseOperation,withDatabaseTimings,withoutDatabaseTimings,...dependencies};
  if(/weeklySlotDuplicateError/.test(source))dependencies={weeklySlotDuplicateError,...dependencies};
  if(/zoomWeeklyRuleError/.test(source))dependencies={zoomWeeklyRuleError,...dependencies};
  if(source!==extraSourceHelper&&/loanSources|lendableDates|keptLessonSaveError|loadKeptLessons/.test(source)&&!dependencies.loanSources){
    dependencies={...compile(extraSourceHelper,{...sharedMeeting,deterministicRegularLessonId,...dependencies},'return {matchingSlot,noReplacement,loanRules,loanSources,lendableDates,saveSource};'),...dependencies};
  }
  // Extras and Replacements kept by Edit Class: link the real module and its SQL.
  if(source!==keptHelperSource&&/keptLessonSaveError|loadKeptLessons/.test(source)&&!dependencies.loadKeptLessons){
    dependencies={...compile(keptHelperSource,{...sharedMeeting,...dependencies},'return {KeptLessonError,followLastLesson,keptLessonIssue,keptLessonSaveError,loadKeptLessons,putBackKeptLessons,retimeOfflineOriginals,withoutKeptLessons};'),...dependencies};
  }
  // Archive cancels coming Extras and Replacements: link the real module and its SQL.
  if(source!==archiveLessonsSource&&/comingMovedLessons/.test(source)&&!dependencies.comingMovedLessons)dependencies={...compile(archiveLessonsSource,{},'return {comingMovedLessons,cancelMovedLessons};'),...dependencies};
  if(/withTeacherLabelColor/.test(source))dependencies={withTeacherLabelColor,...dependencies};
  if(/normalizeGoogleMeetCode|googleMeetUrl/.test(source))dependencies={...googleMeet,...dependencies};
  if(/removeFinalizedAttendance|restoreRemovedAttendance|listRemovedAttendance/.test(source))dependencies={...attendanceRemoval,...dependencies};
  if (!dependencies.finalizeAttendanceStatements && /finalizeAttendanceStatements|attendanceSessionLocks/.test(source)) {
    const finalizationSource=readFileSync(new URL('../../lib/attendance-finalization.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
    const js=ts.transpileModule(finalizationSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    dependencies={...new Function(js+';return {finalizeAttendanceStatements,attendanceSessionLocks};')(),...dependencies};
  }
  if(!dependencies.__qrLinked && /qrWindow|issueLessonQr|findQrLesson/.test(source)){
    const qrDeps={...dependencies,__qrLinked:true};
    const timing=compile(readFileSync(new URL('../../lib/lesson-time.ts',import.meta.url),'utf8').replace(/^export /gm,''),qrDeps,'return {malaysiaLessonWindow};');
    Object.assign(qrDeps,timing);
    const window=compile(readFileSync(new URL('../../lib/lesson-qr-window.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,''),qrDeps,'return {qrWindow};');
    dependencies={...window,...dependencies,__qrLinked:true};
    if(dependencies.getDb){
      const service=readFileSync(new URL('../../lib/lesson-qr.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export \{.*from.*\n/gm,'').replace(/^export /gm,'');
      const qr=compile(service,dependencies,'return {findQrLesson,issueLessonQr,qrLessonEligible,qrPolicyTeacherSql,qrIdentityLessonSql};');
      dependencies={...qr,...dependencies};
    }
  }

  if(source!==v3HelperSource&&(dependencies.getDb||dependencies.db)&&/zoomV3LessonAction|bookSameAccountZoomV3|zoomLifecycleStatus|createZoomSoftReplacement|removeZoomSoftReplacement|zoomSoftReplacementFor/.test(source)&&!dependencies.zoomV3LessonAction){
    const helpers=compile(v3HelperSource,{...dependencies,getDb:dependencies.getDb??(()=>dependencies.db),captureZoomOccurrence, locateZoomOccurrence,runZoomOccurrenceV3,ZoomV3Blocked,zoomLifecycleV3Enabled:dependencies.zoomLifecycleV3Enabled??(()=>false)},'return {executeZoomLifecycleV3,zoomV3LessonAction,zoomRegularSoftAction,restoreRegularFromClassMeeting,bookSameAccountZoomV3,withCrossAccountZoomV3,zoomLifecycleStatus,createZoomSoftReplacement,removeZoomSoftReplacement,zoomSoftReplacementFor,zoomOccurrenceTimeBusy};');
    dependencies={...helpers,...dependencies};
  }

  if(source!==extraHelperSource && (dependencies.getDb||dependencies.db) && extraHelperNames.some(name=>source.includes(name)&&!dependencies[name])){
    const imports={...dependencies,getDb:dependencies.getDb??(()=>dependencies.db),captureZoomOccurrence, locateZoomOccurrence,runZoomOccurrenceV3,ZoomV3Blocked,validateZoomBookingInput};
    const series=compile(v3HelperSource,imports,'return {lockZoomV3Series:lock,zoomV3ExtraTimeBusy,zoomV3Schedule,zoomV3SeriesLockKey:lockKey};');
    const helpers=compile(extraHelperSource,{unchangedZoomReturn,zoomOccurrenceRows,currentMalaysiaDate,...sharedMeeting,...imports,...series},'return {'+extraHelperNames.join(',')+'};');
    dependencies={...helpers,...dependencies};
  }

  if(source!==bookingLifecycleSource&&source.includes('bookZoomReplacement')&&!dependencies.bookZoomReplacement&&(dependencies.getDb||dependencies.db)){
    dependencies={...dependencies,bookZoomReplacement:compile(bookingLifecycleSource,{...dependencies,occurrenceAt},'return bookZoomReplacement;')};
  }
  // Shared Zoom meetings: link the real planner and occurrence worker so the
  // class sync exercises their actual SQL and provider calls.
  if(source!==overrideHelperSource&&/reconcileSharedMeeting|maintainZoomOccurrenceOverrides/.test(source)&&!dependencies.alignOccurrenceOverrides){
    const imports={...sharedMeeting,...dependencies};
    const helpers=compile(overrideHelperSource,imports,'return {alignOccurrenceOverrides,maintainZoomOccurrenceOverrides,OVERRIDE_ACTION,overrideKey,SAVE_WINDOW,BATCH};');
    dependencies={...sharedMeeting,...helpers,...dependencies};
  }
  // Source fixtures strip imports. Link the real new module so routes exercise
  // its actual SQL instead of inventing successful provider/receipt stubs.
  if(source!==restoreHelperSource&&(dependencies.getDb||dependencies.db)&&restoreHelperNames.some(name=>source.includes(name)&&!dependencies[name])){
    const imports={getDb:dependencies.getDb??(()=>dependencies.db),zoomMeetingJoinUrl,isZoomProviderAccountKey,zoomAccountRequiresHostIdentity,...Object.fromEntries(['createZoomMeeting','getZoomAccessToken','getZoomMeeting','listZoomMeetings','resolveZoomMeetingHost','deleteZoomMeeting','ZoomApiError','zoomLifecycleV3Enabled'].map(name=>[name,dependencies[name]]))};
    const helpers=new Function(...Object.keys(imports),restoreHelperJavascript+'\nreturn {'+restoreHelperNames.join(',')+'};')(...Object.values(imports));
    dependencies={...helpers,...dependencies};
  }
  if(source!==replacementHelperSource&&source.includes('confirmZoomReplacementCancellation')&&!dependencies.confirmZoomReplacementCancellation&&(dependencies.getDb||dependencies.db)){
    const helper=replacementHelperSource;
    const imports={getDb:dependencies.getDb??(()=>dependencies.db),...Object.fromEntries(['getZoomAccessToken','getZoomMeeting','deleteZoomMeeting','ZoomApiError','savedZoomReplacementHost'].map(name=>[name,dependencies[name]]))};
    dependencies={...dependencies,confirmZoomReplacementCancellation:compile(helper,imports,'return confirmZoomReplacementCancellation;')};
  }
  if(source!==bookingLifecycleSource&&source.includes('softCancelPendingZoomReplacement')&&!dependencies.softCancelPendingZoomReplacement&&(dependencies.getDb||dependencies.db)){
    dependencies={...dependencies,softCancelPendingZoomReplacement:compile(bookingLifecycleSource,{...dependencies,occurrenceAt,getDb:dependencies.getDb??(()=>dependencies.db)},'return softCancelPendingZoomReplacement;')};
  }
  // Shared original-Regular recovery (route Cancel/Retry and the worker): link the real module.
  if(source!==recoveryHelperSource&&/recoverReplacedZoomRegular|lessonCancellationConflict|retryBlockedReplacementSources/.test(source)&&!dependencies.recoverReplacedZoomRegular&&(dependencies.getDb||dependencies.db)){
    const getDb=dependencies.getDb??(()=>dependencies.db);
    const identity=compile(replacementHelperSource,{getDb,...Object.fromEntries(['getZoomAccessToken','getZoomMeeting','deleteZoomMeeting','ZoomApiError','savedZoomReplacementHost'].map(name=>[name,dependencies[name]]))},'return replacementCancellationIdentity;');
    const helpers=compile(recoveryHelperSource,{...dependencies,getDb,replacementCancellationIdentity:identity},'return {recoverReplacedZoomRegular,lessonCancellationConflict,retryBlockedReplacementSources};');
    dependencies={...helpers,...dependencies};
  }
  // Cancellation emails are exercised by their own tests; elsewhere they default to a no-op like the other notices.
  for(const name of ['notifyCancelledZoomLesson','notifyCancelledZoomBooking'])if(source.includes(name)&&!dependencies[name])dependencies={...dependencies,[name]:async()=>{}};
  const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  return new Function(...Object.keys(dependencies), `${javascript}\n${result}`)(...Object.values(dependencies));
}

export function database() {
  const sqlite = new DatabaseSync(':memory:');
  const db = {
    prepare(sql) {
      let bindings = [];
      return {
        bind(...values) { bindings = values.map(value => value === undefined ? null : value); return this; },
        async first() { return sqlite.prepare(sql).get(...bindings) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...bindings) }; },
        async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...bindings).changes) } }; },
      };
    },
    async batch(statements) { return Promise.all(statements.map(statement => statement.run())); },
  };
  sqlite.exec(`
    CREATE TABLE teachers(id TEXT PRIMARY KEY, english_name TEXT, status TEXT DEFAULT 'ACTIVE');
    CREATE TABLE classes(id TEXT PRIMARY KEY, name TEXT, teacher_id TEXT, status TEXT DEFAULT 'ACTIVE', weekly_day INTEGER, start_date TEXT, start_time TEXT, end_time TEXT, platform_type TEXT);
    CREATE TABLE class_teachers(class_id TEXT, teacher_id TEXT);
    CREATE TABLE class_weekly_slots(id TEXT PRIMARY KEY, class_id TEXT, weekday INTEGER, start_date TEXT, start_time TEXT, end_time TEXT, assignment_mode TEXT DEFAULT 'LEGACY', status TEXT DEFAULT 'ACTIVE', created_at TEXT);
    CREATE TABLE class_slot_teachers(slot_id TEXT, teacher_id TEXT, created_at TEXT);
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY,platform_type TEXT,platform_other_name TEXT,team_assignment INTEGER NOT NULL DEFAULT 0, class_id TEXT, class_slot_id TEXT, teacher_id TEXT, substitute_teacher_id TEXT, type TEXT, status TEXT DEFAULT 'ACTIVE', lesson_date TEXT, start_time TEXT, end_time TEXT, reason TEXT, updated_at TEXT);
    CREATE TABLE attendance_sessions(id TEXT, lesson_instance_id TEXT, status TEXT);
    INSERT INTO teachers(id,english_name) VALUES ('alice','Alice'),('bob','Bob'),('outsider','Outsider');
    INSERT INTO classes VALUES ('class','Class','alice','ACTIVE',4,'2026-10-01','20:00','21:00','OTHER');
    INSERT INTO class_teachers VALUES ('class','alice'),('class','bob');
    INSERT INTO class_weekly_slots VALUES ('slot','class',4,'2026-10-01','20:00','21:00','TEAM','ACTIVE',NULL);
    ALTER TABLE class_weekly_slots ADD COLUMN end_date TEXT;
  `);
  return { sqlite, db };
}
export const teacher = (teacherId) => ({ id: teacherId, role: 'TEACHER', actorRole: 'TEACHER', teacherId });
export const required = (value, label) => { if (!value) throw new Error(`${label} is required.`); return String(value); };
