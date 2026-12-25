import {seedLegacyDeletedRegular} from './legacy-zoom-cancel.mjs';
import * as classFeedback from '../../lib/class-lifecycle-feedback.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crossAccountFixture, strip } from './cross-account-runtime.mjs';
import { compile } from './route-runtime.mjs';
import * as security from '../../lib/password-security.mjs';
import * as permissions from '../../lib/zoom-schedule-permissions.mjs';
import * as scheduling from '../../lib/zoom-scheduling.mjs';
import * as replacement from '../../lib/zoom-replacement-booking.mjs';
import * as occupancy from '../../lib/zoom-account-occupancy.mjs';
import * as recurrence from '../../lib/zoom-recurrence.mjs';
import * as lifecycle from '../../lib/zoom-class-lifecycle.mjs';
import * as importModel from '../../lib/zoom-import.mjs';
import * as accounts from '../../lib/zoom-provider-accounts.mjs';
import * as projection from '../../lib/zoom-schedule-projection.mjs';
import { ZoomTokenCache } from '../../lib/zoom-token-cache.mjs';
import { shouldReconcileZoomSlot } from '../../lib/zoom-slot-reconciliation.mjs';
import { mapWithConcurrency } from '../../lib/bounded-concurrency.mjs';
import * as migrationCenter from '../../lib/zoom-migration-center.mjs';
const read = name => readFile(new URL(`../../${name}`, import.meta.url), 'utf8');
const [authSource, zoomSource, syncSource, oneOffSource, appSource, scheduleSource, importSource, migrationCenterSource] = await Promise.all([
  'lib/server-auth.ts', 'lib/zoom-api.ts', 'lib/zoom-class-sync.ts', 'lib/zoom-one-off-booking.ts', 'app/api/app/route.ts', 'app/api/zoom-schedule/route.ts', 'app/api/zoom-import/route.ts', 'app/api/zoom-migration-center/route.ts',
].map(read));

