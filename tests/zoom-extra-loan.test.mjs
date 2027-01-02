import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { currentMalaysiaDate, deterministicRegularLessonId } from '../lib/regular-lesson-dates.mjs';
import * as sharedMeeting from '../lib/zoom-shared-meeting.mjs';
import * as occurrence from '../lib/zoom-occurrence-v3.mjs';
import * as zoomMeetingResolver from '../lib/zoom-meeting-resolver.mjs';

// Compile the same server functions as the routes, with a deterministic clock and no network.
function load(path, deps, exports) {
  const src = readFileSync(new URL('../lib/' + path, import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
  return Function(...Object.keys(deps), stripTypeScriptTypes(src) + '\nreturn {' + exports + '};')(...Object.values(deps));
}

function fixture(t, {oneOff = false} = {}) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE classes(id,platform_type,status,start_date DEFAULT '2026-12-01',teacher_id DEFAULT 't');
    CREATE TABLE class_slot_teachers(slot_id,teacher_id,created_at);
    CREATE TABLE teachers(id,status);
    CREATE TABLE class_teachers(class_id,teacher_id);
    CREATE TABLE class_weekly_slots(id,class_id,status,platform_type,
      -- Ended before the clock of these tests: only the saved lessons below count, unless a test gives it dates.
      weekday DEFAULT 2,start_date DEFAULT '2026-12-01',end_date DEFAULT '2026-12-01',start_time DEFAULT '09:00',end_time DEFAULT '10:00',assignment_mode DEFAULT 'LEGACY');
    CREATE TABLE class_slot_provider_mappings(slot_id,provider_account_key,external_resource_id,provider,status);
    CREATE TABLE zoom_class_mappings(class_slot_id,class_id,provider_account_key,zoom_meeting_id,zoom_host_id,disposition);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY,account_id,action TEXT NOT NULL,entity_type,entity_id,metadata);
    CREATE TABLE attendance_sessions(lesson_instance_id,class_id,status);
    CREATE TABLE lesson_instances(id TEXT PRIMARY KEY,class_id,class_slot_id,teacher_id,type,status DEFAULT 'ACTIVE',lesson_date,start_time,end_time,
      reason,calendar_sync_enabled,platform_type,substitute_teacher_id,replaces_lesson_id,qr_revision DEFAULT 7,team_assignment DEFAULT 0,updated_at);
    CREATE TABLE zoom_booking_requests(id TEXT PRIMARY KEY,class_id,teacher_id,lesson_type,status,lesson_date,start_time,end_time,
      notes,calendar_sync_enabled,provider_meeting_kind,provider_account_key,provider_meeting_id,reviewed_by_account_id,
      reviewed_at,updated_at,provider_status,approved_lesson_id,original_lesson_id,original_occurrence_date,team_assignment DEFAULT 0);
    INSERT INTO classes(id,platform_type,status) VALUES('c','ZOOM','ACTIVE');
    INSERT INTO teachers VALUES('t','ACTIVE');
    INSERT INTO class_teachers VALUES('c','t');
    INSERT INTO class_weekly_slots(id,class_id,status,platform_type) VALUES('s','c','ACTIVE','ZOOM');
    INSERT INTO class_slot_provider_mappings VALUES('s','ZOOM_ACCOUNT_1','5151','ZOOM','ACTIVE');
    INSERT INTO zoom_class_mappings VALUES('s','c','ZOOM_ACCOUNT_1','5151','host','LINKED');
  `);
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        first() { return statement.get(...params) ?? null; },
        all() { return {results: statement.all(...params)}; },
        run() { return {meta: statement.run(...params)}; },
        batched() { return statement.columns().length ? {...this.all(), meta: {changes: 0}} : {results: [], ...this.run()}; },
      };
    },
    batch(statements) {
      sql.exec('BEGIN');
      try {
        // Like the real adapter, a batch returns the rows of its reads.
        const result = statements.map(s => s.batched());
        sql.exec('COMMIT');
        return result;
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    },
  };
  const provider = oneOff
    ? {id:5151, host_id:'host', type:2, join_url:'https://zoom.us/j/5151',topic:'Trial',timezone:'Asia/Kuala_Lumpur',status:'waiting'}
    : {id:5151, host_id:'host', type:8, join_url:'https://zoom.us/j/5151',topic:'Math',timezone:'Asia/Kuala_Lumpur',
      recurrence:{type:2}, occurrences:[]};
  const writes = [];
  let now = Date.parse('2026-12-14T16:01Z'); // Already Dec 15 MYT.
  // lag: how many reads right after a PATCH still return the pre-PATCH meeting (Zoom shows a move a moment late).
  const controls = { failRead:false, reject:false, lose:false, busy:false, lag:0, staleReads:0, stale:null, pauses:0 };
  const deps = {...zoomMeetingResolver, ...occurrence, getDb:()=>db, Date:class extends Date {static now(){return now;}}};
  const life = load('zoom-lifecycle-v3.ts', deps,'zoomV3Schedule,lockZoomV3Series:lock,zoomV3SeriesLockKey:lockKey');
  const source = load('zoom-extra-source.ts',{...deps,...sharedMeeting,deterministicRegularLessonId},'matchingSlot,noReplacement,loanRules,loanSources,saveSource');
  const service = load('zoom-extra-booking-lifecycle.ts', {
    ...deps,...life,...source,currentMalaysiaDate,workWindow:sharedMeeting.workWindow,
    isZoomProviderAccountKey:k=>k==='ZOOM_ACCOUNT_1', validateZoomBookingInput:()=>{}, zoomV3ExtraTimeBusy:()=>controls.busy,
    getZoomAccessToken:async ()=>'token',
    // No real waiting in tests: a pause between provider reads resolves at once.
    setTimeout:(resolve)=>{ controls.pauses++; resolve(); },
    getZoomMeeting:async () => {
      if (controls.failRead) throw new Error('offline');
      if (controls.staleReads > 0) { controls.staleReads--; return {data:structuredClone(controls.stale)}; }
      return {data:structuredClone(provider)};
    },
    patchZoomMeetingOccurrence:async (account,token,id,occurrenceId,target) => {
      writes.push({account,id,occurrenceId,target});
      if (controls.reject) throw new Error('rate limited');
      if (controls.lag) { controls.stale = structuredClone(provider); controls.staleReads = controls.lag; }
      const item = provider.occurrences.find(r=>r.occurrence_id===occurrenceId);
      Object.assign(item,{start_time:target.startTime,duration:target.duration,occurrence_id:'changed-'+writes.length});
      if (controls.lose) { controls.failRead=true; throw new Error('response lost'); }
    },
    // Whole-meeting PATCH. Only a one-off meeting may receive it.
    updateZoomMeeting:async (account,token,id,input) => {
      writes.push({account,id,meeting:true,target:input});
      if (controls.reject) throw new Error('rate limited');
      Object.assign(provider,{start_time:input.startTime,duration:input.duration});
      if (controls.lose) { controls.failRead=true; throw new Error('response lost'); }
    },
  }, 'approveExtraZoomBooking,resolveExtraZoomSeries,processExtraZoomBooking,processApprovedZoomExtras,recurringExtraIdentity,recurringExtraCommitGuard,verifyRecurringExtraProvider,returnCancelledExtraLoan');
  const get = (query,...args)=>sql.prepare(query).get(...args);
  const receipt = (id='b') => JSON.parse(get("SELECT metadata FROM audit_logs WHERE id=?", 'zoom-extra-move:'+id)?.metadata ?? 'null');
  const regular = (day, time='09', key=day+'-'+time) => {
    sql.prepare(`INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,platform_type)
      VALUES(?,'c','s','t','REGULAR','ACTIVE',?,?,?,'ZOOM')`).run(key,'2026-12-'+day,time+':00',String(+time+1).padStart(2,'0')+':00');
    const start='2026-12-'+day+'T'+time+':00:00+08:00';
    if (oneOff) { provider.start_time ??= new Date(start).toISOString().replace('.000Z','Z'); provider.duration ??= 60; }
    else provider.occurrences.push({occurrence_id:key,start_time:start,duration:60});
  };
  const complete = id => sql.exec(`UPDATE lesson_instances SET status='COMPLETED' WHERE id='${id}'; INSERT INTO attendance_sessions VALUES('${id}','c','CLOSED')`);
  const approve = async (id='b',day='15',start='13:00',end='14:30')=>{
    sql.prepare(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,lesson_date,start_time,end_time,provider_status)
      VALUES(?,'c','t','EXTRA','PENDING',?,?,?,'DISABLED')`).run(id,'2026-12-'+day,start,end);
    await service.approveExtraZoomBooking(db,get('SELECT * FROM zoom_booking_requests WHERE id=?',id),'admin',await service.resolveExtraZoomSeries(db,'c','s'));
  };
  const process = (id='b')=>service.processExtraZoomBooking(db,id);
  const tick = ()=>service.processApprovedZoomExtras(db, async()=>{});
  const at = stamp=>{now=Date.parse('2026-12-'+stamp+':00+08:00');};
  return {sql,db,service,controls,provider,writes,get,receipt,regular,complete,approve,process,tick,at};
}

