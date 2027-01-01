import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {compile} from './support/route-runtime.mjs';
import {recoveryCooldown,recoveryCooldownResponse} from '../lib/recovery-cooldown.ts';
import {qrImageFilenames, buildQrDownload} from '../lib/qr-image-export.ts';
import {unzipSync} from 'fflate';
import QRCode from 'qrcode';
import {component,hooks,elements,primitives,text} from './support/component-runtime.mjs';
import * as timetableModel from '../lib/timetable.ts';
import * as geometry from '../lib/timetable-geometry.mjs';

const route = readFileSync(new URL('../app/api/auth/account-recovery/route.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
test('recovery server preserves remaining deadline across purposes, reload, and known/unknown addresses without another send',async t=>{
  let now=Date.parse('2026-10-21T12:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const attempts=[];
  const post=compile(route,{getPasswordResetEnvironment(){},isRecoveryPurpose:p=>['PASSWORD_RESET','USERNAME_RECOVERY','ACCOUNT_RECOVERY'].includes(p),sha256:async v=>createHash('sha256').update(v).digest('hex'),requestAccountRecovery:async(email,purpose)=>attempts.push({email,purpose}),GENERIC_RECOVERY_MESSAGE:'Generic',RECOVERY_RESEND_COOLDOWN_SECONDS:30,recoveryCooldown,recoveryCooldownResponse},'return POST;');
  const call=async(email,purpose,action='request',cookie='')=>post(new Request('https://example.test/api/auth/account-recovery',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({email,purpose,action})}));
  for(const email of ['known@example.test','unknown@example.test']){
    const first=await call(email,'PASSWORD_RESET'); const cookie=first.headers.get('set-cookie').split(';')[0];
    assert.equal((await first.json()).remainingMs,30000);
    now+=11000;
    const status=await call(email,'ACCOUNT_RECOVERY','cooldown',cookie);
    assert.equal((await status.json()).remainingMs,19000);
    const repeated=await call(email,'USERNAME_RECOVERY','request',cookie);
    assert.equal((await repeated.json()).remainingMs,19000);
    assert.equal(attempts.filter(a=>a.email===email).length,1);
    now+=19000;
    assert.equal((await (await call(email,'ACCOUNT_RECOVERY','cooldown',cookie)).json()).remainingMs,0);
    await call(email,'ACCOUNT_RECOVERY','request',cookie);
    assert.equal(attempts.filter(a=>a.email===email).length,2);
  }
  assert.equal(recoveryCooldown(new Request('https://example.test',{headers:{cookie:'bp_recovery_key=NaN'}}),'key',now).deadline,0);
});

test('QR single and ZIP downloads keep Chinese date/time-first names, overnight times and collision uniqueness',async t=>{
  const png=new Uint8Array([137,80,78,71]);
  const ctx={fillRect(){},fillText(){},drawImage(){},measureText(){return {width:100};}};
  const old=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>({width:0,height:0,getContext:()=>ctx,toBlob:fn=>fn(new Blob([png]))})}});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'document',old);else delete globalThis.document;});
  const encoded=[];t.mock.method(QRCode,'toCanvas',async(_canvas,url)=>encoded.push(url));
  const row={id:'one',className:'2026高二历史',lessonDate:'2026-10-21',startTime:'23:30:00',endTime:'00:30:00',type:'REGULAR',validityMinutes:15,url:'https://example.test/qr?token=opaque'};
  const expected='2026-10-21_2330-0030_2026高二历史.png';
  assert.deepEqual(qrImageFilenames([row]),[expected]);
  assert.equal((await buildQrDownload([row])).filename,expected);
  const batch=await buildQrDownload([row,{...row,id:'two'}, {...row,id:'three',className:'../2026高二历史 /'}]);
  const files=unzipSync(batch.bytes);
  assert.equal(batch.type,'application/zip');
  assert.deepEqual(Object.keys(files),[expected,expected.replace('.png','_2.png'),expected.replace('.png','_3.png')]);
  assert.ok(Object.values(files).every(bytes=>Buffer.from(bytes).equals(Buffer.from(png))));
  assert.deepEqual(encoded,Array(4).fill(row.url));
});


