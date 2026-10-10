import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { compile } from './support/route-runtime.mjs';
const source=(await readFile(new URL('../app/api/qr/route.ts',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
function harness(t) {
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
  sqlite.exec(`CREATE TABLE classes(id TEXT,status TEXT,name TEXT,subject TEXT);CREATE TABLE lesson_instances(id TEXT,lesson_date TEXT,start_time TEXT,end_time TEXT,type TEXT);
    CREATE TABLE attendance_sessions(id TEXT,class_id TEXT,lesson_instance_id TEXT,status TEXT,expires_at TEXT,qr_token_hash TEXT);
    CREATE TABLE students(id TEXT,english_full_name TEXT,normalized_english_name TEXT,school TEXT,level TEXT,status TEXT);
    CREATE TABLE enrolments(class_id TEXT,student_id TEXT,status TEXT);
    CREATE TABLE attendance_records(id TEXT,attendance_session_id TEXT,student_id TEXT,class_id TEXT,student_name_snapshot TEXT,status TEXT,method TEXT,check_in_time TEXT,UNIQUE(attendance_session_id,student_id));
    INSERT INTO classes VALUES('class','ACTIVE','QA Class','Math');INSERT INTO lesson_instances VALUES('lesson','2026-10-10','18:00','19:00','REGULAR');
    INSERT INTO attendance_sessions VALUES('session','class','lesson','OPEN','2099-01-01','hashed');
    INSERT INTO students VALUES('a','Same Name','same name','School A','F4','ACTIVE'),('b','Same Name','same name','School B','F4','ACTIVE'),('other','Other Person','other person','Secret school','F5','ACTIVE'),('not-enrolled','Same Name','same name','School X','F4','ACTIVE');
    INSERT INTO enrolments VALUES('class','a','ACTIVE'),('class','b','ACTIVE'),('class','other','ACTIVE');`);
  const db={prepare(sql){let args=[];return {bind(...v){args=v;return this;},async first(){return sqlite.prepare(sql).get(...args)??null;},async all(){return {results:sqlite.prepare(sql).all(...args)};},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};}};}};
  const {POST,GET}=compile(source,{getDb:()=>db,sha256:async()=> 'hashed',normalizeStudentName:name=>name.trim().toLowerCase(),malaysiaLessonTiming:()=>({active:true})},'return {POST,GET};');
  const call=async body=>{const response=await POST(new Request('https://fake.test/api/qr',{method:'POST',body:JSON.stringify({token:'token',englishFullName:'Same Name',...body})}));return {status:response.status,body:await response.json()};};
  return {sqlite,call,get:()=>GET(new Request('https://fake.test/api/qr?token=token'))};
}
test('same-name QR asks for self-supplied school/level without revealing matches or roster; selects only exact enrolled identity',async t=>{
  const h=harness(t);const ambiguous=await h.call({});assert.equal(ambiguous.status,409);assert.equal(ambiguous.body.code,'NAME_DETAILS_REQUIRED');
  assert.doesNotMatch(JSON.stringify(ambiguous.body),/School A|School B|Other Person|Secret school|studentId|candidates/);
  assert.doesNotMatch(JSON.stringify(await (await h.get()).json()),/Same Name|Other Person|school|students/);
  assert.equal((await h.call({school:'School X',level:'F4',studentId:'a'})).status,409);
  assert.equal((await h.call({school:' school b ',level:'f4'})).status,201);
  assert.equal(h.sqlite.prepare('SELECT student_id FROM attendance_records').get().student_id,'b');
});
test('repeat and simultaneous QR submissions remain one record per student/session and preserve Teacher correction and QR provenance',async t=>{
  const h=harness(t);const responses=await Promise.all([h.call({school:'School A',level:'F4'}),h.call({school:'School A',level:'F4'})]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,201]);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,1);
  h.sqlite.exec("UPDATE attendance_records SET status='ABSENT'");const before=h.sqlite.prepare('SELECT * FROM attendance_records').get();
  const again=await h.call({school:'School A',level:'F4'});assert.equal(again.status,200);assert.equal(again.body.alreadyRecorded,true);assert.equal(again.body.status,'ABSENT');assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').get(),before);
});
test('identical name/school/level remains ambiguous and closed session rejects writes',async t=>{
  const h=harness(t);h.sqlite.exec("UPDATE students SET school='School A' WHERE id='b'");assert.equal((await h.call({school:'School A',level:'F4'})).status,409);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get().n,0);
  h.sqlite.exec("UPDATE attendance_sessions SET status='CLOSED'");assert.equal((await h.call({school:'School A',level:'F4'})).status,410);
});

test('QR may fill an untouched PENDING placeholder, while enrolment and student status are mandatory',async t=>{
 const h=harness(t);h.sqlite.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,status)VALUES('pending','session','a','class','PENDING')");
 assert.equal((await h.call({school:'School A',level:'F4'})).status,201);assert.equal(h.sqlite.prepare("SELECT method FROM attendance_records WHERE id='pending'").get().method,'QR');
 h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='b'");assert.equal((await h.call({school:'School B',level:'F4'})).status,409);
 h.sqlite.exec("UPDATE students SET status='ARCHIVED' WHERE id='a'");assert.equal((await h.call({school:'School A',level:'F4'})).status,404);
});