test('MYT tomorrow is a hard lower bound and a future Regular wins over a completed one',async t=>{
  const h=fixture(t);
  h.regular('14'); h.regular('15','18'); h.regular('16');
  h.sql.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id='14-09'; INSERT INTO attendance_sessions VALUES('14-09','c','CLOSED')");
  const before = h.get("SELECT * FROM lesson_instances WHERE id='16-09'");
  await h.approve();
  const result=await h.process();
  assert.equal(result.joinUrl,h.provider.join_url);
  assert.equal(h.writes[0].occurrenceId,'16-09');
  assert.equal(h.receipt().loan.status,'ON_LOAN');
  h.sql.prepare("UPDATE lesson_instances SET status='COMPLETED' WHERE id=?").run(result.lessonId);
  h.sql.prepare("INSERT INTO attendance_sessions VALUES(?,'c','CLOSED')").run(result.lessonId);
  h.at('15T14:29');await h.tick();assert.equal(h.writes.length,1);
  h.at('15T14:30');await h.tick();await h.tick();
  assert.equal(h.writes.length,2);
  assert.equal(h.writes[1].occurrenceId,'changed-1');
  assert.deepEqual(h.writes[1].target,{startTime:'2026-12-16T09:00:00+08:00',duration:60});
  assert.equal(h.receipt().loan.status,'RESTORED');
  assert.equal(JSON.parse(h.get("SELECT metadata FROM audit_logs WHERE id='zoom-v3-resource:16-09'").metadata).resource.occurrenceId,'changed-2');
  assert.deepEqual(h.get("SELECT * FROM lesson_instances WHERE id='16-09'"),before);
  assert.equal(h.get("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_EXTRA_SOURCE'").n,0);
  // A recurring meeting is only ever moved by occurrence ID.
  assert.ok(h.writes.every(w=>!w.meeting && w.occurrenceId));
});