test('Timetable tiles expose lesson information and layout without click or keyboard actions for either role',()=>{
  const raw=readFileSync(new URL('../components/teacher-timetable.tsx',import.meta.url),'utf8');
  const source=raw.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
  const state=hooks();
  const View=component(source,{...primitives(source),...state,useLayoutEffect(){},...timetableModel,...geometry},'TeacherTimetable');
  for(const role of ['TEACHER','MAIN_ADMIN']){
    state.reset();
    const tree=View({role,effectiveTeacherId:'teacher',setTeacherId(){},teachers:[],classes:[{id:'class',name:'2026高二历史',subject:'History',platform_type:'OTHER'}],upcoming:[{id:'lesson',occurrence_id:'lesson',occurrence_key:'lesson',class_id:'class',teacher_id:'teacher',teacher_name:'Teacher',lesson_date:'2026-10-21',start_time:'23:30',end_time:'23:59',type:'EXTRA',occurrence_status:'ACTIVE'}],attendanceLessons:[],weekStart:'2026-10-19',setWeekStart(){},openLesson(){assert.fail('display only');}});
    const tile=elements(tree).find(node=>node.props['data-timetable-lesson']!==undefined);
    assert.ok(tile);assert.equal(tile.type,'article');
    for(const prop of ['onClick','onKeyDown','onKeyUp','tabIndex','href','role'])assert.equal(tile.props[prop],undefined);
    assert.ok(tile.props.style.width>0);assert.equal(tile.props['data-lane'],0);
    assert.match(tile.props.title,/2026高二历史/);
    // LessonContent is retained as the same renderer, with its complete projection.
    const content=elements(tile).find(node=>typeof node.type==='function');
    assert.ok(content);assert.equal(content.props.lesson.type,'EXTRA');
    assert.match(text(content.type(content.props)),/2026高二历史/);
  }
});

test('recovery UI keeps countdown through another option, form re-entry, refresh and wall-clock changes; no duplicate request',async t=>{
  let serverNow=Date.parse('2026-10-21T12:00:00Z'),elapsed=0,cookie='',deliveries=0;
  t.mock.method(Date,'now',()=>serverNow);
  const post=compile(route,{getPasswordResetEnvironment(){},isRecoveryPurpose:()=>true,sha256:async v=>createHash('sha256').update(v).digest('hex'),requestAccountRecovery:async()=>{deliveries++;},GENERIC_RECOVERY_MESSAGE:'Generic',RECOVERY_RESEND_COOLDOWN_SECONDS:30,recoveryCooldown,recoveryCooldownResponse},'return POST;');
  const saved=new Map();
  const raw=readFileSync(new URL('../app/account-recovery/page.tsx',import.meta.url),'utf8');
  const source=raw.replace(/^import .*;\n/gm,'').replace('export default function','function');
  function runtime(){
    const state=hooks(),effects=[],pending=[],timers=new Map(),intervals=new Map();let effectCursor=0,id=0;
    const deps={...primitives(source),...state,performance:{now:()=>elapsed},KeyRound:'KeyRound',UserRoundSearch:'UserRoundSearch',UsersRound:'UsersRound',
      useEffect(fn,dependencies){const i=effectCursor++;if(!effects[i]||!dependencies.every((v,n)=>Object.is(v,effects[i].dependencies[n]))){effects[i]?.cleanup?.();effects[i]={fn,dependencies};pending.push(i);}},
      window:{location:{search:''},sessionStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},setTimeout(fn){timers.set(++id,fn);return id;},clearTimeout:i=>timers.delete(i),setInterval(fn){intervals.set(++id,fn);return id;},clearInterval:i=>intervals.delete(i)},
      FormData:class{constructor(form){this.form=form;}get(key){return this.form[key];}},
      fetch:async(_url,options)=>{const response=await post(new Request('https://example.test/api/auth/account-recovery',{method:'POST',headers:{cookie},body:options.body}));if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];return response;},
    };
    const View=component(source,deps,'AccountRecoveryPage');
    const draw=()=>{state.reset();effectCursor=0;return View();};
    const settle=async()=>{for(let n=0;n<5;n++){draw();for(const i of pending.splice(0))effects[i].cleanup=effects[i].fn();const tasks=[...timers.values()];timers.clear();tasks.forEach(fn=>fn());await new Promise(resolve=>setImmediate(resolve));}return draw();};
    return {draw,settle,tick(){intervals.forEach(fn=>fn());return draw();}};
  }
  let ui=runtime(),tree=await ui.settle();
  const button=(label)=>elements(tree).find(node=>['button','Button'].includes(node.type)&&text(node).includes(label));
  button('Forgot Password').props.onClick();tree=ui.draw();
  elements(tree).find(node=>node.type==='Input').props.onChange({target:{value:'Known@Example.test'}});tree=await ui.settle();
  const send=()=>elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){},currentTarget:{email:'Known@Example.test'}});
  await Promise.all([send(),send()]);tree=ui.draw();assert.equal(deliveries,1);assert.match(text(tree),/30s/);
  serverNow+=11000;elapsed+=11000;tree=ui.tick();assert.match(text(tree),/19s/);
  button('Choose another recovery option').props.onClick();tree=ui.draw();button('Forgot Username').props.onClick();tree=ui.draw();
  assert.match(text(tree),/19s/);assert.equal(button('Send verification email').props.disabled,true);
  // A browser wall-clock jump cannot advance the monotonic deadline.
  serverNow+=86400000;tree=ui.tick();assert.match(text(tree),/19s/);serverNow-=86400000;
  ui=runtime();tree=await ui.settle();button('Recover Account').props.onClick();tree=ui.draw();
  assert.match(text(tree),/19s/);assert.equal(button('Send verification email').props.disabled,true);assert.equal(deliveries,1);
  elapsed+=19000;serverNow+=19000;tree=ui.tick();assert.equal(button('Send verification email').props.disabled,false);
  await elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){},currentTarget:{email:'Known@Example.test'}});
  assert.equal(deliveries,2);
});

