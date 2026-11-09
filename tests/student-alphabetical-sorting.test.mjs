import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {compareStudentsByEnglishName} from '../lib/student-order.mjs';
import * as bulk from '../lib/student-bulk-client.mjs';
import {dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed} from '../lib/historical-removal-notice.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import {crossAccountFixture,strip} from './support/cross-account-runtime.mjs';
const source=strip(readFileSync(new URL('../components/student-bulk-list.tsx',import.meta.url),'utf8'));
function list(students,options={}) {
 const state=hooks();
 const render=component(source,{...primitives(source),...state,...bulk,compareStudentsByEnglishName,dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed},'StudentBulkList');
 const draw=()=>{state.reset();return render({students,layout:'table',accountId:'qa',scope:'qa',onExecute:async()=>{},...options});};
 const find=(type,label)=>elements(draw()).find(e=>e.type===type&&(e.props['aria-label']===label||text(e)===label));
 const ids=()=>elements(draw()).filter(e=>e.type==='tr'&&e.key!==null).map(e=>e.key);
 return {draw,find,ids,state};
}
test('English collation ignores case, handles accents and breaks ties by student identity without mutating input',()=>{
 const rows=[{id:'z',english_full_name:'zoe'},{id:'b',english_full_name:'alice'},{id:'c',english_full_name:'Émile'},{id:'a',english_full_name:'ALICE'},{id:'d',english_full_name:'Bob'}];
 assert.deepEqual([...rows].sort(compareStudentsByEnglishName).map(s=>s.id),['a','b','d','c','z']);
 assert.equal(rows[0].id,'z');
 assert.equal(compareStudentsByEnglishName({id:'enrol-b',student_id:'b',english_full_name:'Same'},{id:'enrol-a',student_id:'a',english_full_name:'same'}),1);
});
test('actual bulk list sorts the entire filtered collection before pagination and keeps selected IDs through reorder',()=>{
 const rows=Array.from({length:31},(_,i)=>({id:`s${String(i).padStart(2,'0')}`,english_full_name:`Name ${String(i).padStart(2,'0')}`,phone:'123'})).reverse();
 const original=rows.map(s=>s.id),h=list(rows);
 assert.deepEqual(h.ids(),original.toSorted().slice(0,25));
 h.find('Checkbox','Select Students on this page').props.onCheckedChange(true);
 assert.deepEqual(h.state.values[2],original.toSorted().slice(0,25));
 h.find('Button','Next').props.onClick();assert.deepEqual(h.ids(),original.toSorted().slice(25));
 h.find('Checkbox','Select Students on this page').props.onCheckedChange(true);assert.equal(new Set(h.state.values[2]).size,31);
 rows[0].english_full_name='AAA';assert.equal(h.state.values[2].includes('s30'),true);
 h.find('Input','Filter Student list').props.onChange({target:{value:'Name 0'}});
 assert.deepEqual(h.ids(),original.toSorted().slice(0,10));assert.deepEqual(h.state.values[2],[]);
 assert.deepEqual(rows.map(s=>s.id),original);
});
test('same-name rows remain separate and independently selectable',()=>{
 const h=list([{id:'b',english_full_name:'Same'},{id:'a',english_full_name:'same'}]);
 assert.deepEqual(h.ids(),['a','b']);
 const choices=elements(h.draw()).filter(e=>e.type==='Checkbox'&&e.props['aria-label']!=='Select Students on this page');
 choices[0].props.onCheckedChange(true);assert.deepEqual(h.state.values[2],['a']);
 choices[1].props.onCheckedChange(true);assert.deepEqual(h.state.values[2],['a','b']);
});
for(const postgres of [false,true])test(`role-specific queries, search, Add/Edit/Restore/Refresh and archive ordering (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres);
 for(const [id,name,status] of [['sort-z','Zoe','ACTIVE'],['sort-b','alice','ACTIVE'],['sort-a','ALICE','ACTIVE'],['sort-c','Bob','ACTIVE'],['sort-archive-z','Zoe archived','ARCHIVED'],['sort-archive-a','Alice archived','ARCHIVED']]) {
  await h.exec('INSERT INTO students(id,english_full_name,normalized_english_name,status) VALUES(?,?,?,?)',[id,name,name.toUpperCase(),status]);
 }
 const refresh=async actor=>{const r=await h.get(actor);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
 for(const actor of ['qa-admin','junwei']) {
  const data=await refresh(actor),rows=data.students.filter(s=>s.id.startsWith('sort-')&&s.status==='ACTIVE');
  assert.deepEqual(rows.map(s=>s.id),['sort-a','sort-b','sort-c','sort-z']);
  const searched=list(rows.filter(s=>String(s.english_full_name).toLowerCase().includes('ali')));
  assert.deepEqual(searched.ids(),['sort-a','sort-b']);
  if(actor==='junwei') {
   assert.ok(data.students.every(s=>s.status==='ACTIVE'),'Teacher archived profiles remain excluded by existing policy');
   assert.equal(data.classes.some(c=>c.teacher_id==='qa-outsider'),false);
  } else assert.deepEqual(list(data.students.filter(s=>s.status==='ARCHIVED')).ids(),['sort-archive-a','sort-archive-z']);
 }
 const outsider=await refresh('qa-outsider');
 assert.equal(outsider.classes.length,0);assert.equal(outsider.classStudents.length,0,'shared Student directory does not grant access to unauthorized Class rosters');
 assert.equal((await h.get('not-authenticated')).status,401);
 const created=await h.call('junwei',{action:'add_student',englishFullName:'Aaron'});assert.equal(created.status,201);
 for(const actor of ['qa-admin','junwei'])assert.equal(list((await refresh(actor)).students.filter(s=>s.status==='ACTIVE')).ids()[0],created.body.id);
 assert.equal((await h.call('junwei',{action:'edit_student',studentId:'sort-z',englishFullName:'Aardvark'})).status,200);
 assert.equal((await h.call('qa-admin',{action:'archive_student',studentId:'sort-archive-a',status:'ACTIVE'})).status,200);
 for(const actor of ['qa-admin','junwei']) {
  const rows=(await refresh(actor)).students.filter(s=>s.status==='ACTIVE'),ids=list(rows).ids();
  assert.equal(ids[0],'sort-z');assert.ok(ids.indexOf('sort-archive-a')>ids.indexOf('sort-b'));
  assert.deepEqual(list([...rows].reverse()).ids(),ids,'refresh/input order does not affect display');
 }
 assert.equal(h.providerCalls(),0);
});