test('with no future Regular to lend, a completed Regular occurrence moves for good',async t=>{
  const h=fixture(t);
  h.regular('14');h.regular('15','18');h.complete('14-09');
  await h.approve();
  const result=await h.process();
  assert.equal(result.joinUrl,h.provider.join_url);
  assert.deepEqual(h.writes.map(w=>w.occurrenceId),['14-09']);
  assert.equal(h.receipt().loan,undefined);
  assert.equal(h.get("SELECT action FROM audit_logs WHERE id='zoom-extra-move:b'").action,'ZOOM_EXTRA_MOVE');
  h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(result.lessonId);
  await h.service.returnCancelledExtraLoan(h.db,result.lessonId);
  assert.equal(h.writes.length,1,'a permanent move is not a loan and cannot be returned');
  h.at('15T15:30');await h.tick();h.at('16T09:00');await h.tick();
  assert.equal(h.writes.length,1);
});

test('a future Regular claimed by another Extra falls back to a completed occurrence at once',async t=>{
  const h=fixture(t);
  h.regular('14');h.regular('16');h.complete('14-09');
  await h.approve('b2','15','10:00','11:00');await h.process('b2');
  await h.approve('b','15','13:00','14:30');await h.process('b');
  assert.equal(h.receipt('b2').sourceId,'16-09');assert.equal(h.receipt('b2').loan.status,'ON_LOAN');
  assert.equal(h.receipt('b').sourceId,'14-09');assert.equal(h.receipt('b').loan,undefined);
});

test('with neither source the Extra is blocked with a manual meeting notice',async t=>{
  for(const setup of ['none','unfinished']){
    const h=fixture(t);
    h.regular('15','18');
    if(setup==='unfinished'){h.regular('14');h.sql.exec("UPDATE lesson_instances SET status='COMPLETED' WHERE id='14-09'");}
    await h.approve();
    await assert.rejects(h.process(),/Create a Zoom meeting for this Extra manually/);
    assert.equal(h.writes.length,0);assert.equal(h.receipt(),null);
  }
});

