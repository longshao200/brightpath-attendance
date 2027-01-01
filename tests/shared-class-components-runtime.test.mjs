import { homePageSource } from './support/app-source.mjs';
import {beginUpdateMutation} from '../lib/teacher-update-client.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { component,hooks,elements,text,primitives } from './support/component-runtime.mjs';
import { initialLessonCalendarSync } from '../lib/lesson-calendar-preference.mjs';
import { classDetailLessonAccess } from '../lib/class-detail-lessons.mjs';
const page=homePageSource();
const klass={id:'class',teacher_id:'alice',status:'ACTIVE',start_time:'10:00',end_time:'11:00',platform_type:'GOOGLE_MEET'};
const teachers=[{id:'alice',english_name:'Alice',status:'ACTIVE',calendar_connected:1,calendar_sync_default_enabled:1},{id:'bob',english_name:'Bob',status:'ACTIVE',calendar_connected:1,calendar_sync_default_enabled:1},{id:'disabled',english_name:'Disabled',status:'DISABLED'},{id:'outsider',english_name:'Outsider',status:'ACTIVE'}];
const members=[{class_id:'class',teacher_id:'alice'},{class_id:'class',teacher_id:'bob'},{class_id:'class',teacher_id:'disabled'}];
const lesson={class_id:'class',occurrence_id:'exact',occurrence_key:'instance:exact',type:'REGULAR',teacher_id:'alice',teacher_name:'Alice',lesson_date:'2026-10-11',start_time:'10:00',end_time:'11:00',occurrence_status:'ACTIVE',attendance_state:'UPCOMING'};
function schedule(who){
 const source=page.slice(page.indexOf('function ScheduleLessonDialog'),page.indexOf('function ManageEnrolmentDialog'));const state=hooks(),saved=[];
 class Form {constructor(){this.rows=[['lessonDate','2026-10-12'],['startTime','10:00'],['endTime','11:00'],['calendarSyncEnabled','true']];}[Symbol.iterator](){return this.rows[Symbol.iterator]();}}
 const render=component(source,{...primitives(source),...state,getMalaysiaDefaults:()=>({date:'2026-10-09'}),initialLessonCalendarSync,TEAM_TEACHER_CHOICE:'__team',FormData:Form,ApiError:class extends Error{}},'ScheduleLessonDialog');
 const props={classRow:klass,data:{user:who,teachers,classTeachers:members,upcoming:[lesson]},submit:async payload=>saved.push(payload),close(){}};
 return{render(){state.reset();return render(props);},saved};
}
for(const role of ['MAIN_ADMIN','TEACHER']) test(`actual Add Schedule ${role}: empty required Teacher, only ACTIVE saved team, explicit B persisted`,async()=>{
 const h=schedule({role,teacherId:'alice'});let tree=h.render();const label=elements(tree).find(node=>node.type==='label'&&text(node).startsWith('Select Teacher'));
 const select=elements(label).find(node=>node.type==='Select');assert.equal(select.props.value,'');const options=elements(label).filter(node=>node.type==='SelectItem');assert.deepEqual(options.map(row=>row.props.value),['__team','alice','bob']);
 let form=elements(tree).find(node=>node.type==='form');await form.props.onSubmit({preventDefault(){},currentTarget:{}});assert.equal(h.saved.length,0);assert.match(text(h.render()),/Select Teacher for this lesson/);
 select.props.onValueChange('bob');tree=h.render();const original=elements(tree).find(node=>node.type==='Select' && elements(node).some(child=>child.props?.placeholder==='Select the lesson being replaced'));original.props.onValueChange('exact');
 tree=h.render();form=elements(tree).find(node=>node.type==='form');await form.props.onSubmit({preventDefault(){},currentTarget:{}});assert.equal(h.saved.length,1);assert.equal(h.saved[0].teacherId,'bob');assert.equal(h.saved[0].originalOccurrenceId,'exact');assert.equal(h.saved[0].originalOccurrenceDate,'2026-10-11');
});
const actionsSource=page.slice(page.indexOf('  function lessonActions('),page.indexOf('  return (',page.indexOf('  function lessonActions(')));
for(const mode of ['FIXED','TEAM'])for(const type of ['REGULAR','EXTRA','REPLACEMENT']) test(`actual Class Detail ${mode}/${type}: B operates A's occurrence, Cancel replaces pencil/reschedule`,()=>{
 let cancelled,started;const row={...lesson,type,class_slot_id:'slot'};
 const access=target=>classDetailLessonAccess(target,{role:'TEACHER',teacherId:'bob',zoomSchedulingEnabled:true},klass,{id:'slot',assignment_mode:mode},members,teachers);
 const actions=component(actionsSource,{...primitives(actionsSource),lessonAccess:access,busy:'',start:(lesson,mode)=>{started={lesson,mode};},setCancelLessonTarget:target=>{cancelled=target;},linkedReplacement:()=>undefined},'lessonActions');
 const upcoming=actions(row,'UPCOMING');assert.equal(text(upcoming),' Cancel Lesson');upcoming.props.onClick();assert.equal(cancelled,row);
 const available=actions(row,'AVAILABLE');elements(available).find(node=>node.type==='Button'&&text(node).includes('Start QR')).props.onClick();assert.deepEqual(started,{lesson:row,mode:undefined});
 const ended=actions(row,'NOT_RECORDED');
 // Approved 2026-11-17: an ended Replacement without Attendance also offers Cancel Lesson; other types keep the single Manual action.
 const manual=type==='REPLACEMENT'?elements(ended).find(node=>node.type==='Button'&&text(node).includes('Manual Attendance')):ended;manual.props.onClick();assert.deepEqual(started,{lesson:row,mode:'MANUAL'});
 if(type==='REPLACEMENT'){cancelled=undefined;elements(ended).find(node=>node.type==='Button'&&text(node).includes('Cancel Lesson')).props.onClick();assert.equal(cancelled,row);}
 else assert.doesNotMatch(text(ended),/Cancel Lesson/);
 assert.doesNotMatch(text([upcoming,available,ended]),/Substitute|Take Lesson|Assigned teacher only|Reschedule|Edit lesson/);
});
test('actual Class Detail denies unrelated Teacher even with legacy Substitute field',()=>{
 const row={...lesson,substitute_teacher_id:'outsider'};
 const actions=component(actionsSource,{...primitives(actionsSource),lessonAccess:target=>classDetailLessonAccess(target,{role:'TEACHER',teacherId:'outsider'},klass,undefined,members,teachers)},'lessonActions');
 assert.equal(actions(row,'UPCOMING'),null);assert.equal(actions(row,'AVAILABLE'),null);
});