test('ordinary Replacement dialog preserves valid independent choices and exact source; repeated submission sends once',async()=>{
  const raw=homePageSource();
  const source=raw.slice(raw.indexOf('function ScheduleLessonDialog('),raw.indexOf('function ManageEnrolmentDialog('));
  const state=hooks(),payloads=[];let closed=0,resolve;
  const pending=new Promise(r=>{resolve=r;});
  const fields={lessonDate:'2026-10-24',startTime:'23:30',endTime:'00:30',reason:'Chosen reason',calendarSyncEnabled:'false'};
  const View=component(source,{...primitives(source),...state,getMalaysiaDefaults:()=>({date:'2026-10-21'}),initialLessonCalendarSync:()=>true,TEAM_TEACHER_CHOICE:'__team',ApiError:class extends Error{},FormData:class{*[Symbol.iterator](){yield*Object.entries(fields);}}},'ScheduleLessonDialog');
  const data={teachers:[{id:'teacher',status:'ACTIVE',calendar_connected:true}],classTeachers:[{class_id:'class',teacher_id:'teacher'}],upcoming:[{id:'source-a',class_id:'class',type:'REGULAR',status:'ACTIVE',lesson_date:'2026-10-21',start_time:'10:00',end_time:'11:00'},{id:'source-b',class_id:'class',type:'REGULAR',status:'ACTIVE',lesson_date:'2026-10-22',start_time:'12:00',end_time:'13:00'}]};
  const draw=()=>{state.reset();return View({classRow:{id:'class',start_time:'09:00',end_time:'10:00',platform_type:'GOOGLE_MEET'},data,submit:async p=>{payloads.push(p);await pending;},close:()=>{closed++;}});};
  let tree=draw();
  const select=label=>elements(elements(tree).find(node=>node.type==='label'&&text(node).startsWith(label))).find(node=>node.type==='Select');
  select('Select Teacher').props.onValueChange('teacher');tree=draw();
  elements(tree).find(node=>node.type==='Checkbox').props.onCheckedChange(false);tree=draw();
  elements(tree).find(node=>node.type==='Input'&&node.props.name==='lessonDate').props.onChange({target:{value:fields.lessonDate}});tree=draw();
  select('Lesson Type').props.onValueChange('EXTRA');tree=draw();select('Lesson Type').props.onValueChange('REPLACEMENT');tree=draw();
  select('Original Regular Lesson').props.onValueChange('source-a');tree=draw();select('Original Regular Lesson').props.onValueChange('source-b');tree=draw();
  assert.equal(select('Select Teacher').props.value,'teacher');
  assert.equal(elements(tree).find(node=>node.type==='Checkbox').props.checked,false);
  assert.equal(elements(tree).find(node=>node.type==='Input'&&node.props.name==='lessonDate').props.value,fields.lessonDate);
  const submit=elements(tree).find(node=>node.type==='form').props.onSubmit;
  const first=submit({preventDefault(){},currentTarget:{}}),second=submit({preventDefault(){},currentTarget:{}});
  assert.equal(payloads.length,1);assert.deepEqual(payloads[0],{action:'schedule_lesson',teacherId:'teacher',classId:'class',type:'REPLACEMENT',originalOccurrenceId:'source-b',originalOccurrenceDate:'2026-10-22',...fields,platformType:'GOOGLE_MEET',platformOtherName:undefined});
  resolve();await Promise.all([first,second]);assert.equal(closed,1);
});