test('a one-off meeting is lent whole and moved back by time only',async t=>{
  const h=fixture(t,{oneOff:true});
  h.regular('16');
  await h.approve();
  const result=await h.process();
  assert.equal(result.joinUrl,h.provider.join_url);
  assert.deepEqual(h.writes,[{account:'ZOOM_ACCOUNT_1',id:5151,meeting:true,target:{startTime:'2026-12-15T05:00:00Z',duration:90}}]);
  const lent=h.receipt();
  assert.equal(lent.resource.meetingType,2);assert.equal(lent.resource.occurrenceId,'');
  assert.equal(lent.verifiedOccurrenceId,'');assert.equal(lent.loan.status,'ON_LOAN');
  const identity=await h.service.recurringExtraIdentity(h.db,h.get('SELECT * FROM lesson_instances WHERE id=?',result.lessonId));
  assert.equal(identity.kind,'OK');await h.service.verifyRecurringExtraProvider(h.db,identity);
  h.at('15T15:30');await h.tick();
  assert.deepEqual(h.writes[1],{account:'ZOOM_ACCOUNT_1',id:5151,meeting:true,target:{startTime:'2026-12-16T01:00:00Z',duration:60}});
  assert.equal(h.receipt().loan.status,'RESTORED');
  assert.equal(h.provider.topic,'Trial');assert.equal(h.provider.start_time,'2026-12-16T01:00:00Z');
  // The Regular keeps no lifecycle pointer and its claims are released.
  assert.equal(h.get("SELECT COUNT(*) n FROM audit_logs WHERE id='zoom-v3-resource:16-09'").n,0);
  assert.equal(h.get("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_EXTRA_SOURCE'").n,0);
  assert.ok(h.writes.every(w=>w.meeting));
});

test('a one-off meeting retries an unchanged return and stops on drift',async t=>{
  for(const drift of [true,false]){
    const h=fixture(t,{oneOff:true});
    h.regular('16');await h.approve();await h.process();
    h.controls.reject=true;h.at('15T15:30');await h.tick();await h.tick();
    assert.equal(h.writes.length,2);
    h.controls.reject=false;h.at('15T15:32');
    if(drift)h.provider.topic='Renamed';
    await h.tick();
    assert.equal(h.receipt().loan.status,drift?'NEEDS_REVIEW':'RESTORED');
    assert.equal(h.writes.length,drift?2:3);
  }
});

test('a one-off meeting at another time, or with a lifecycle pointer, is not lent',async t=>{
  for(const reason of ['time','pointer']){
    const h=fixture(t,{oneOff:true});
    h.regular('16');
    if(reason==='time')h.provider.start_time='2026-12-16T02:00:00Z';
    else h.sql.exec("INSERT INTO audit_logs VALUES('zoom-v3-resource:16-09','admin','ZOOM_LIFECYCLE_V3','LESSON_INSTANCE','16-09','{}')");
    await h.approve();
    await assert.rejects(h.process(),/manually/);
    assert.equal(h.writes.length,0);
  }
});

test('a completed one-off meeting moves for good when no future Regular exists',async t=>{
  const h=fixture(t,{oneOff:true});
  h.regular('14');h.complete('14-09');
  await h.approve();await h.process();
  assert.equal(h.writes.length,1);assert.equal(h.writes[0].meeting,true);
  assert.equal(h.receipt().loan,undefined);assert.equal(h.receipt().resource.meetingType,2);
});

test('a meeting without a fixed time is never moved',async t=>{
  const h=fixture(t,{oneOff:true});
  h.regular('16');h.provider.type=3;
  await h.approve();
  await assert.rejects(h.process(),/no fixed lesson time/);
  assert.equal(h.writes.length,0);
});

test('overnight Extra excludes earlier Regular, two Extras cannot share a source',async t=>{
  const h=fixture(t);
  h.regular('16','00'); h.regular('16','01');h.regular('17');h.regular('18');
  await h.approve('b2','16','02:00','03:00');
  h.sql.exec("UPDATE zoom_booking_requests SET updated_at='2026-12-10' WHERE id='b2'");
  await h.approve('b','15','23:00','01:00');
  await h.tick();
  assert.equal(h.receipt('b').sourceId,'18-09');
  assert.equal(h.receipt('b2').sourceId,'17-09');
  assert.deepEqual(h.writes.map(w=>w.occurrenceId),['18-09','17-09']);
});

test('lost response in either direction reconciles by GET without replay',async t=>{
  const h=fixture(t);
  h.regular('16');await h.approve();h.controls.lose=true;
  await assert.rejects(h.process(),/offline/);
  h.controls.failRead=false;await h.tick();assert.equal(h.receipt().loan.status,'ON_LOAN');
  h.at('15T15:30');await h.tick();assert.equal(h.receipt().loan.restore.phase,'MUTATING');
  h.controls.failRead=false;h.at('15T15:32');await h.tick();
  assert.equal(h.receipt().loan.status,'RESTORED');assert.equal(h.writes.length,2);
});

