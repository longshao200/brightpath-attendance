import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile, required } from './support/route-runtime.mjs';
import { normalizePlatform } from '../lib/platform.mjs';
import { weekdayFromCalendarDate } from '../lib/calendar-date.mjs';
const source=await readFile(new URL('../app/api/app/route.ts',import.meta.url),'utf8');
const section=source.slice(source.indexOf('function stringIds'),source.indexOf('function v2RelationshipStatements'));
const validate=compile(section,{text:value=>typeof value==='string'?value.trim():'',required,id:()=> 'id',deriveClassWeekday:weekdayFromCalendarDate,normalizePlatform,ZOOM_PROVIDER_ACCOUNTS:[{key:'ZOOM_ACCOUNT_1'},{key:'ZOOM_ACCOUNT_2'}]},'return weeklySlotInputs;');
const slot={id:'slot',startDate:'2026-10-08',startTime:'20:00',endTime:'21:00',platformType:'OTHER',platformOtherName:'Classroom',teacherIds:['alice']};
test('new slots require one FIXED teacher or an explicit TEAM without a fixed assignment',()=>{
  assert.equal(validate([slot])[0].assignmentMode,'FIXED');
  assert.equal(validate([{...slot,assignmentMode:'TEAM',teacherIds:[]}])[0].assignmentMode,'TEAM');
  assert.throws(()=>validate([{...slot,teacherIds:[]}]),/must select/);
  assert.throws(()=>validate([{...slot,assignmentMode:'TEAM'}]),/cannot combine/);
  assert.throws(()=>validate([{...slot,assignmentMode:'LEGACY'}]),/Invalid/);
  assert.throws(()=>validate([{...slot,teacherIds:['alice','bob']}]),/one Teacher/);
});
test('Teacher changes retain existing Zoom mapping and legacy account hydration',async()=>{
  assert.match(source,/legacySourceSlots/);assert.match(source,/status=CASE WHEN class_slot_provider_mappings\.provider_account_key=excluded\.provider_account_key/);
  const ui=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');assert.match(ui,/<SelectItem value="__team">Teaching Team/);assert.match(ui,/persistedClassZoomAccount/);
});
