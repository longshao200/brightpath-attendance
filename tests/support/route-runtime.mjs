import {timeDatabaseOperation,withDatabaseTimings,withoutDatabaseTimings} from '../../lib/database-operation-timing.ts';
import { captureZoomOccurrence, runZoomOccurrenceV3, ZoomV3Blocked } from '../../lib/zoom-occurrence-v3.mjs';
import {readFileSync} from 'node:fs';
import {zoomMeetingJoinUrl} from '../../lib/zoom-schedule-projection.mjs';
import ts from 'typescript';
import {occurrenceAt} from '../../lib/zoom-class-lifecycle.mjs';
import { DatabaseSync } from 'node:sqlite';
import * as lessonPlatform from '../../lib/lesson-platform.mjs';

// lib/portal-urls.ts (Phase 3B-2): link-base resolution shared by routes and email helpers.
// Linked like lesson-platform: whenever a stripped source uses one of its names.
const portalUrlsSource=readFileSync(new URL('../../lib/portal-urls.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const portalUrls=new Function('exports',`${ts.transpileModule(portalUrlsSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText}\nreturn {PORTAL_URL_VARIABLES,configuredPortalBaseUrl,portalBaseUrl,portalForAccountRole,emailPortalBaseUrls,emailLinkBase};`)({});
export const PORTAL_URL_HELPERS=portalUrls;

const restoreHelperSource=readFileSync(new URL('../../lib/zoom-restore-provider.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const restoreHelperJavascript=ts.transpileModule(restoreHelperSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const restoreHelperNames=['createFreshZoomRestoreMeeting','cancelRestoredZoomProvider','archiveRestoredZoomClassOccurrences','restoreArchivedZoomClassOverrides','restoredZoomLessonProjection'];

const replacementHelperSource=readFileSync(new URL('../../lib/zoom-replacement-cancellation.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

const bookingLifecycleSource=readFileSync(new URL('../../lib/zoom-replacement-booking-lifecycle.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
const v3HelperSource=readFileSync(new URL('../../lib/zoom-lifecycle-v3.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
export function compile(source, dependencies = {}, result = '') {
  // Shared pure resolver: link the real module wherever a stripped source uses it.
  for(const [name,value] of Object.entries(lessonPlatform))if(!(name in dependencies)&&source.includes(name))dependencies={...dependencies,[name]:value};
  for(const [name,value] of Object.entries(portalUrls))if(!(name in dependencies)&&source.includes(name))dependencies={...dependencies,[name]:value};
  // Slices that now resolve a portal link base read the Worker env; an empty env is the
  // legacy/unconfigured case (no *_PORTAL_BASE_URL), so links keep their previous base.
  if(!('env' in dependencies)&&/portalBaseUrl\(|emailLinkBase\(/.test(source))dependencies={...dependencies,env:{}};
  if(/timeDatabaseOperation|withDatabaseTimings/.test(source))dependencies={timeDatabaseOperation,withDatabaseTimings,withoutDatabaseTimings,...dependencies};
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
    const helpers=compile(v3HelperSource,{...dependencies,getDb:dependencies.getDb??(()=>dependencies.db),captureZoomOccurrence,runZoomOccurrenceV3,ZoomV3Blocked,zoomLifecycleV3Enabled:dependencies.zoomLifecycleV3Enabled??(()=>false)},'return {executeZoomLifecycleV3,zoomV3LessonAction,zoomRegularSoftAction,bookSameAccountZoomV3,withCrossAccountZoomV3,zoomLifecycleStatus,createZoomSoftReplacement,removeZoomSoftReplacement,zoomSoftReplacementFor,zoomOccurrenceTimeBusy,ZoomSoftReplacementBusy};');
    dependencies={...helpers,...dependencies};
  }

  if(source!==bookingLifecycleSource&&source.includes('bookZoomReplacement')&&!dependencies.bookZoomReplacement&&(dependencies.getDb||dependencies.db)){
    dependencies={...dependencies,bookZoomReplacement:compile(bookingLifecycleSource,{...dependencies,occurrenceAt},'return bookZoomReplacement;')};
  }
  // Source fixtures strip imports. Link the real new module so routes exercise
  // its actual SQL instead of inventing successful provider/receipt stubs.
  if(source!==restoreHelperSource&&(dependencies.getDb||dependencies.db)&&restoreHelperNames.some(name=>source.includes(name)&&!dependencies[name])){
    const imports={getDb:dependencies.getDb??(()=>dependencies.db),zoomMeetingJoinUrl,...Object.fromEntries(['createZoomMeeting','getZoomAccessToken','getZoomMeeting','listZoomMeetings','listZoomUsers','deleteZoomMeeting','ZoomApiError','zoomLifecycleV3Enabled'].map(name=>[name,dependencies[name]]))};
    const helpers=new Function(...Object.keys(imports),restoreHelperJavascript+'\nreturn {'+restoreHelperNames.join(',')+'};')(...Object.values(imports));
    dependencies={...helpers,...dependencies};
  }
  if(source!==replacementHelperSource&&source.includes('confirmZoomReplacementCancellation')&&!dependencies.confirmZoomReplacementCancellation&&(dependencies.getDb||dependencies.db)){
    const helper=replacementHelperSource;
    const imports={getDb:dependencies.getDb??(()=>dependencies.db),...Object.fromEntries(['getZoomAccessToken','getZoomMeeting','deleteZoomMeeting','ZoomApiError'].map(name=>[name,dependencies[name]]))};
    dependencies={...dependencies,confirmZoomReplacementCancellation:compile(helper,imports,'return confirmZoomReplacementCancellation;')};
  }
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
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY, platform_type TEXT, platform_other_name TEXT, class_id TEXT, class_slot_id TEXT, teacher_id TEXT, substitute_teacher_id TEXT, type TEXT, status TEXT DEFAULT 'ACTIVE', lesson_date TEXT, start_time TEXT, end_time TEXT, reason TEXT, updated_at TEXT);
    CREATE TABLE attendance_sessions(id TEXT, lesson_instance_id TEXT, status TEXT);
    INSERT INTO teachers(id,english_name) VALUES ('alice','Alice'),('bob','Bob'),('outsider','Outsider');
    INSERT INTO classes VALUES ('class','Class','alice','ACTIVE',4,'2026-10-01','20:00','21:00','OTHER');
    INSERT INTO class_teachers VALUES ('class','alice'),('class','bob');
    INSERT INTO class_weekly_slots VALUES ('slot','class',4,'2026-10-01','20:00','21:00','TEAM','ACTIVE',NULL);
  `);
  return { sqlite, db };
}
export const teacher = (teacherId) => ({ id: teacherId, role: 'TEACHER', actorRole: 'TEACHER', teacherId });
export const required = (value, label) => { if (!value) throw new Error(`${label} is required.`); return String(value); };