test('unchanged return backs off and retries, drift stops without a second return PATCH',async t=>{
  for(const drift of [true,false]){
    const h=fixture(t);
    h.regular('16');await h.approve();await h.process();
    h.controls.reject=true;h.at('15T15:30');await h.tick();await h.tick();
    assert.equal(h.writes.length,2);
    h.controls.reject=false;h.at('15T15:32');
    if(drift)h.provider.topic='Changed';
    await h.tick();
    assert.equal(h.receipt().loan.status,drift?'NEEDS_REVIEW':'RESTORED');
    assert.equal(h.writes.length,drift?2:3);
  }
});

test('a changed Regular, missing occurrence or elapsed deadline stops provider writes',async t=>{
  for(const reason of ['source','occurrence','deadline']){
    const h=fixture(t);h.regular('16');await h.approve();await h.process();
    if(reason==='source')h.sql.exec("UPDATE lesson_instances SET start_time='08:00' WHERE type='REGULAR'");
    if(reason==='occurrence')h.provider.occurrences=[];
    h.at(reason==='deadline'?'16T09:00':'15T15:30');await h.tick();
    assert.equal(h.receipt().loan.status,'NEEDS_REVIEW');assert.equal(h.writes.length,1);
  }
});

test('pre-start cancellation returns early, Restore queues a fresh selection with the same Extra ID',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.sql.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE type='EXTRA'");
  await h.tick();assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  const identity=await h.service.recurringExtraIdentity(h.db,h.get('SELECT * FROM lesson_instances WHERE id=?',lessonId));
  assert.equal(identity.kind,'OK');await h.service.verifyRecurringExtraProvider(h.db,identity);
  const commit=h.service.recurringExtraCommitGuard(identity,h.db);
  h.db.batch([h.db.prepare("UPDATE lesson_instances SET status='ACTIVE' WHERE type='EXTRA'"),...commit.requeue]);
  assert.equal(h.receipt(),null);await h.tick();
  assert.equal(h.receipt().lessonId,lessonId);assert.equal(h.receipt().loan.status,'ON_LOAN');
  assert.equal(h.writes[2].occurrenceId,'changed-2');
});

test('two overlapping processors can issue just one outbound PATCH',async t=>{
  const h=fixture(t);
  h.regular('16');await h.approve();
  await Promise.allSettled([h.process(),h.process()]);
  await h.tick();
  assert.equal(h.writes.length,1);assert.equal(h.receipt().loan.status,'ON_LOAN');
});

test('pending Replacement, Attendance and cancelled sources are skipped; a legacy Substitute value does not matter',async t=>{
  const h=fixture(t);
  for(const day of ['16','17','18','19','20'])h.regular(day);
  h.sql.exec(`
    INSERT INTO zoom_booking_requests(id,lesson_type,status,original_lesson_id) VALUES('pending','REPLACEMENT','PENDING','16-09');
    INSERT INTO attendance_sessions VALUES('17-09','c','OPEN'),('18-09','c','OPEN');
    UPDATE lesson_instances SET status='CANCELLED' WHERE id='19-09';
    UPDATE lesson_instances SET substitute_teacher_id='other' WHERE id='20-09';
  `);
  await h.approve();await h.process();assert.equal(h.writes[0].occurrenceId,'20-09');
});

test('return safety margin never moves a still-running Extra and allows a same-day return',async t=>{
  const h=fixture(t);h.regular('16','09');await h.approve('b','16','07:00','08:50');await h.process();
  h.at('16T08:49');await h.tick();assert.equal(h.writes.length,1);
  h.at('16T08:50');await h.tick();assert.equal(h.receipt().loan.status,'RESTORED');
});


