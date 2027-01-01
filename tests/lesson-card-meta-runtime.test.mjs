import { homePageSource } from './support/app-source.mjs';
import {buildTeacherDisplay, classTeacherStyle, classToneStyle, teacherLabelColorFromHex} from '../lib/teacher-label-colors.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {component,elements,text,primitives} from './support/component-runtime.mjs';
import {lessonCalendarStatusLabel} from '../lib/lesson-calendar-state.mjs';
const source=readFileSync(new URL('../components/lesson-card-meta.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
const deps={...primitives(source),lessonCalendarStatusLabel};
const Indicator=component(source,deps,'LessonCalendarIndicator');
const Badge=component(source,deps,'LessonTeacherBadge');
for(const status of ['OFF','NOT_CONNECTED','PARTIAL_NOT_CONNECTED',undefined])test(`${status}: no fake syncing or retry`,()=>assert.equal(Indicator({status,canRetry:true}),null));
for(const status of ['FAILED','PARTIAL_FAILED'])test(`${status}: accessible compact retry preserves callback and per-recipient detail`,()=>{
 let n=0;const tree=Indicator({status,canRetry:true,onRetry:()=>n++,recipients:[{name:'Bob',status:'FAILED'}]});const button=elements(tree).find(node=>node.type==='Button');assert.equal(button.props['aria-label'],'Retry Lesson Calendar');assert.equal(button.props.disabled,false);assert.equal(button.props.size,'icon');button.props.onClick();assert.equal(n,1);assert.match(text(tree),/Bob: Calendar sync failed/);assert.ok(elements(tree).some(node=>node.type==='TooltipContent'));
 const denied=Indicator({status,canRetry:false});assert.ok(!elements(denied).some(node=>node.type==='Button'));
});
for(const props of [{status:'PENDING'},{status:'FAILED',processing:true}])test(`pending/retry ${JSON.stringify(props)}: spinner disables repeat interaction`,()=>{
 const tree=Indicator({...props,canRetry:true});const button=elements(tree).find(node=>node.type==='Button');assert.equal(button.props.disabled,true);assert.equal(button.props['aria-busy'],true);assert.equal(button.props['aria-label'],props.processing?'Calendar syncing':'Calendar pending');assert.ok(elements(tree).some(node=>node.type==='LoaderCircle'&&node.props.className.includes('animate-spin')));
});
test('Synced uses a small Calendar check, never a retry action; Teacher is a single light badge',()=>{
 const tree=Indicator({status:'SYNCED',canRetry:true});assert.ok(elements(tree).some(node=>node.type==='CalendarCheck2'));assert.ok(!elements(tree).some(node=>node.type==='Button'));const badge=Badge({name:'Alice'});assert.equal(text(badge),'Alice');assert.match(badge.props.className,/bg-slate-100/);assert.match(badge.props.className,/font-semibold/);
});

import {linkedPlatformLabel} from '../lib/zoom-platform-label.mjs';
const page=homePageSource();
const begin=page.indexOf('visibleLessons.map((row) => {');
const cardSource='function LessonCard(row: Record<string,unknown>) '+page.slice(begin+'visibleLessons.map((row) => '.length,page.indexOf('; }) :',begin)+3);
for(const account of ['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_2'])for(const allowed of [true,false])test(`actual Class Detail ${account} card uses one Teacher badge and exact existing retry target; access ${allowed}`,()=>{
 const calls=[];const render=component(cardSource,{...primitives(cardSource),refreshState:undefined,classTeacherStyle,classToneStyle,teacherDisplay:buildTeacherDisplay({teachers:[],classTeachers:[],weeklySlots:[]},()=>teacherLabelColorFromHex("#FF8A4C")),removed:false,busy:'',calendarRetryOccurrence:null,lessonLabel:value=>String(value),linkedPlatformLabel,classRow:{platform_type:'ZOOM'},data:{teachers:[{id:'bob',english_name:'Bob'}]},lessonActions:()=>null,lessonAccess:()=>({canOperate:allowed}),retryCalendarSync:id=>calls.push(id),setLessonCalendar(){}},'LessonCard');
 const tree=render({occurrence_key:'exact',occurrence_id:'lesson-b',type:'EXTRA',provider_account_key:account,attendance_state:'UPCOMING',lesson_action_state:'UPCOMING',lesson_date:'2026-10-11',start_time:'10:00',end_time:'11:00',teacher_name:'Bob',calendar_sync_status:'FAILED',calendar_recipients:[{teacherId:'bob',status:'FAILED'}]});
 const badges=elements(tree).filter(node=>node.type==='LessonTeacherBadge');assert.equal(badges.length,1);assert.equal(badges[0].props.name,'Bob');assert.equal(badges[0].props.color.background,'#FF8A4C');assert.doesNotMatch(text(tree),/Teacher:|Bob ·|Calendar syncing/);assert.ok(text(tree).includes(account==='ZOOM_ACCOUNT_1'?'Zoom 1':'Zoom 2'));
 const indicator=elements(tree).find(node=>node.type==='LessonCalendarIndicator');assert.equal(indicator.props.canRetry,allowed);indicator.props.onRetry();assert.deepEqual(calls,['lesson-b']);assert.deepEqual(indicator.props.recipients,[{name:'Bob',status:'FAILED'}]);
});
