import { homePageSource } from './support/app-source.mjs';
import {compareStudentsByEnglishName} from "../lib/student-order.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {DatabaseSync} from 'node:sqlite';
import {PGlite} from '@electric-sql/pglite';
import {crossAccountFixture,strip} from './support/cross-account-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import * as bulk from '../lib/student-bulk-client.mjs';
import {dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed} from '../lib/historical-removal-notice.mjs';
const read=p=>readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
const page=homePageSource();
test('Student search matches English, Chinese/preferred and School; no extra Student dropdowns',()=>{
 const expression=page.match(/const matchesStudentSearch = ([^\n]+);/)?.[1];assert.ok(expression);
 const row={english_full_name:'Alex Tan',preferred_name:'陈小明',school:'SMK BrightPath'};
 for(const query of [' alex ','陈小','BRIGHTpath'])assert.equal(compile('return '+expression,{search:query})(row),true);
 assert.equal(compile('return '+expression,{search:'F4'})(row),false);
 const section=page.slice(page.indexOf('{view === "students"'),page.indexOf('{view === "teachers"'));
 assert.doesNotMatch(section,/All Students|Name A.Z/);assert.match(section,/showFilter=\{false\}/);
});
test('table has exact columns and actions, omits all phone data; selection/pagination keep stable identities',()=>{
 const source=strip(read('components/student-bulk-list.tsx')),state=hooks();
 const render=component(source,{...primitives(source),...state,compareStudentsByEnglishName,...bulk,dismissHistoricalRemovalNotice,historicalRemovalNoticeDismissed},'StudentBulkList');
 const students=Array.from({length:31},(_,i)=>({id:`s${i}`,english_full_name:'Same Name',preferred_name:'小明',school:'School',level:'F4',father_phone:'secret-father',mother_phone:'secret-mother',guardian_contact:'secret-legacy'}));
 const draw=()=>{state.reset();return render({students,layout:'table',accountId:'admin',scope:'test',showFilter:false,onExecute:async()=>{},single:s=>createElement('button',{'aria-label':`View ${s.id}`},'View')});};
 let tree=draw();assert.equal(elements(tree).filter(e=>e.type==='article').length,0);assert.deepEqual(elements(tree).filter(e=>e.type==='th'&&e.props.scope==='col').map(text),['English Name','Chinese / Preferred Name','School','Level / Form','Actions']);assert.equal(elements(tree).filter(e=>e.type==='tr').length,26);assert.doesNotMatch(text(tree),/secret-father|secret-mother|secret-legacy/);
 elements(tree).find(e=>e.type==='Checkbox'&&e.props['aria-label']==='Select Students on this page').props.onCheckedChange(true);
 tree=draw();elements(tree).find(e=>e.type==='Button'&&text(e)==='Next').props.onClick();tree=draw();assert.equal(elements(tree).filter(e=>e.type==='tr').length,7);elements(tree).find(e=>e.type==='Checkbox'&&e.props['aria-label']==='Select Students on this page').props.onCheckedChange(true);assert.equal(state.values[2].length,31);
});
for(const postgres of [false,true])test(`nullable migration preserves every legacy contact without guessing (${postgres?'Postgres':'SQLite'})`,async t=>{
 const db=postgres?new PGlite():new DatabaseSync(':memory:');t.after(()=>db.close());
 if(postgres)await db.exec('CREATE SCHEMA brightpath; SET search_path TO brightpath,public;');
 await db.exec("CREATE TABLE students(id text PRIMARY KEY,english_full_name text,phone text,guardian_name text,guardian_contact text); INSERT INTO students VALUES('old','旧 Student','+60 123','Guardian unknown',' 012-345, +60 678 ')");
 const sql=read(postgres?'drizzle-postgres/0028_student_parent_phones.sql':'drizzle/0023_student_parent_phones.sql');await db.exec(sql);
 const rows=postgres?(await db.query('SELECT * FROM students')).rows:db.prepare('SELECT * FROM students').all();assert.deepEqual({...rows[0]},{id:'old',english_full_name:'旧 Student',phone:'+60 123',guardian_name:'Guardian unknown',guardian_contact:' 012-345, +60 678 ',father_phone:null,mother_phone:null});
});
for(const postgres of [false,true])test(`create/edit canonical response, legacy preservation, old clients, recovery and unchanged scope (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres);
 if(!postgres)for(const [column,type]of [['deleted_by_role','text'],['expires_at','text'],['calendar_cleanup_status','text'],['restored_at','text'],['deleted_at','text DEFAULT CURRENT_TIMESTAMP'],['created_at','text DEFAULT CURRENT_TIMESTAMP']])await h.exec(`ALTER TABLE recovery_snapshots ADD COLUMN ${column} ${type}`);
 await h.exec("UPDATE students SET guardian_name='Unknown Guardian',guardian_contact=' 019-legacy ',phone='+60161234567' WHERE id='qa-student-1'");
 let response=await h.call('junwei',{action:'edit_student',studentId:'qa-student-1',englishFullName:'English Updated',preferredName:'中文',phone:'+60161234567',fatherPhone:'011-father',motherPhone:'012-mother',school:'New School',level:'Form 4',notes:'Saved notes'});
 assert.equal(response.status,200);assert.deepEqual([response.body.student.guardian_name,response.body.student.guardian_contact,response.body.student.father_phone,response.body.student.mother_phone],['Unknown Guardian',' 019-legacy ','011-father','012-mother']);
 response=await h.call('qa-admin',{action:'edit_student',studentId:'qa-student-1',englishFullName:'Legacy Client',guardianContact:'explicit old-client update'});assert.equal(response.status,200);assert.deepEqual([response.body.student.father_phone,response.body.student.mother_phone,response.body.student.guardian_contact],['011-father','012-mother','explicit old-client update']);
 response=await h.call('junwei',{action:'edit_student',studentId:'qa-student-1',englishFullName:'Cleared Father',fatherPhone:''});assert.equal(response.status,200);assert.deepEqual([response.body.student.father_phone,response.body.student.mother_phone,response.body.student.guardian_contact],[null,'012-mother','explicit old-client update']);
 const created=await h.call('qa-admin',{action:'add_student',englishFullName:'Parent Test',fatherPhone:'001',motherPhone:'002',preferredName:'测试'});assert.equal(created.status,201);assert.deepEqual([created.body.student.father_phone,created.body.student.mother_phone,created.body.student.guardian_contact],['001','002',null]);
 assert.equal((await h.call('qa-admin',{action:'add_student',fatherPhone:'123'})).status,400);assert.equal((await h.call('junwei',{action:'edit_student',studentId:'missing',englishFullName:'X',fatherPhone:'111'})).status,403);
 await h.call('junwei',{action:'archive_student',studentId:created.body.id,status:'ARCHIVED'});await h.call('junwei',{action:'archive_student',studentId:created.body.id,status:'ACTIVE'});
 const retained=await h.db.prepare('SELECT father_phone,mother_phone FROM students WHERE id=?').bind(created.body.id).first();assert.deepEqual({...retained},{father_phone:'001',mother_phone:'002'});
 const user=await h.auth.requireUser(h.request('qa-admin','/api/app'));
 const recovery=compile(strip(read('lib/recovery.ts')),{getDb:h.deps.getDb,normalizeStudentName:v=>v.toUpperCase(),crypto},'return {snapshotStudent:createStudentRecoverySnapshot,restoreSnapshot};');
 // Snapshot and restore both new and historical shapes, without inferring parents.
 const snap=await recovery.snapshotStudent(String(created.body.id),user);await h.exec('DELETE FROM students WHERE id=?',[created.body.id]);const restored=await recovery.restoreSnapshot(snap.snapshotId,user.id);assert.equal(restored.status,200);let saved=await h.db.prepare('SELECT father_phone,mother_phone FROM students WHERE id=?').bind(created.body.id).first();assert.deepEqual({...saved},{father_phone:'001',mother_phone:'002'});
 const old=await recovery.snapshotStudent('qa-student-1',user);const oldRow=await h.db.prepare('SELECT snapshot_json FROM recovery_snapshots WHERE id=?').bind(old.snapshotId).first();const payload=typeof oldRow.snapshot_json==='string'?JSON.parse(oldRow.snapshot_json):structuredClone(oldRow.snapshot_json);delete payload.entity.father_phone;delete payload.entity.mother_phone;await h.exec('UPDATE recovery_snapshots SET snapshot_json=? WHERE id=?',[JSON.stringify(payload),old.snapshotId]);await h.exec("DELETE FROM enrolments WHERE student_id='qa-student-1'");await h.exec("DELETE FROM students WHERE id='qa-student-1'");assert.equal((await recovery.restoreSnapshot(old.snapshotId,user.id)).status,200);saved=await h.db.prepare("SELECT guardian_contact,father_phone,mother_phone FROM students WHERE id='qa-student-1'").first();assert.deepEqual({...saved},{guardian_contact:'explicit old-client update',father_phone:null,mother_phone:null});assert.equal(h.providerCalls(),0);
});