for (const oneOff of [false,true]) test(`manual Cancel during an Extra returns its loan immediately (${oneOff ? 'one-off' : 'recurring'})`,async t=>{
  const h=fixture(t,{oneOff});
  h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T13:30'); // Already started, still one hour before the scheduled end.
  await h.service.returnCancelledExtraLoan(h.db,lessonId);
  await h.tick();
  assert.equal(h.writes.length,1,'an ACTIVE Extra must not be returned early');
  h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  await h.service.returnCancelledExtraLoan(h.db,lessonId);
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  assert.equal(h.writes.length,2);
  const returned=h.writes[1];
  if(oneOff){
    assert.equal(returned.meeting,true);
    assert.deepEqual(returned.target,{startTime:'2026-12-16T01:00:00Z',duration:60});
  }else{
    assert.equal(returned.occurrenceId,'changed-1');
    assert.deepEqual(returned.target,{startTime:'2026-12-16T09:00:00+08:00',duration:60});
    assert.equal(JSON.parse(h.get("SELECT metadata FROM audit_logs WHERE id='zoom-v3-resource:16-09'").metadata).resource.occurrenceId,'changed-2');
  }
  assert.equal(h.get("SELECT status FROM lesson_instances WHERE id=?",lessonId).status,'CANCELLED');
  assert.equal(h.get("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_EXTRA_SOURCE'").n,0);
  await h.service.returnCancelledExtraLoan(h.db,lessonId);await h.tick();
  assert.equal(h.writes.length,2,'repeat Cancel or cron must not PATCH twice');
});

test('cron returns an already-cancelled running Extra if the immediate job is missed',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T13:15');h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  await h.tick();
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  assert.equal(h.writes.length,2);
  await h.tick();assert.equal(h.writes.length,2);
});

test('overlapping Cancel job and cron return a cancelled loan just once',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T13:15');h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  await Promise.allSettled([h.service.returnCancelledExtraLoan(h.db,lessonId),h.tick()]);
  await h.tick();
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  assert.equal(h.writes.length,2);
  assert.equal(JSON.parse(h.get("SELECT metadata FROM audit_logs WHERE id='zoom-v3-lock:ZOOM_ACCOUNT_1:5151'").metadata).owner,null);
});

test('a cancelled Extra is confirmed back in the same run when Zoom shows the move a moment late',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T10:00');h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  h.controls.lag=2;
  await h.service.returnCancelledExtraLoan(h.db,lessonId);
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  assert.equal(h.writes.length,2);
  assert.ok(h.controls.pauses>0);
  assert.equal(h.receipt().loan.warning,undefined);
});

test('a slow Zoom view is verified on the next minute without waiting for the retry backoff or a second PATCH',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T10:00');h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  h.controls.lag=50;
  await h.service.returnCancelledExtraLoan(h.db,lessonId);
  assert.equal(h.receipt().loan.status,'RESTORING');
  assert.equal(h.receipt().loan.restore.phase,'MUTATING');
  // Zoom now shows the move. One minute later the cron verifies by GET only.
  h.controls.staleReads=0;h.controls.lag=0;h.at('15T10:01');await h.tick();
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
  assert.equal(h.writes.length,2);
});

test('while Zoom still shows the old time, the backoff still holds back a second return PATCH',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();const {lessonId}=await h.process();
  h.at('15T10:00');h.sql.prepare("UPDATE lesson_instances SET status='CANCELLED' WHERE id=?").run(lessonId);
  h.controls.reject=true;
  await h.service.returnCancelledExtraLoan(h.db,lessonId);
  h.controls.reject=false;
  h.at('15T10:01');await h.tick();
  assert.equal(h.writes.length,2);
  assert.equal(h.receipt().loan.status,'RESTORING');
  h.at('15T10:02');await h.tick();
  assert.equal(h.writes.length,3);
  assert.equal(h.receipt().loan.status,'RETURNED_EARLY');
});

test('an approved Extra is published in the same run when Zoom shows the borrow a moment late',async t=>{
  const h=fixture(t);h.regular('16');await h.approve();
  h.controls.lag=2;
  const result=await h.process();
  assert.ok(result?.lessonId);
  assert.equal(h.receipt().loan.status,'ON_LOAN');
  assert.equal(h.writes.length,1);
});

test('a second Extra, while the first is still on loan and not cancelled, borrows the lesson before the last',async t=>{
  const h=fixture(t);h.regular('16');h.regular('17');h.regular('18');
  await h.approve('b','15','13:00','14:30');await h.process('b');
  await h.approve('b2','15','16:00','17:00');await h.process('b2');
  assert.equal(h.receipt('b').sourceId,'18-09');assert.equal(h.receipt('b').loan.status,'ON_LOAN');
  assert.equal(h.receipt('b2').sourceId,'17-09');assert.equal(h.receipt('b2').loan.status,'ON_LOAN');
  assert.deepEqual(h.writes.map(w=>w.occurrenceId),['18-09','17-09']);
});

