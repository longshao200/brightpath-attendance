import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkedPlatformLabel } from '../lib/zoom-platform-label.mjs';
import { classWeeklySchedule } from '../lib/class-weekly-schedule.mjs';
import { classToneStyle, TEACHER_LABEL_FALLBACK } from '../lib/teacher-label-colors.ts';
const data={weeklySlots:[{id:'a',class_id:'c',status:'ACTIVE',platform_type:'ZOOM'},{id:'b',class_id:'c',status:'ACTIVE',platform_type:'ZOOM'}],slotProviderMappings:[{slot_id:'a',provider:'ZOOM',status:'ACTIVE',provider_account_key:'ZOOM_ACCOUNT_1'},{slot_id:'b',provider:'ZOOM',status:'ACTIVE',provider_account_key:'ZOOM_ACCOUNT_2'}],legacyZoomMappings:[]};
test('Regular cards use the exact slot and booking cards use their actual account',()=>{
 for(const [slot,account,label] of [['a','ZOOM_ACCOUNT_1','Zoom 1'],['b','ZOOM_ACCOUNT_2','Zoom 2 (Old)']]){
  assert.equal(linkedPlatformLabel({platform_type:'ZOOM',class_id:'c',class_slot_id:slot,type:'REGULAR'},data),label);
  for(const type of ['EXTRA','REPLACEMENT','REGULAR']) assert.equal(linkedPlatformLabel({platform_type:'ZOOM',class_id:'c',class_slot_id:slot==='a'?'b':'a',provider_account_key:account,type},data),label);
 }
 assert.equal(linkedPlatformLabel({id:'c',platform_type:'ZOOM'},data),'Zoom 1 / Zoom 2 (Old)');
});
test('missing/unknown booking identity never guesses the Class account; other platforms unchanged',()=>{
 for(const type of ['EXTRA','REPLACEMENT']) assert.equal(linkedPlatformLabel({platform_type:'ZOOM',class_id:'c',class_slot_id:'a',type},data),'Zoom');
 assert.equal(linkedPlatformLabel({platform_type:'ZOOM',provider_account_key:'unknown'},data),'Zoom');
 for(const [platform_type,label] of [['GOOGLE_MEET','Google Meet'],['MICROSOFT_TEAMS','Microsoft Teams'],['OTHER','Room 2']]) assert.equal(linkedPlatformLabel({platform_type,platform_other_name:'Room 2',provider_account_key:'ZOOM_ACCOUNT_2'},data),label);
});
test('legacy account is used only for a uniquely linked legacy Class; disabled mappings do not label a slot',()=>{
 const legacy={weeklySlots:[],slotProviderMappings:[],legacyZoomMappings:[{class_id:'c',provider_account_key:'ZOOM_ACCOUNT_2',mapping_count:1}]};
 assert.equal(linkedPlatformLabel({id:'c',platform_type:'ZOOM'},legacy),'Zoom 2 (Old)');
 assert.equal(linkedPlatformLabel({class_id:'c',platform_type:'ZOOM',type:'REGULAR'},legacy),'Zoom 2 (Old)');
 assert.equal(linkedPlatformLabel({id:'c',platform_type:'ZOOM'},{...legacy,legacyZoomMappings:[...legacy.legacyZoomMappings,{class_id:'c',provider_account_key:'ZOOM_ACCOUNT_1',mapping_count:1}]}),'Zoom');
 assert.equal(linkedPlatformLabel({class_id:'c',class_slot_id:'a',platform_type:'ZOOM',type:'REGULAR'},{...data,slotProviderMappings:data.slotProviderMappings.map(m=>({...m,status:'DISABLED'}))}),'Zoom');
});

import {component,primitives,text,elements} from './support/component-runtime.mjs';
test('actual My Classes cards render the linked accounts and preserve Open Class Detail',()=>{
 const page=homePageSource(),begin=page.indexOf('shownClasses.map((c) => {');
 const source='function ClassCard(c: Record<string,unknown>) '+page.slice(begin+'shownClasses.map((c) => '.length,page.indexOf('\n                  })}',begin)+20);
 const opened=[];
 const render=component(source,{...primitives(source), teacherDisplay: { members: () => [], slot: () => ({ team: false, teachers: [] }) },classToneStyle,linkedPlatformLabel,classWeeklySchedule,data,user:{role:'TEACHER'},teacherColorFor:()=>TEACHER_LABEL_FALLBACK,openClassDetail:c=>opened.push(c.id)},'ClassCard');
 const tree=render({id:'c',name:'Math',status:'ACTIVE',platform_type:'ZOOM'});
 assert.match(text(tree),/Zoom 1 \/ Zoom 2/);
 elements(tree).find(node=>node.type==='Button'&&text(node).includes('Open Class Detail')).props.onClick();
 assert.deepEqual(opened,['c']);
});
