import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { component, hooks, elements, primitives, text } from './support/component-runtime.mjs';
import { compile } from './support/route-runtime.mjs';
import { zoomRepairFixture } from './support/zoom-repair-runtime.mjs';
import * as contextModel from '../lib/zoom-replacement-context.mjs';
import * as formatters from '../lib/zoom-schedule-formatters.mjs';
import * as board from '../lib/zoom-schedule-board.mjs';
import * as permissions from '../lib/zoom-schedule-permissions.mjs';
import * as projection from '../lib/zoom-schedule-projection.mjs';
import * as reschedule from '../lib/zoom-reschedule-draft.mjs';
import { zoomAccountAvailability } from '../lib/zoom-account-occupancy.mjs';
import * as zoomAccounts from '../lib/zoom-provider-accounts.mjs';
import { malaysiaLessonTiming } from '../lib/lesson-time.ts';
import { lessonIdentity } from '../lib/lesson-identity.mjs';
import { classTeacherStyle, TEACHER_LABEL_FALLBACK } from '../lib/teacher-label-colors.ts';
const [raw,page] = await Promise.all(['components/zoom-schedule.tsx','app/page.tsx'].map(name=>readFile(new URL(`../${name}`,import.meta.url),'utf8')));
const source=raw.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

function ui(h, initialContext, enabled=true) {
  const state=hooks(),timers=new Map(),effects=[],callbacks=[],pending=[];
  let effectCursor=0,callbackCursor=0,nextTimer=0,context=initialContext;
  const notices=[],requests=[];
  const clearContext=()=>{context=null;};
  const notify=(...args)=>notices.push(args);
  const same=(a,b)=>a&&b&&a.length===b.length&&a.every((value,index)=>Object.is(value,b[index]));
  const deps={...primitives(source),...state,...contextModel,...formatters,...permissions,...projection,...reschedule,...board,...zoomAccounts,zoomAccountAvailability,malaysiaLessonTiming,lessonIdentity,classTeacherStyle,TEACHER_LABEL_FALLBACK,START_HOUR:board.ZOOM_SCHEDULE_START_HOUR,END_HOUR:board.ZOOM_SCHEDULE_END_HOUR,HOUR_HEIGHT:board.ZOOM_SCHEDULE_HOUR_HEIGHT,
    useEffect(fn,dependencies){const index=effectCursor++,old=effects[index];if(!old||!same(old.dependencies,dependencies)){effects[index]={fn,dependencies,cleanup:old?.cleanup};pending.push(index);}},
    useCallback(fn,dependencies){const index=callbackCursor++;if(!callbacks[index]||!same(callbacks[index].dependencies,dependencies))callbacks[index]={fn,dependencies};return callbacks[index].fn;},
    window:{setTimeout(fn,delay){const id=++nextTimer;if(delay===0)timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++nextTimer,clearInterval(){}},
    document:{visibilityState:'visible'},sessionStorage:{getItem:()=>null},localStorage:{setItem(){}},
    beginUpdateMutation:()=>null,createUpdateRefresh:()=>({request(){},dispose(){}}),subscribeTeacherUpdates:()=>()=>{},
    fetch:async(url,options)=>{const body=options?.body?JSON.parse(options.body):undefined;requests.push({url,body});const r=await h.call('ngck',url.startsWith('/api/app')?'app':'zoom-schedule',body);return Response.json(r.body,{status:r.status});},
  };
  const render=component(source,deps,'ZoomSchedule');
  const draw=()=>{state.reset();effectCursor=0;callbackCursor=0;return render({currentUser:{id:'qa-ngck',role:'TEACHER',teacherId:'qa-ngck',zoomSchedulingEnabled:enabled},initialContext:context,clearContext,notify});};
  const settle=async()=>{
    for(let i=0;i<5;i++){
      draw();for(const index of pending.splice(0)){const effect=effects[index];effect.cleanup?.();effect.cleanup=effect.fn();}
      const active=[...timers.values()];timers.clear();for(const fn of active)fn();
      await new Promise(resolve=>setImmediate(resolve));
    }
    return draw();
  };
  const select=(tree,label)=>elements(elements(tree).find(node=>node.type==='label'&&text(node).startsWith(label))).find(node=>node.type==='Select');
  return {draw,settle,select,notices,requests,context:()=>context,replaceContext:value=>{context=value;}};
}

function homeReplacementContext(h, lesson) {
  let context,view,ordinaryDialog=0;
  const source=page.slice(page.indexOf('  function createZoomReplacement('),page.indexOf('  function applyAuthoritativeRoster('));
  const create=compile(source,{findClass:()=>({id:'qa-fixed'}),data:{user:{role:'TEACHER',zoomSchedulingEnabled:true},slotProviderMappings:[]},showNotice:()=>assert.fail('valid source must open'),setZoomContext:value=>{context=value;},setView:value=>{view=value;},setScheduleLessonTarget:()=>{ordinaryDialog++;},...contextModel},'return createZoomReplacement;');
  create(lesson);assert.equal(view,'zoom');assert.equal(ordinaryDialog,0);return context;
}

// Old Zoom Account 2 is never offered in the picker, even when the source lesson is on it:
// the Replacement must be moved to a selectable account (here the new Zoom Account 2).
for(const [id,account,slot,target]of [['qa-zoom-source','ZOOM_ACCOUNT_1','qa-fixed-slot','ZOOM_ACCOUNT_1'],['qa-zoom-sibling','ZOOM_ACCOUNT_2','qa-zoom-sibling-slot','ZOOM_ACCOUNT_4']])test(`actual Home → Zoom Schedule Replacement ${slot} prefills source/account, requires Teacher, and submits through approval`,async t=>{
  const h=await zoomRepairFixture(t),data=(await h.call('ngck','zoom-schedule')).body;
  const lesson={...data.replacementSourceLessons.find(row=>row.id===id),occurrence_id:id,type:'REGULAR'};
  const initial=homeReplacementContext(h,lesson);assert.equal(initial.originalLessonId,id);assert.equal(initial.classSlotId,slot);assert.equal(initial.providerAccountKey,account);
  const runtime=ui(h,initial);let tree=await runtime.settle();
  assert.equal(elements(tree).find(node=>node.type==='Sheet').props.open,true);
  assert.equal(runtime.select(tree,'Class').props.value,'qa-fixed');assert.equal(runtime.select(tree,'Lesson type').props.value,'REPLACEMENT');assert.equal(runtime.select(tree,'Replacement for').props.value,id);
  assert.equal(runtime.select(tree,'Zoom Account').props.value,account);assert.equal(runtime.select(tree,'Select Teacher').props.value,'');
  const accountOptions=()=>elements(runtime.select(tree,'Zoom Account')).filter(node=>node.type==='SelectItem').map(node=>node.props.value);
  assert.deepEqual(accountOptions(),['ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_4','ZOOM_ACCOUNT_3']);
  if(target!==account){runtime.select(tree,'Zoom Account').props.onValueChange(target);tree=runtime.draw();assert.equal(runtime.select(tree,'Zoom Account').props.value,target);}
  assert.match(text(tree),/Original Regular lesson/);assert.ok(text(tree).includes(formatters.displayTime(lesson.start_time)));assert.equal(runtime.context(),null);
  const submit=()=>elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
  await submit();assert.ok(runtime.notices.some(([message])=>/Select Teacher/.test(message)));assert.equal(runtime.requests.filter(row=>row.body?.action==='submit').length,0);
  runtime.select(tree,'Select Teacher').props.onValueChange('qa-ngck');tree=runtime.draw();
  elements(tree).find(node=>node.type==='Input'&&node.props.type==='date').props.onChange({target:{value:h.deps.addDays(h.date,1)}});tree=runtime.draw();
  const times=elements(tree).filter(node=>node.type==='Input'&&node.props.type==='time');times[0].props.onChange({target:{value:'16:00'}});tree=runtime.draw();
  elements(tree).filter(node=>node.type==='Input'&&node.props.type==='time')[1].props.onChange({target:{value:'17:00'}});tree=runtime.draw();
  await Promise.all([submit(),submit()]);assert.equal(runtime.requests.filter(row=>row.body?.action==='submit').length,1);assert.ok(runtime.notices.some(([message])=>/submitted for approval/.test(message)));
  const payload=runtime.requests.find(row=>row.body?.action==='submit').body;assert.equal(payload.teacherId,'qa-ngck');assert.equal(payload.originalLessonId,id);assert.equal(payload.classSlotId,slot);assert.equal(payload.originalProviderAccountKey,account);assert.equal(payload.providerAccountKey,target);
  const approved=await h.call('qa-admin','zoom-schedule',{action:'approve',bookingId:payload.bookingId,providerAccountKey:target});assert.equal(approved.status,200);
  const saved=(await h.exec('SELECT replaces_lesson_id,class_slot_id,teacher_id FROM lesson_instances WHERE id=?',[approved.body.lessonId])).results[0];assert.equal(saved.replaces_lesson_id,id);assert.equal(saved.class_slot_id,slot);assert.equal(saved.teacher_id,'qa-ngck');
});

test('actual form cancellation and switching to Extra clear Replacement source; ordinary booking cannot inherit it',async t=>{
  // Keep the fixture's +3-day source within the same visible calendar week.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-12T00:00:00Z')});
  const h=await zoomRepairFixture(t),lesson=(await h.call('ngck','zoom-schedule')).body.replacementSourceLessons.find(row=>row.id==='qa-zoom-sibling');
  const runtime=ui(h,contextModel.zoomReplacementContext(lesson));let tree=await runtime.settle();
  runtime.select(tree,'Lesson type').props.onValueChange('EXTRA');tree=runtime.draw();assert.equal(runtime.select(tree,'Replacement for'),undefined);
  runtime.select(tree,'Lesson type').props.onValueChange('REPLACEMENT');tree=runtime.draw();assert.equal(runtime.select(tree,'Replacement for').props.value,'');
  runtime.select(tree,'Replacement for').props.onValueChange(lesson.id);tree=runtime.draw();assert.equal(runtime.select(tree,'Replacement for').props.value,lesson.id);
  elements(tree).find(node=>node.type==='Button'&&text(node)==='Cancel').props.onClick();tree=runtime.draw();assert.equal(elements(tree).find(node=>node.type==='Sheet').props.open,false);assert.equal(runtime.context(),null);
  elements(tree).find(node=>node.type==='button'&&node.props['aria-label']?.startsWith('Book ')&&node.props['aria-label'].includes(`on ${h.date} at ${formatters.displayTime('16:00')}`)).props.onClick();tree=runtime.draw();
  assert.equal(runtime.select(tree,'Lesson type').props.value,'EXTRA');assert.equal(runtime.select(tree,'Replacement for'),undefined);assert.equal(runtime.select(tree,'Select Teacher').props.value,'');
  assert.equal(runtime.select(tree,'Zoom Weekly Slot'),undefined,'an Extra never asks for a Weekly Slot');
  runtime.select(tree,'Select Teacher').props.onValueChange('qa-ngck');tree=runtime.draw();await elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
  const payload=runtime.requests.find(row=>row.body?.action==='submit').body;assert.equal(payload.originalLessonId,'');assert.equal('classSlotId' in payload,false);assert.equal(payload.originalProviderAccountKey,'');assert.equal(payload.originalMeetingId,'');
});

test('disabled actual Zoom Schedule component hides Import and booking controls and issues no schedule request',async t=>{
  const h=await zoomRepairFixture(t),runtime=ui(h,null,false),tree=await runtime.settle();assert.match(text(tree),/access is disabled/);assert.equal(elements(tree).filter(node=>node.type==='ZoomImport').length,0);assert.equal(elements(tree).filter(node=>node.type==='form').length,0);assert.equal(runtime.requests.length,0);assert.equal(elements(tree).filter(node=>node.type==='Button'&&text(node)==='Add Schedule').length,0);
});

test('Replacement type/source changes preserve independently selected Teacher, dates, times, notes, Calendar and account', async t => {
  // Monday keeps the fixture's +3-day booking inside the initial visible week.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-12T00:00:00Z')});
  const h = await zoomRepairFixture(t);
  const runtime = ui(h, null);
  let tree = await runtime.settle();
  elements(tree).find(node => node.type === 'button' && node.props['aria-label']?.startsWith('Book ') && node.props['aria-label'].includes(`on ${h.date} at ${formatters.displayTime('16:00')}`)).props.onClick();
  tree = runtime.draw();
  runtime.select(tree, 'Class').props.onValueChange('qa-fixed'); tree = runtime.draw();
  runtime.select(tree, 'Select Teacher').props.onValueChange('qa-ngck'); tree = runtime.draw();
  elements(tree).find(node => node.type === 'Textarea').props.onChange({target:{value:'Keep this reason'}}); tree = runtime.draw();
  elements(tree).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({target:{checked:true}}); tree = runtime.draw();
  for(const [type,value,index] of [['date',h.deps.addDays(h.date,1),0],['time','18:00',0],['time','19:00',1]]){
    elements(tree).filter(node=>node.type==='Input'&&node.props.type===type)[index].props.onChange({target:{value}});tree=runtime.draw();
  }
  const before = elements(tree).filter(node => node.type === 'Input').map(node => node.props.value);
  runtime.select(tree, 'Lesson type').props.onValueChange('REPLACEMENT'); tree = runtime.draw();
  const account = runtime.select(tree, 'Zoom Account').props.value;
  runtime.select(tree, 'Replacement for').props.onValueChange('qa-zoom-source'); tree = runtime.draw();
  assert.equal(runtime.select(tree,'Select Teacher').props.value,'qa-ngck');
  assert.equal(runtime.select(tree,'Zoom Account').props.value,account);
  assert.deepEqual(elements(tree).filter(node=>node.type==='Input').map(node=>node.props.value),before);
  assert.equal(elements(tree).find(node=>node.type==='Textarea').props.value,'Keep this reason');
  assert.equal(elements(tree).find(node=>node.type==='input'&&node.props.type==='checkbox').props.checked,true);
  assert.equal(runtime.select(tree,'Replacement for').props.value,'qa-zoom-source');
  runtime.select(tree,'Lesson type').props.onValueChange('EXTRA'); tree=runtime.draw();
  assert.equal(runtime.select(tree,'Replacement for'),undefined);
  assert.equal(runtime.select(tree,'Select Teacher').props.value,'qa-ngck');
  runtime.select(tree,'Class').props.onValueChange('qa-other-class');tree=runtime.draw();
  assert.equal(runtime.select(tree,'Select Teacher').props.value,'');
});

test('Add Schedule opens the existing form without a slot, accepts manual times, and resets source/booking identity', async t => {
  const h=await zoomRepairFixture(t);
  // One Class, one Zoom meeting: both Zoom Weekly Slots point at the same account and Meeting ID.
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_1',external_resource_id='zoom-series:5151:slot:qa-zoom-sibling-slot' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("DELETE FROM zoom_class_mappings WHERE class_slot_id='qa-zoom-sibling-slot'");
  const runtime=ui(h,null);
  let tree=await runtime.settle();
  const clickAdd=()=>elements(tree).find(node=>node.type==='Button'&&text(node)==='Add Schedule').props.onClick();
  clickAdd();tree=runtime.draw();
  assert.equal(elements(tree).find(node=>node.type==='Sheet').props.open,true);
  assert.equal(runtime.select(tree,'Lesson type').props.value,'EXTRA');
  assert.equal(runtime.select(tree,'Class').props.value,'');
  assert.equal(runtime.select(tree,'Select Teacher').props.value,'');
  assert.equal(runtime.select(tree,'Zoom Account'),undefined);
  assert.equal(elements(tree).find(node=>node.type==='Input'&&node.props.type==='date').props.value,'');
  runtime.select(tree,'Class').props.onValueChange('qa-fixed');tree=runtime.draw();
  runtime.select(tree,'Select Teacher').props.onValueChange('qa-ngck');tree=runtime.draw();
  elements(tree).find(node=>node.type==='Input'&&node.props.type==='date').props.onChange({target:{value:h.deps.addDays(h.date,1)}});tree=runtime.draw();
  for(const [index,value] of [[0,'16:00'],[1,'17:00']]){elements(tree).filter(node=>node.type==='Input'&&node.props.type==='time')[index].props.onChange({target:{value}});tree=runtime.draw();}
  assert.equal(runtime.select(tree,'Zoom Weekly Slot'),undefined,'an Extra never asks for a Weekly Slot');
  await elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
  const payload=runtime.requests.find(row=>row.body?.action==='submit').body;
  assert.equal(payload.lessonDate,h.deps.addDays(h.date,1));assert.equal(payload.startTime,'16:00');assert.equal(payload.endTime,'17:00');assert.equal(payload.originalLessonId,'');assert.equal('classSlotId' in payload,false);assert.equal(payload.originalMeetingId,'');
  assert.ok(runtime.notices.some(([message])=>/submitted for approval/.test(message)),JSON.stringify(runtime.notices));
  tree=runtime.draw();clickAdd();tree=runtime.draw();
  runtime.select(tree,'Class').props.onValueChange('qa-fixed');tree=runtime.draw();
  runtime.select(tree,'Select Teacher').props.onValueChange('qa-ngck');tree=runtime.draw();
  elements(tree).find(node=>node.type==='Input'&&node.props.type==='date').props.onChange({target:{value:h.deps.addDays(h.date,2)}});tree=runtime.draw();
  assert.equal(runtime.select(tree,'Zoom Weekly Slot'),undefined,'an Extra never asks for a Weekly Slot');
  await elements(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
  const second=runtime.requests.filter(row=>row.body?.action==='submit')[1].body;
  assert.notEqual(second.bookingId,payload.bookingId);
});


test('Add Schedule clears an existing Replacement source before opening a new manual booking', async t => {
  const h=await zoomRepairFixture(t);
  const lesson=(await h.call('ngck','zoom-schedule')).body.replacementSourceLessons[0];
  const runtime=ui(h,contextModel.zoomReplacementContext(lesson));
  let tree=await runtime.settle();
  assert.equal(runtime.select(tree,'Replacement for').props.value,lesson.id);
  elements(tree).find(node=>node.type==='Button'&&text(node)==='Add Schedule').props.onClick();tree=runtime.draw();
  assert.equal(runtime.select(tree,'Lesson type').props.value,'EXTRA');
  assert.equal(runtime.select(tree,'Class').props.value,'');
  assert.equal(runtime.select(tree,'Zoom Account'),undefined);
  assert.equal(elements(tree).find(node=>node.type==='Input'&&node.props.type==='date').props.value,'');
  runtime.select(tree,'Lesson type').props.onValueChange('REPLACEMENT');tree=runtime.draw();
  assert.equal(runtime.select(tree,'Replacement for').props.value,'');
  assert.equal(runtime.context(),null);
});

test('Zoom Schedule selects Account 3, filters the board, and prefills Add Schedule', async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-10-12T00:00:00Z')});
  const h = await zoomRepairFixture(t);
  await h.exec("UPDATE class_slot_provider_mappings SET provider_account_key='ZOOM_ACCOUNT_3' WHERE slot_id='qa-zoom-sibling-slot'");
  await h.exec("UPDATE zoom_class_mappings SET provider_account_key='ZOOM_ACCOUNT_3' WHERE class_slot_id='qa-zoom-sibling-slot'");
  const runtime = ui(h, null);
  let tree = await runtime.settle();
  const radios = () => elements(tree).filter(node => node.props.role === 'radio');
  // Old Zoom Account 2 never gets a board tab.
  assert.deepEqual(radios().map(text), ['Zoom Account 1', 'Zoom Account 2', 'Zoom Account 3']);
  radios()[2].props.onClick();
  tree = runtime.draw();
  assert.deepEqual(radios().map(node => node.props['aria-checked']), [false, false, true]);
  const events = elements(tree).filter(node => node.props['data-zoom-card'] === 'true');
  assert.ok(events.some(node => text(node).includes(formatters.displayTime('12:00'))));
  assert.ok(events.every(node => !text(node).includes(formatters.displayTime('09:00'))));
  elements(tree).find(node => node.type === 'Button' && text(node) === 'Add Schedule').props.onClick();
  tree = runtime.draw();
  runtime.select(tree, 'Lesson type').props.onValueChange('REPLACEMENT');
  tree = runtime.draw();
  assert.equal(runtime.select(tree, 'Zoom Account').props.value, 'ZOOM_ACCOUNT_3');
});