export async function zoomRepairFixture(t, postgres = false, v3 = false, notifications = {}) {
  const h = await crossAccountFixture(t, postgres);
  const auth = compile(strip(authSource), { env: {}, getDatabase: () => h.db, ...security }, 'return {getUser,requireUser,createTeacherViewCookie};');
  await h.exec("UPDATE teachers SET zoom_scheduling_enabled=1 WHERE id IN ('qa-junwei','qa-ngck','qa-outsider')");
  await h.exec("UPDATE classes SET platform_type='ZOOM',name='QA Zoom',subject='Math' WHERE id='qa-fixed'");
  await h.exec("UPDATE class_weekly_slots SET platform_type='ZOOM',start_time='09:00',end_time='10:00' WHERE id='qa-fixed-slot'");
  await h.exec("UPDATE lesson_instances SET start_time='09:00',end_time='10:00' WHERE id='qa-fixed-occ'");
  const base = h.deps.addDays(h.today, 3), date = new Date(`${base}T00:00:00Z`).getUTCDay() === 0 ? h.deps.addDays(base, -1) : base, weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('qa-zoom-sibling-slot','qa-fixed',?,?,'12:00','13:00','TEAM','ZOOM')", [weekday, date]);
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES('qa-zoom-source','qa-fixed','qa-fixed-slot','qa-junwei','REGULAR','ACTIVE',?,'09:00','10:00',0),('qa-zoom-sibling','qa-fixed','qa-zoom-sibling-slot',NULL,'REGULAR','ACTIVE',?,'12:00','13:00',0)", [date, date]);
  const meetings = new Map(), calls = [];
  const usersByAccount = new Map();
  const hostEmails = { 1: 'onlinezoomtuition@gmail.com', 2: 'onlinezoomtuition02@gmail.com',
    3: 'onlinezoomtuition03@gmail.com', 4: 'onlinezoomtuition02@gmail.com' };
  let failure = null, nextMeetingId = 7000, losePatchResponse = false, lost = null, hook = null;
  for (const [slot, account, time] of [['qa-fixed-slot','ZOOM_ACCOUNT_1','09:00'], ['qa-zoom-sibling-slot','ZOOM_ACCOUNT_2','12:00']]) {
    await h.exec("INSERT INTO class_slot_provider_mappings(id,slot_id,provider,provider_account_key,external_resource_id,status)VALUES(?,?,'ZOOM',?,'5151','ACTIVE')", [`map-${slot}`, slot, account]);
    await h.exec("INSERT INTO zoom_class_mappings(provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id,zoom_topic_snapshot,disposition,reconciliation_state)VALUES(?,'5151','qa-fixed',?,'qa-host','QA Zoom · Math','LINKED','MATCHED')", [account, slot]);
    meetings.set(`${account}:5151`, {id:5151, join_url:'https://zoom.us/j/5151?pwd=qa', host_id:'qa-host',topic:'QA Zoom · Math',type:8,timezone:'Asia/Kuala_Lumpur',start_time:`${date}T${time}:00+08:00`,duration:60,recurrence:{type:2,repeat_interval:1,weekly_days:'2,4',end_times:20},occurrences:[{occurrence_id:`${account}-occ`,start_time:`${date}T${time}:00+08:00`,duration:60,status:'available'}]});
  }
  function populateOccurrences(meeting) {
    const start = new Date(/[Zz]|[+-]\d\d:\d\d$/.test(meeting.start_time) ? meeting.start_time : `${meeting.start_time}+08:00`);
    const days = String(meeting.recurrence.weekly_days).split(',').map(Number);
    meeting.occurrences = [];
    for (let offset=0; meeting.occurrences.length < Number(meeting.recurrence.end_times ?? 50) && offset < 365; offset++) {
      const day = new Date(start); day.setUTCDate(day.getUTCDate()+offset);
      const localDay = new Date(day.getTime()+8*60*60*1000).getUTCDay()+1;
      if (days.includes(localDay)) meeting.occurrences.push({occurrence_id:`qa-${meeting.id}-${offset}`,start_time:day.toISOString(),duration:meeting.duration,status:'available'});
    }
  }
  // Observed on real Zoom (staging, December 2026): a series PATCH that only extends the range keeps every
  // occurrence as it is, moved ones included, and appends the new dates. A weekday or time change rebuilds all.
  let keepMoved = false;
  function keepExisting(meeting, was) {
    const clock = value => new Date(/[Zz]|[+-]\d\d:\d\d$/.test(value) ? value : `${value}+08:00`).toISOString().slice(11,16);
    const count = Number(was.recurrence?.end_times);
    if (String(was.recurrence?.weekly_days) !== String(meeting.recurrence.weekly_days) || clock(was.start_time) !== clock(meeting.start_time)
      || was.duration !== meeting.duration || Number(meeting.recurrence.end_times) < count) return;
    meeting.occurrences = [...was.occurrences, ...meeting.occurrences.slice(count)];
  }
  const fetch = async (url, init = {}) => {
    const target = new URL(url), method = init.method ?? 'GET';
    if (target.pathname === '/oauth/token') return Response.json({access_token:`qa-token-${new URLSearchParams(init.body).get('account_id')}`,expires_in:3600});
    const authorization = new Headers(init.headers).get('authorization');
    const slot = authorization?.match(/^Bearer qa-token-account-([1234])$/)?.[1];
    assert.ok(slot, 'Zoom API requires an account-qualified token');
    const account = `ZOOM_ACCOUNT_${slot}`;
    calls.push({account,method,path:target.pathname,query:target.search,body:init.body ? JSON.parse(init.body) : null,cache:init.cache});
    await hook?.({account,method,path:target.pathname,query:target.search});
    // A failure rule may return {status, code} to simulate a specific Zoom rejection.
    const failed = failure?.({account,method,path:target.pathname});
    if (failed) return Response.json({code:failed.code ?? 400,message:'QA simulated provider failure'}, {status:failed.status ?? 502});
    if (target.pathname === '/v2/users') return Response.json({users:usersByAccount.get(account) ?? [{id:'qa-host',type:2,email:hostEmails[slot]}]});
    const host = /^\/v2\/users\/([^/]+)\/meetings$/.exec(target.pathname)?.[1];
    if (host) {
      if (method === 'GET') return Response.json({meetings:[...meetings.entries()].filter(([key, meeting])=>key.startsWith(account+':') && meeting.host_id===host).map(([,meeting])=>meeting)});
      const input = JSON.parse(init.body), meeting = {...input,start_time:new Date(/[Zz]|[+-]\d\d:\d\d$/.test(input.start_time)?input.start_time:input.start_time+'+08:00').toISOString(),id:++nextMeetingId,host_id:host};
      if (input.type === 8) populateOccurrences(meeting);
      meeting.join_url=`https://zoom.us/j/${meeting.id}`;
      meetings.set(`${account}:${meeting.id}`, meeting);
      if(lost==='POST'){lost=null;throw new Error('Synthetic lost POST response');}
      return Response.json(meeting, {status:201});
    }
    const id = target.pathname.match(/^\/v2\/meetings\/(\d+)$/)?.[1];
    if (id) {
      const meeting = meetings.get(`${account}:${id}`);
      if (!meeting) return Response.json({code:3001,message:'QA missing meeting'}, {status:404});
      if (method === 'PATCH') { const occurrenceId=target.searchParams.get('occurrence_id'); if(occurrenceId){const row=meeting.occurrences.find(row=>row.occurrence_id===occurrenceId);assert.ok(row,'precise occurrence must exist');const input=JSON.parse(init.body);/* Like real Zoom: an occurrence start_time is read as wall-clock time in the meeting's timezone, any Z or offset ignored. */Object.assign(row,input,input.start_time?{start_time:String(input.start_time).replace(/\.\d+/,'').replace(/([Zz]|[+-]\d\d:\d\d)$/,'')+'+08:00'}:{});delete row.timezone;}else {const input=JSON.parse(init.body),was=structuredClone(meeting);Object.assign(meeting,input);if(input.recurrence){populateOccurrences(meeting);if(keepMoved)keepExisting(meeting,was);}} if (losePatchResponse) { losePatchResponse=false; return Response.json({code:500,message:'Synthetic response lost after PATCH'}, {status:502}); } return new Response(null,{status:204}); }
      if (method === 'DELETE') { const occurrenceId=target.searchParams.get('occurrence_id'); if(occurrenceId)meeting.occurrences=meeting.occurrences.filter(row=>row.occurrence_id!==occurrenceId);else meetings.delete(`${account}:${id}`); if(lost==='DELETE'){lost=null;throw new Error('Synthetic lost DELETE response');} return new Response(null,{status:204}); }
      assert.equal(init.cache, 'no-store');
      return Response.json(meeting);
    }
    throw new Error(`Unexpected fake Zoom call: ${method} ${target.pathname}`);
  };
  const zoom = compile(strip(zoomSource), {env:{ZOOM_ACCOUNT_1_HOST_EMAIL:hostEmails[1],ZOOM_ACCOUNT_3_HOST_EMAIL:hostEmails[3],ZOOM_ACCOUNT_4_HOST_EMAIL:hostEmails[4],ZOOM_LIFECYCLE_V3:v3?'true':undefined,ZOOM_ACCOUNT_ID:'account-1',ZOOM_CLIENT_ID:'qa-client',ZOOM_CLIENT_SECRET:'qa-secret',ZOOM_ACCOUNT_2_ACCOUNT_ID:'account-2',ZOOM_ACCOUNT_2_CLIENT_ID:'qa-client-2',ZOOM_ACCOUNT_2_CLIENT_SECRET:'qa-secret-2',ZOOM_ACCOUNT_3_ACCOUNT_ID:'account-3',ZOOM_ACCOUNT_3_CLIENT_ID:'qa-client-3',ZOOM_ACCOUNT_3_CLIENT_SECRET:'qa-secret-3',ZOOM_ACCOUNT_4_ACCOUNT_ID:'account-4',ZOOM_ACCOUNT_4_CLIENT_ID:'qa-client-4',ZOOM_ACCOUNT_4_CLIENT_SECRET:'qa-secret-4'},ZoomTokenCache,fetch}, 'return {getZoomAccessToken,resolveZoomMeetingHost,ZoomHostConfigurationError,getZoomMeeting,updateZoomMeeting,createZoomMeeting,deleteZoomMeeting,deleteZoomMeetingOccurrence,listZoomUsers,listZoomMeetings,ZOOM_ACCOUNT_1,ZOOM_ACCOUNT_2,ZoomApiError,zoomLifecycleV3Enabled,patchZoomMeetingOccurrence};');
  const sync = compile(strip(syncSource), {...classFeedback,...h.deps,...zoom,...recurrence,...lifecycle,...importModel,shouldReconcileZoomSlot}, 'return {prepareZoomClassImport,reconcileZoomClassSlots,syncUpperLessons,advanceSharedPeriods,runZoomAccountMigrations,recoverTarranZoomHost,recoverCreatedZoomHost,ZoomMigrationError,syncZoomClassMeetingNames,safeReconcileZoomClassMeeting,removeZoomClassOccurrence,restoreZoomClassOccurrence};');
  const oneOff = compile(strip(oneOffSource), {...h.deps,...zoom}, 'return {createOrVerifyZoomBookingMeeting,savedZoomReplacementHost};');
  const deps = {...classFeedback,...h.deps,...auth,...zoom,...sync,...oneOff,...permissions,...scheduling,...replacement,...occupancy,...accounts,...projection,...importModel,mapWithConcurrency};
  const app = compile(strip(appSource), deps, 'return {POST,GET};');
  const scheduleDeps = { ...deps, notifyPendingZoomBooking: async () => {}, notifyApprovedZoomBooking: async () => {}, notifyRejectedZoomBooking: async () => {}, emailConfigurationIssue: () => null, ...notifications }; delete scheduleDeps.addDays;
  const schedule = compile(strip(scheduleSource), scheduleDeps, 'return {POST,GET,approvalOriginalLesson,processApprovedZoomExtras};');
  const bookReplacement=compile(strip(await read('lib/zoom-replacement-booking-lifecycle.ts')),{...deps,...lifecycle},'return bookZoomReplacement;');
  const imports = compile(strip(importSource), deps, 'return {POST,GET};');
  const migrations = compile(strip(migrationCenterSource), {...deps,...migrationCenter}, 'return {POST,GET};');
  const teacherView = async actor => {
    const cookie = await auth.createTeacherViewCookie(h.request('qa-admin','/api/auth/teacher-view'), `qa-${actor}`);
    return `${h.cookies['qa-admin']}; ${cookie.split(';')[0]}`;
  };
  const call = async (actor, route, body, cookie = h.cookies[actor]) => {
    const req = new Request(`https://qa.local/api/${route}?weekStart=${date}`, {method:body?'POST':'GET',headers:{cookie:cookie??'',...(body?{'content-type':'application/json',origin:'https://qa.local'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const handlers = route === 'app' ? app : route === 'zoom-import' ? imports : route === 'zoom-migration-center' ? migrations : schedule;
    const response = await handlers[body?'POST':'GET'](req);
    return {status:response.status,body:await response.json()};
  };
  const legacyProvider=compile(strip(await read('lib/zoom-restore-provider.ts')),deps,'return {cancelRestoredZoomProvider};');
  const legacyCancel=id=>seedLegacyDeletedRegular(h.db,{...legacyProvider,...sync},id);
  return {...h,routeDeps:deps,extra:schedule,legacyCancel,auth,app,schedule,imports,sync,zoom,bookReplacement,calls,meetings,usersByAccount,date,teacherView,call, updateTeacher:enabled=>h.call('qa-admin',{action:'edit_teacher',teacherId:'qa-ngck',englishName:'NG CHUN KIAT',email:'qa-ngck@example.test',zoomSchedulingEnabled:enabled}),fail:fn=>{failure=fn;},keepMoved:()=>{keepMoved=true;},losePatchResponse:()=>{losePatchResponse=true;},loseResponse:method=>{lost=method;},hook:fn=>{hook=fn;},identity:()=>h.exec('SELECT provider_account_key,zoom_meeting_id,class_id,class_slot_id,zoom_host_id FROM zoom_class_mappings ORDER BY provider_account_key,zoom_meeting_id')};
}
