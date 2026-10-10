import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { calendarHarness } from './support/calendar-lifecycle-runtime.mjs';
import { lessonCalendarState,lessonCalendarStatusLabel } from '../lib/lesson-calendar-state.mjs';
import { googleEventIdForLesson,buildGoogleLessonEvent } from '../lib/google-calendar-event.mjs';
import { safeGoogleJson,GoogleRequestError } from '../lib/google-calendar-http.mjs';
import { component,primitives,elements } from './support/component-runtime.mjs';
const source=readFileSync(new URL('../components/lesson-card-meta.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
const indicator=component(source,{...primitives(source),lessonCalendarStatusLabel},'LessonCalendarIndicator');
const now=Date.parse('2026-10-11T00:00:00Z');
const lesson={id:'qa',class_id:'class',type:'REGULAR',status:'ACTIVE',teacher_id:'alice',calendar_sync_enabled:1,lesson_date:'2026-10-15',start_time:'07:00',created_at:'2026-10-10 23:50:00'};
const connection={teacher_id:'alice',calendar_sync_default_enabled:1};
for(const mapped of [true,false])test(`interrupted ${mapped?'reserved':'unstarted'} sync becomes visibly retryable; current pending never implies synced`,()=>{
 const links=mapped?[{lesson_instance_id:'qa',teacher_id:'alice',google_calendar_id:'primary',sync_status:'PENDING',updated_at:'2026-10-10T23:50:00Z'}]:[];
 const state=lessonCalendarState(lesson,{calendar_sync_enabled:1},{assignment_mode:'FIXED'},[],[connection],links,now);
 assert.equal(state.calendar_sync_status,'FAILED');assert.equal(state.calendar_recipients[0].errorCode,'SYNC_NOT_COMPLETED');
 let count=0;const tree=indicator({status:state.calendar_sync_status,canRetry:true,onRetry:()=>count++});const button=elements(tree).find(n=>n.type==='Button');assert.equal(button.props.disabled,false);button.props.onClick();assert.equal(count,1);
 const fresh=lessonCalendarState({...lesson,updated_at:'2026-10-10T23:59:00Z'},{calendar_sync_enabled:1,updated_at:'2026-10-10T23:59:00Z'},undefined,[],[connection],links,now);
 assert.equal(fresh.calendar_sync_status,'PENDING');assert.equal(lessonCalendarStatusLabel(fresh.calendar_sync_status),'Calendar pending');
});
for(const mode of ['OFF','NOT_CONNECTED','COMPLETED','UNKNOWN_AGE'])test(`old pending does not misclassify ${mode}`,()=>{
 const row={...lesson,...(mode==='COMPLETED'?{status:'COMPLETED'}:{}),...(mode==='UNKNOWN_AGE'?{created_at:null}:{})};
 const state=lessonCalendarState(row,{calendar_sync_enabled:mode==='OFF'?0:1},undefined,[],mode==='NOT_CONNECTED'?[]:[connection],[],now);
 assert.equal(state.calendar_sync_status,mode==='OFF'?'OFF':mode==='NOT_CONNECTED'?'NOT_CONNECTED':'PENDING');
});
test('TEAM: A connected, B not connected; only A receives an event and teammate retry never targets B',async t=>{
 const h=calendarHarness(t);h.sqlite.exec("INSERT INTO teachers(id,english_name,email,status)VALUES('bob','NG CHUN KIAT','bob@example.test','ACTIVE');INSERT INTO class_teachers(class_id,teacher_id)VALUES('class','bob');INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,teacher_id)VALUES('bob','fake-bob','fake-bob','fake','fake','TEACHER','bob');UPDATE class_weekly_slots SET assignment_mode='TEAM' WHERE id='slot';UPDATE lesson_instances SET status='ACTIVE',teacher_id=NULL WHERE id='source'");
 const first=await h.sync.syncLessonToGoogle('source');assert.equal(first.recipients.find(r=>r.teacherId==='bob').status,'NOT_CONNECTED');assert.equal(h.live().length,1);assert.ok(h.requests.every(r=>r.teacherId==='alice'));
 h.actor({id:'bob',role:'TEACHER',teacherId:'bob'});const id=h.link('source').google_event_id;assert.equal((await h.call({action:'retry_calendar_sync',classId:'class',occurrenceId:'source'})).status,200);assert.equal(h.link('source').google_event_id,id);assert.equal(h.live().length,1);
});
test('provider timeout persists FAILED; exact same generation retry avoids duplicate after uncertain create',async t=>{
 const h=calendarHarness(t);h.sqlite.exec("UPDATE lesson_instances SET type='EXTRA',status='ACTIVE' WHERE id='source'");h.fail(0,'REQUEST_TIMEOUT');
 const failed=await h.sync.syncLessonToGoogle('source');assert.equal(failed.errorCode,'GOOGLE_REQUEST_TIMEOUT');const link=h.link('source');assert.equal(link.sync_status,'FAILED');
 // Model an uncertain POST committed remotely despite the lost response.
 const eventId=googleEventIdForLesson('source',link.id);h.events.set(eventId,{...buildGoogleLessonEvent({...h.row('source'),class_name:'Calendar QA',subject:'Math'}),id:eventId,status:'confirmed'});
 h.recover();assert.equal((await h.call({action:'retry_calendar_sync',classId:'class',occurrenceId:'source'})).status,200);await h.sync.syncLessonToGoogle('source');assert.equal(h.link('source').id,link.id);assert.equal(h.live().length,1);
});
for(const phase of ['request','body'])test(`bounded Calendar ${phase} request ends instead of hanging; abort propagates and secrets remain absent`,async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});let signal;
 globalThis.fetch=async(url,init)=>{signal=init.signal;return phase==='request'?new Promise(()=>{}):{ok:true,json:()=>new Promise(()=>{})};};
 const start=performance.now();await assert.rejects(safeGoogleJson('https://google.test/private-canary',{headers:{authorization:'Bearer secret-canary'}},20),error=>error instanceof GoogleRequestError&&error.reason==='REQUEST_TIMEOUT'&&!error.message.includes('canary'));
 assert.ok(performance.now()-start<1000);assert.equal(signal.aborted,true);
});

test('virtual future lessons outside the materialized window have no failed attempt identity',()=>{
 const state=lessonCalendarState({...lesson,id:undefined,occurrence_id:null},{calendar_sync_enabled:1,updated_at:'2026-10-01T00:00:00Z'},undefined,[],[connection],[],now);
 assert.equal(state.calendar_sync_status,'PENDING');assert.equal(state.calendar_recipients[0].errorCode,null);
});

for(const missing of [true,false])test(`successful HTTP with ${missing?'missing':'wrong'} event identity cannot report Synced; retry reconciles one owned event`,async t=>{
 let damaged=true;const h=calendarHarness(t,{providerJsonTransform:response=>damaged?(missing?{}:{...response,id:'unrelated-event'}):response});
 h.sqlite.exec("UPDATE lesson_instances SET type='EXTRA',status='ACTIVE' WHERE id='source'");
 const result=await h.sync.syncLessonToGoogle('source');assert.equal(result.status,'FAILED');assert.equal(result.errorCode,missing?'GOOGLE_EVENT_ID_MISSING':'GOOGLE_EVENT_ID_MISMATCH');assert.equal(h.link('source').sync_status,'FAILED');assert.equal(h.link('source').google_event_id,null);
 damaged=false;assert.equal((await h.sync.syncLessonToGoogle('source')).status,'SYNCED');assert.equal(h.live().length,1);assert.equal(h.link('source').sync_status,'SYNCED');
});