import { lessonIdentity } from "../lib/lesson-identity.mjs";
import { zoomMeetingRequestKey } from "../lib/zoom-schedule-projection.mjs";
import * as board from '../lib/zoom-schedule-board.mjs';
import * as formatters from '../lib/zoom-schedule-formatters.mjs';
import * as occupancy from '../lib/zoom-account-occupancy.mjs';
import * as contextModel from '../lib/zoom-replacement-context.mjs';
import { zoomSchedulePermissions } from '../lib/zoom-schedule-permissions.mjs';
import * as zoomAccounts from '../lib/zoom-provider-accounts.mjs';
import { malaysiaLessonTiming } from '../lib/lesson-time.ts';
import { normalizeZoomRescheduleDraft, zoomRescheduleStorageKey } from '../lib/zoom-reschedule-draft.mjs';
import { lessonCalendarStatusLabel } from '../lib/lesson-calendar-state.mjs';
const zoomSource=readFileSync(new URL('../components/zoom-schedule.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
test('actual Zoom Schedule drawer: Teacher selection starts empty and uses saved team for every booking',()=>{
 const state=hooks();const render=component(zoomSource,{...primitives(zoomSource),...state,...contextModel,...board,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,lessonIdentity,zoomMeetingRequestKey,...formatters,...occupancy,zoomSchedulePermissions,...zoomAccounts,malaysiaLessonTiming,normalizeZoomRescheduleDraft,zoomRescheduleStorageKey,lessonCalendarStatusLabel},'ZoomSchedule');
 const props={currentUser:{id:'alice',role:'TEACHER',teacherId:'alice',zoomSchedulingEnabled:true},initialContext:null,clearContext(){},notify(){}};
 state.reset();render(props);state.values[3]={teacherId:'alice',canApprove:false,classes:[{id:'class',name:'Class',teacher_id:'alice',can_request_booking:1}],items:[],teachers,classTeachers:members.slice(0,2).map(member=>({...member,teacher_name:teachers.find(row=>row.id===member.teacher_id).english_name}))};state.values[6]=true;
 function draw(){state.reset();return render(props);}let tree=draw();const classSelect=elements(tree).find(node=>node.type==='Select'&&elements(node).some(child=>child.props?.placeholder==='Select Class'));classSelect.props.onValueChange('class');tree=draw();
 const teacherSelect=elements(tree).find(node=>node.type==='Select'&&elements(node).some(child=>child.props?.placeholder==='Select Teacher or Teaching Team'));assert.equal(teacherSelect.props.value,'');assert.deepEqual(elements(teacherSelect).filter(node=>node.type==='SelectItem').map(node=>node.props.value),['__team','alice','bob']);teacherSelect.props.onValueChange('bob');tree=draw();assert.equal(elements(tree).find(node=>node.type==='Select'&&elements(node).some(child=>child.props?.placeholder==='Select Teacher or Teaching Team')).props.value,'bob');assert.doesNotMatch(text(tree),/Substitute|Reschedule|Assigned teacher only/);
});

test('actual Zoom legacy draft requires read-only provider receipt verification and retains evidence on failure',async()=>{
 const state=hooks(),calls=[],notices=[];let confirmed=false;
 const fetch=async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return Response.json({ok:true,cancellationConfirmed:confirmed});};
 const render=component(zoomSource,{...primitives(zoomSource),...state,...contextModel,...board,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,lessonIdentity,zoomMeetingRequestKey,...formatters,...occupancy,zoomSchedulePermissions,...zoomAccounts,malaysiaLessonTiming,normalizeZoomRescheduleDraft,zoomRescheduleStorageKey,lessonCalendarStatusLabel,fetch},'ZoomSchedule');
 const props={currentUser:{id:'alice',role:'TEACHER',teacherId:'alice',zoomSchedulingEnabled:true},clearContext(){},notify:(...args)=>notices.push(args)};
 state.reset();render(props);state.values[3]={canApprove:false,classes:[{id:'class',name:'Class',can_request_booking:1}],items:[],teachers,classTeachers:members.slice(0,2)};
 const draft={draftId:'legacy',sourceOccurrenceId:'exact',sourceBookingId:'booking',classId:'class',cancellationStatus:'CANCELLED'};state.values[16]=draft;
 function draw(){state.reset();return render(props);}let tree=draw();assert.match(text(tree),/Legacy cancellation unconfirmed/);
 async function verify(){elements(draw()).find(node=>node.type==='Button'&&text(node)==='Check source').props.onClick();await new Promise(resolve=>setImmediate(resolve));}
 await verify();assert.equal(state.values[17],false);assert.equal(state.values[16],draft);assert.equal(notices.at(-1)[1],'error');assert.deepEqual(calls[0],{url:'/api/app',body:{action:'lesson_cancellation_state',classId:'class',occurrenceId:'exact',bookingId:'booking'}});
 confirmed=true;await verify();assert.equal(state.values[17],true);assert.equal(state.values[16],draft);assert.match(text(draw()),/Legacy cancellation confirmed · book manually/);assert.ok(calls.every(call=>call.url==='/api/app'&&call.body.action==='lesson_cancellation_state'));
});
for(const allowed of [true,false])test(`actual Zoom drawer Open Class Detail follows saved Class permission: allowed=${allowed}`,()=>{
 const state=hooks(),opened=[];const render=component(zoomSource,{...primitives(zoomSource),...state,...contextModel,...board,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,lessonIdentity,zoomMeetingRequestKey,...formatters,...occupancy,zoomSchedulePermissions,...zoomAccounts,malaysiaLessonTiming,normalizeZoomRescheduleDraft,zoomRescheduleStorageKey,lessonCalendarStatusLabel},'ZoomSchedule');
 const props={currentUser:{id:'bob',role:'TEACHER',teacherId:'bob',zoomSchedulingEnabled:true},initialContext:null,clearContext(){},notify(){},openClassDetail:id=>opened.push(id)};
 state.reset();render(props);state.values[3]={teacherId:'bob',canApprove:false,classes:[{id:'class',can_request_booking:allowed?1:0}],items:[],teachers:[],classTeachers:[]};state.values[6]=true;state.values[8]={id:'exact',class_id:'class',class_name:'Class',teacher_id:'alice',type:'REGULAR',status:'ACTIVE',lesson_date:'2026-10-11',start_time:'10:00',end_time:'11:00',can_request_booking:allowed?1:0};
 state.reset();const tree=render(props);const button=elements(tree).find(node=>node.type==='Button'&&text(node)==='Open Class Detail');assert.equal(Boolean(button),allowed);if(allowed){button.props.onClick();assert.deepEqual(opened,['class']);}
});

for(const platform of ['ZOOM','GOOGLE_MEET','MICROSOFT_TEAMS','OTHER'])for(const type of ['REGULAR','EXTRA','REPLACEMENT'])test(`actual Class Detail ${platform}/${type}: Restore offered only for allowed cancelled lessons`,async()=>{
 let restored;const row={...lesson,type,platform_type:platform};
 const actions=component(actionsSource,{...primitives(actionsSource),rowsByOccurrence:new Map(),lessonAccess:()=>({canOperate:true}),busy:'',restoreLesson:async target=>{restored=target;}},'lessonActions');
 const tree=actions(row,'CANCELLED');const button=elements(tree).find(node=>node.type==='Button'&&text(node).includes('Restore Lesson'));
 assert.equal(Boolean(button),type==='REGULAR'||platform!=='ZOOM');if(button){await button.props.onClick();assert.equal(restored,row);}
});

for(const recurring of [true,false])test(`actual Class Detail Zoom Extra: Restore is offered only for a recurring Extra (recurring=${recurring})`,async()=>{
 let restored;const row={...lesson,type:'EXTRA',platform_type:'ZOOM',zoom_soft_cancelled:recurring,zoom_extra_recurring:recurring};
 const actions=component(actionsSource,{...primitives(actionsSource),lessonAccess:()=>({canOperate:true}),busy:'',restoreLesson:async target=>{restored=target;}},'lessonActions');
 const button=elements(actions(row,'CANCELLED')).find(node=>node.type==='Button'&&text(node).includes('Restore Lesson'));
 assert.equal(Boolean(button),recurring);if(button){await button.props.onClick();assert.equal(restored,row);}
});

for(const type of ['REGULAR'])test(`actual Zoom drawer ${type} Restore prevents duplicate submission, retains cancellation on failure and refreshes after confirmed success`,async()=>{
 const state=hooks(),calls=[],notices=[];let resolve;
 let failed=true;const pending=new Promise(r=>{resolve=r;});
 const fetch=async(url,init)=>{if(!init?.method)return Response.json({items:[],classes:[]});calls.push({url,body:JSON.parse(init.body)});await pending;return failed?Response.json({error:'Exact occurrence missing'},{status:502}):Response.json({ok:true,restored:true});};
 const render=component(zoomSource,{...primitives(zoomSource),...state,...contextModel,...board,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,lessonIdentity,zoomMeetingRequestKey,...formatters,...occupancy,zoomSchedulePermissions,...zoomAccounts,malaysiaLessonTiming,normalizeZoomRescheduleDraft,zoomRescheduleStorageKey,lessonCalendarStatusLabel,beginUpdateMutation,localStorage:{setItem(){}},fetch,window:{dispatchEvent(){}},CustomEvent:class{}},'ZoomSchedule');
 const props={currentUser:{id:'alice',role:'TEACHER',teacherId:'alice',zoomSchedulingEnabled:true},clearContext(){},notify:(...args)=>notices.push(args)};state.reset();render(props);
 state.values[3]={teacherId:'alice',canApprove:false,classes:[],items:[],teachers:[],classTeachers:[]};state.values[6]=true;
 const selected={...lesson,status:'CANCELLED',type,platform_type:'ZOOM',can_request_booking:1,provider_account_key:'ZOOM_ACCOUNT_2',zoom_meeting_id:'202'};state.values[8]=selected;
 const draw=()=>{state.reset();return render(props);};const button=()=>elements(draw()).find(n=>n.type==='Button'&&/Restore Lesson|Restoring/.test(text(n)));
 const first=button().props.onClick();button().props.onClick();assert.equal(calls.length,1);assert.equal(button().props.disabled,true);resolve();await first;await new Promise(r=>setImmediate(r));
 assert.equal(state.values[6],true);assert.equal(state.values[8].status,'CANCELLED');assert.match(notices.at(-1)[0],/Exact occurrence missing/);assert.equal(notices.at(-1)[1],'error');
 failed=false;await button().props.onClick();await new Promise(r=>setImmediate(r));assert.equal(state.values[6],false);assert.match(calls[1].body.operationId,/^[a-f0-9-]{36}$/);const {operationId,...intent}=calls[1].body;assert.ok(operationId);assert.deepEqual({url:calls[1].url,body:intent},{url:'/api/app',body:{action:'restore_lesson',classId:lesson.class_id,occurrenceId:lesson.occurrence_id}});
});

for(const operation of ['cancel','restore'])test(`actual Zoom ${operation} handlers immediately reconcile board/drawer and discard pre-mutation GET`,async()=>{
 const state=hooks(),calls=[],notices=[];let releaseOld,releaseFresh;
 const old=new Promise(resolve=>{releaseOld=resolve;});const fresh=new Promise(resolve=>{releaseFresh=resolve;});let reads=0;
 const selected={...lesson,id:'exact',status:operation==='restore'?'CANCELLED':'ACTIVE',class_slot_id:'slot',provider_account_key:'ZOOM_ACCOUNT_2',can_request_booking:1};
 const restored={...selected,id:operation==='restore'?'exact':'original',occurrence_id:operation==='restore'?'exact':'original',type:'REGULAR',lesson_date:'2026-10-10',status:'ACTIVE'};
 const result={ok:true,...(operation==='cancel'?{cancelledOccurrence:{...selected,status:'CANCELLED'},originalRestoreStatus:'RESTORED'}:{}),reactivatedOccurrence:restored};
 const fetch=async(url,init)=>{if(!init?.method){reads++;return reads===1?old:fresh;}calls.push(JSON.parse(init.body));return Response.json(result);};
 const instrumented=zoomSource.replace('  if (!permissions.roleKnown) return','  return {load,cancelSelected,restoreSelected};\n  if (!permissions.roleKnown) return');
 const render=component(instrumented,{...primitives(zoomSource),...state,...board,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,lessonIdentity,zoomMeetingRequestKey,...formatters,...occupancy,zoomSchedulePermissions,...zoomAccounts,malaysiaLessonTiming,normalizeZoomRescheduleDraft,zoomRescheduleStorageKey,lessonCalendarStatusLabel,beginUpdateMutation,localStorage:{setItem(){}},fetch,window:{setTimeout,clearTimeout}},'ZoomSchedule');
 const props={currentUser:{id:'alice',role:'TEACHER',teacherId:'alice'},clearContext(){},notify:(...args)=>notices.push(args)};const draw=()=>{state.reset();return render(props);};draw();
 state.values[3]={classes:[],items:[selected,{id:'sibling',class_id:'sibling-class',status:'ACTIVE'}]};state.values[6]=true;state.values[8]=selected;
 const handlers=draw();const pending=handlers.load(true);await (operation==='cancel'?handlers.cancelSelected():handlers.restoreSelected());
 assert.equal(state.values[6],false);assert.equal(state.values[7],false);
 assert.deepEqual(state.values[3].items.map(row=>row.id),['sibling',restored.id]);assert.equal(state.values[3].items[1].status,'ACTIVE');
 releaseOld(Response.json({items:[selected],classes:[]}));await pending;assert.deepEqual(state.values[3].items.map(row=>row.id),['sibling',restored.id]);
 releaseFresh(Response.json({items:[restored,{id:'sibling',status:'ACTIVE'}],classes:[]}));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(state.values[3].items.some(row=>row.status==='CANCELLED'),false);assert.equal(calls.length,1);
});

test('actual Class Detail links same-date Replacement by source identity and does not hide sibling Restore',()=>{
 const source=page.slice(page.indexOf('  function linkedReplacement('),page.indexOf('  function lessonActions('));
 const replacement={id:'replacement',type:'REPLACEMENT',original_occurrence_date:lesson.lesson_date,replaces_lesson_id:'source-a',class_slot_id:'slot-a',status:'ACTIVE'};
 const find=component(source,{rowsByOccurrence:new Map([['replacement',replacement]])},'linkedReplacement');
 assert.equal(find({...lesson,occurrence_id:'source-a',class_slot_id:'slot-a'}),replacement);assert.equal(find({...lesson,occurrence_id:'source-b',class_slot_id:'slot-b'}),undefined);
});

// The retry action belongs to an original that is still waiting for recovery, never to one that is already back.
const linkedSource=page.slice(page.indexOf('  function linkedReplacement('),page.indexOf('  return (',page.indexOf('  function lessonActions(')));
const cancelledReplacement={...lesson,occurrence_id:'replacement',occurrence_key:'instance:replacement',type:'REPLACEMENT',platform_type:'ZOOM',replaces_lesson_id:'original',occurrence_status:'CANCELLED'};
const originalRegular=status=>({...lesson,occurrence_id:'original',occurrence_key:'instance:original',occurrence_status:status});
function replacementActions(rows,calls=[]){
 const actions=component(linkedSource,{...primitives(linkedSource),rowsByOccurrence:new Map(rows.map(row=>[row.occurrence_key,row])),lessonAccess:()=>({canOperate:true}),busy:'',restoreLesson:async(...args)=>calls.push(args)},'lessonActions');
 return actions(cancelledReplacement,'CANCELLED');
}
for(const [name,rows] of [['is still replaced',[cancelledReplacement,originalRegular('REPLACED')]],['is outside the loaded lessons',[cancelledReplacement]]])test(`actual Class Detail cancelled Zoom Replacement offers source retry and refuses Replacement Restore while the original ${name}`,async()=>{
 const calls=[],buttons=elements(replacementActions(rows,calls)).filter(node=>node.type==='Button');
 await buttons.find(button=>text(button).includes('Retry original Regular recovery')).props.onClick();assert.deepEqual(calls,[[cancelledReplacement,true]]);assert.ok(!buttons.some(button=>text(button).includes('Restore Lesson')));
});
const newerReplacement={...cancelledReplacement,occurrence_id:'newer',occurrence_key:'instance:newer',occurrence_status:'ACTIVE'};
for(const [name,rows] of [['is restored',[cancelledReplacement,originalRegular('ACTIVE')]],['was cancelled after recovery',[cancelledReplacement,originalRegular('CANCELLED')]],['has a newer Replacement',[cancelledReplacement,originalRegular('REPLACED'),newerReplacement]]])test(`actual Class Detail cancelled Zoom Replacement hides source retry once the original ${name}`,()=>{
 const tree=replacementActions(rows);assert.equal(elements(tree).some(node=>node.type==='Button'),false);assert.equal(text(tree),'No Attendance action');
});
