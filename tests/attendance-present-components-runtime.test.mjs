import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { component,hooks,elements,primitives } from './support/component-runtime.mjs';
import { createLiveNoteDraft } from '../lib/live-note-draft.mjs';
import { attendanceMethodLabel } from '../lib/attendance-occurrence.mjs';
const text=tree=>Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):typeof tree==='string'||typeof tree==='number'?String(tree):'';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const source=page.slice(page.indexOf('function LiveSession('),page.indexOf('function HistoryDetail('));
test('actual Live Attendance totals QR and Teacher Update, correction updates Present immediately while QR provenance stays independent',async()=>{
  const state=hooks();const session={id:'session',lesson_date:'2026-10-10',start_time:'18:00',end_time:'19:00',status:'OPEN',roster:[{id:'qr',english_full_name:'QR Student',status:'PRESENT',method:'QR',check_in_time:'2026-10-10T10:01:00Z'},{id:'manual',english_full_name:'Manual Student',status:'PRESENT',method:'MANUAL'},{id:'pending',english_full_name:'Pending',status:'PENDING'}]};
  const render=component(source,{...primitives(source),...state,window:{location:{origin:'https://fake.test'}},formatLessonDate:()=> '10/10/2026',formatMalaysiaDate:()=> '10/10/2026',formatMalaysiaDateTime:()=>'',malaysiaLessonTiming:()=>({active:true}),attendanceMethodLabel,createLiveNoteDraft},'LiveSession');
  const draw=()=>{state.reset();return render({session,close(){},post:async payload=>({roster:session.roster.map(row=>payload.studentIds.includes(row.id)?{...row,status:payload.status,manually_corrected:row.method==='QR'?1:0}:row)})});};
  let tree=draw();assert.match(text(tree),/Present 2\/3/);assert.match(text(tree),/1 QR checked in/);
  const qrRow=elements(tree).find(node=>node.type==='TableRow'&&text(node).includes('QR Student'));
  await elements(qrRow).find(node=>node.type==='Button'&&text(node)==='Absent').props.onClick();
  tree=draw();assert.match(text(tree),/Present 1\/3/);assert.match(text(tree),/1 QR checked in/);assert.match(text(tree),/Teacher Update \(QR check-in\)/);
});
test('Live Deactivate resets immediately once, targets exact round and closes after success',async()=>{
 const state=hooks(),calls=[];let resolve,closed=0;
 const pending=new Promise(r=>{resolve=r;});
 const render=component(source,{...primitives(source),...state,window:{location:{origin:'https://fake.test'}},formatLessonDate:()=>'',formatMalaysiaDate:()=>'',formatMalaysiaDateTime:()=>'',malaysiaLessonTiming:()=>({active:true}),attendanceMethodLabel,createLiveNoteDraft},'LiveSession');
 const session={id:'round',lesson_instance_id:'lesson',status:'OPEN',roster:[]};
 const tree=render({session,close(){closed++;},post:payload=>{calls.push(payload);return pending;}});
 const button=elements(tree).find(node=>node.type==='Button'&&text(node)==='Deactivate QR');
 button.props.onClick();button.props.onClick();assert.deepEqual(calls,[{action:'deactivate_qr',occurrenceId:'lesson',sessionId:'round'}]);assert.equal(closed,0);
 resolve({ok:true});await new Promise(r=>setImmediate(r));assert.equal(closed,1);
});