test('the review email names the class and time in plain words, only for an active Class and until the Regular is over',async t=>{
  const h=fixture(t);h.sql.exec("ALTER TABLE classes ADD COLUMN name; UPDATE classes SET name='Math'");
  h.regular('16');await h.approve();await h.process();
  const sent=[],tick=()=>h.service.processApprovedZoomExtras(h.db,async()=>{},async(...args)=>{sent.push(args);});
  h.controls.failRead=true;h.at('16T09:00');
  h.sql.exec("UPDATE classes SET status='ARCHIVED'");await tick();
  assert.equal(h.receipt().loan.status,'ON_LOAN');assert.deepEqual(sent,[]);
  h.sql.exec("UPDATE classes SET status='ACTIVE'");await tick();
  assert.equal(h.receipt().loan.status,'NEEDS_REVIEW');
  assert.deepEqual(sent,[['b','16 Dec 2026, 9:00 am','Math']]);
  h.sql.exec("UPDATE classes SET status='ARCHIVED'");await tick();
  h.sql.exec("UPDATE classes SET status='ACTIVE'");h.at('16T10:00');await tick();
  assert.equal(sent.length,1);
});

test('an archived Class keeps its loan untouched; after Restore a lesson that Zoom already shows at home ends the loan without a PATCH',async t=>{
  const h=fixture(t);h.sql.exec("ALTER TABLE classes ADD COLUMN name");
  h.regular('17');await h.approve();await h.process();
  const writes=h.writes.length,receipt=h.receipt();
  // What Archive does on Zoom, and the cron while the Class is archived.
  Object.assign(h.provider.occurrences[0],{start_time:'2026-12-17T09:00:00+08:00',duration:60,occurrence_id:'home'});
  h.sql.exec("UPDATE classes SET status='ARCHIVED'");
  h.at('15T17:30');await h.tick();
  assert.deepEqual(h.receipt(),receipt);
  h.sql.exec("UPDATE classes SET status='ACTIVE'");await h.tick();
  assert.equal(h.receipt().loan.status,'RESTORED',JSON.stringify(h.receipt().loan));
  assert.equal(h.receipt().loan.restore.verifiedOccurrenceId,'home');
  assert.equal(h.writes.length,writes);
  assert.equal(h.get("SELECT COUNT(*) n FROM audit_logs WHERE action='ZOOM_EXTRA_SOURCE'").n,0);
});

test('a Teaching Team Extra request is approved into a Teaching Team Extra with no single Teacher',async t=>{
  const h=fixture(t);
  h.regular('16');
  h.sql.prepare(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,team_assignment,lesson_type,status,lesson_date,start_time,end_time,provider_status)
    VALUES('team','c',NULL,1,'EXTRA','PENDING','2026-12-15','13:00','14:30','DISABLED')`).run();
  await h.service.approveExtraZoomBooking(h.db,h.get("SELECT * FROM zoom_booking_requests WHERE id='team'"),'admin',await h.service.resolveExtraZoomSeries(h.db,'c','s'));
  const result=await h.process('team');
  assert.ok(result.lessonId);
  const lesson=h.get('SELECT teacher_id,team_assignment,type,status FROM lesson_instances WHERE id=?',result.lessonId);
  assert.deepEqual({...lesson},{teacher_id:null,team_assignment:1,type:'EXTRA',status:'ACTIVE'});
  assert.equal(h.receipt('team').loan.status,'ON_LOAN');
});

// Owner decisions 2026-12-23 and 2026-12-25: an Extra asks for no Weekly Slot. One Class has one Zoom meeting, so
// the Extra borrows the last Regular on that meeting, whichever Weekly Slot that Regular belongs to.
function secondSlot(h, {sameMeeting = true, linked = true} = {}) {
  h.sql.exec("INSERT INTO class_weekly_slots(id,class_id,status,platform_type) VALUES('s2','c','ACTIVE','ZOOM')");
  if (!linked) return;
  if (sameMeeting) h.sql.exec("INSERT INTO class_slot_provider_mappings VALUES('s2','ZOOM_ACCOUNT_1','zoom-series:5151:slot:s2','ZOOM','ACTIVE')");
  else {
    h.sql.exec("INSERT INTO class_slot_provider_mappings VALUES('s2','ZOOM_ACCOUNT_1','6262','ZOOM','ACTIVE')");
    h.sql.exec("INSERT INTO zoom_class_mappings VALUES('s2','c','ZOOM_ACCOUNT_1','6262','host','LINKED')");
  }
}
const extraRequest = {class_id:'c',lesson_date:'2026-12-15',start_time:'13:00',end_time:'14:30'};

test('without a Weekly Slot, an Extra borrows the last Regular across the Class meeting',async t=>{
  const h=fixture(t);
  secondSlot(h);
  h.regular('15','18');
  h.sql.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,platform_type) VALUES('16-12','c','s2','t','REGULAR','ACTIVE','2026-12-16','12:00','13:00','ZOOM')");
  h.provider.occurrences.push({occurrence_id:'16-12',start_time:'2026-12-16T12:00:00+08:00',duration:60});
  const series=await h.service.resolveExtraZoomSeries(h.db,'c',undefined,extraRequest);
  assert.deepEqual(series,{slotId:'s2',account:'ZOOM_ACCOUNT_1',meetingId:'5151',hostId:'host'});
  h.sql.prepare(`INSERT INTO zoom_booking_requests(id,class_id,teacher_id,lesson_type,status,lesson_date,start_time,end_time,provider_status)
    VALUES('b','c','t','EXTRA','PENDING','2026-12-15','13:00','14:30','DISABLED')`).run();
  await h.service.approveExtraZoomBooking(h.db,h.get("SELECT * FROM zoom_booking_requests WHERE id='b'"),'admin',series);
  await h.process();
  assert.equal(h.writes[0].occurrenceId,'16-12');
  // A later last lesson on the other Weekly Slot is taken instead.
  h.regular('18');
  assert.equal((await h.service.resolveExtraZoomSeries(h.db,'c',undefined,{...extraRequest,lesson_date:'2026-12-16',start_time:'15:00',end_time:'16:00'})).slotId,'s');
});

test('without a Weekly Slot, two different Zoom meetings block the Extra and an unlinked Zoom slot is left out',async t=>{
  const blocked=fixture(t);
  secondSlot(blocked,{sameMeeting:false});
  await assert.rejects(blocked.service.resolveExtraZoomSeries(blocked.db,'c',undefined,extraRequest),/more than one Zoom meeting/);
  const unlinked=fixture(t);
  secondSlot(unlinked,{linked:false});
  assert.equal((await unlinked.service.resolveExtraZoomSeries(unlinked.db,'c',undefined,extraRequest)).slotId,'s');
});

test('the last lesson of the schedule has no row yet: the loan writes it, and waits while the worker still has to move it',async t=>{
  const h=fixture(t);
  h.sql.exec("UPDATE class_weekly_slots SET weekday=3,start_date='2026-12-16',end_date='2027-06-02'");
  h.regular('16');
  h.provider.occurrences.push({occurrence_id:'last',start_time:'2027-06-02T08:00:00+08:00',duration:60});
  const state={time:'08:00',duration:60,dates:['2026-12-16','2027-06-02'],slots:[{slotId:'s',weekday:3,time:'09:00',duration:60,startDate:'2026-12-16',endDate:'2027-06-02'}],done:[],skipped:[]};
  h.sql.prepare("INSERT INTO audit_logs(id,action,metadata) VALUES('zoom-occurrence-override:ZOOM_ACCOUNT_1:5151','ZOOM_OCCURRENCE_OVERRIDE',?)").run(JSON.stringify(state));
  await h.approve();
  assert.equal(await h.process(),null);
  assert.equal(h.writes.length,0,'it does not take the near lesson meanwhile');
  h.provider.occurrences[1].start_time='2027-06-02T09:00:00+08:00';
  await h.process();
  assert.deepEqual(h.writes.map(w=>w.occurrenceId),['last']);
  const row=h.get("SELECT * FROM lesson_instances WHERE id='regular:c:s:2027-06-02'");
  assert.deepEqual([row.type,row.lesson_date,row.start_time,row.teacher_id],['REGULAR','2027-06-02','09:00','t']);
  assert.equal(h.receipt().sourceId,row.id);
});
test('the last lesson has a saved occurrence ID and time that Zoom replaced: the Extra borrows it as it is now',async t=>{
  const h=fixture(t);
  h.regular('16');
  h.provider.occurrences[0].occurrence_id='16-new';
  h.sql.prepare("INSERT INTO audit_logs VALUES('zoom-v3-resource:16-09','admin','ZOOM_LIFECYCLE_V3','LESSON_INSTANCE','16-09',?)")
    .run(JSON.stringify({resource:{account:'ZOOM_ACCOUNT_1',meetingId:'5151',hostId:'host',joinUrl:h.provider.join_url,occurrenceId:'16-old'},schedule:{startTime:'2026-12-16T08:00:00+08:00',duration:60},cancelled:false}));
  await h.approve();
  await h.process();
  assert.deepEqual(h.writes.map(w=>w.occurrenceId),['16-new']);
  assert.equal(h.receipt().resource.occurrenceId,'16-new');
});
