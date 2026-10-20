import assert from 'node:assert/strict';
import test from 'node:test';
import {model,healthModel,reportHandlers} from './support/reports-v2-runtime.mjs';
import {crossAccountFixture} from './support/cross-account-runtime.mjs';
const month='2020-02',now=new Date('2020-02-20T10:00:00Z');
const config=(extra={})=>({type:'health',month,classId:'all',studentId:'all',teacherId:'all',q:'',healthStatus:'all',...extra});
const options={user:{id:'admin',role:'MAIN_ADMIN'},classes:[{id:'a',name:'数学 Mathematics'},{id:'b',name:'English'}],students:[{id:'one',name:'同名 Alex'},{id:'two',name:'同名 Alex'},{id:'zero',name:'No records'}],teachers:[]};
const rosters=options.classes.map(c=>({...c,students:options.students}));
const lesson=(id,extra={})=>({id,class_id:'a',class_name:'数学 Mathematics',type:'REGULAR',status:'COMPLETED',lesson_date:'2020-02-01',start_time:'09:00',end_time:'10:00',session_id:`s-${id}`,session_status:'CLOSED',...extra});
const record=(id,student,status)=>({session_id:`s-${id}`,class_id:'a',student_id:student,student_name:options.students.find(s=>s.id===student)?.name??student,status});
function snapshot(lessons,records,extra={}){return model.buildReportsV2(options,config(extra),lessons,records,rosters,now);}
function fixture(){const lessons=[],records=[];for(let i=1;i<=15;i++){
 const id=`a-${String(i).padStart(2,'0')}`;lessons.push(lesson(id,{lesson_date:`2020-02-${String(i).padStart(2,'0')}`}));records.push(record(id,'one',i<=12?'PRESENT':'ABSENT'),record(id,'two',i<=9?'PRESENT':'ABSENT'));
 }lessons.push(lesson('b',{class_id:'b',class_name:'English'}));records.push({...record('b','one','ABSENT'),class_id:'b'});return {lessons,records};}
test('health levels use exact >=80 and >=60 thresholds, zero is Insufficient Data',()=>{
 for(const [p,t,expected] of [[4,5,'Healthy'],[3,5,'Watch'],[2,5,'At Risk'],[0,1,'At Risk'],[0,0,'Insufficient Data'],[7999,10000,'Watch'],[5999,10000,'At Risk']])assert.equal(healthModel.healthLevel(p,t),expected);
});
test('full selected month, per-Class denominator and separate same-name identities; combined donut counts distinct students',()=>{
 const {lessons,records}=fixture(),r=snapshot(lessons,records);const a=r.health.students.find(s=>s.classId==='a'&&s.studentId==='one');assert.deepEqual([a.present,a.total,a.level,a.consecutiveAbsences],[12,15,'Healthy',3]);
 const other=r.health.students.find(s=>s.classId==='a'&&s.studentId==='two');assert.deepEqual([other.present,other.total,other.level,other.consecutiveAbsences],[9,15,'Watch',6]);assert.equal(a.records.length,15);
 assert.equal(r.health.students.filter(s=>s.studentId==='one').length,2);assert.equal(r.health.students.filter(s=>s.name==='同名 Alex').length,4);
 // Student one is 12/16 combined (Watch), not two people or a mean of class percentages.
 assert.deepEqual(r.health.distribution,[{level:'Healthy',count:0},{level:'Watch',count:2},{level:'At Risk',count:0}]);assert.equal(r.health.insufficient,1);
 assert.equal(r.groups.length,0);
});
test('Class intersection and health filtering use each view classification, Insufficient only in All',()=>{
 const {lessons,records}=fixture(),r=snapshot(lessons,records,{classId:'a',healthStatus:'healthy'});assert.equal(r.health.students.length,1);assert.equal(r.health.students[0].studentId,'one');assert.equal(r.health.distribution[0].count,1);assert.equal(r.health.insufficient,0);
 const risk=snapshot(lessons,records,{healthStatus:'at-risk'});assert.equal(risk.health.students.length,1);assert.equal(risk.health.students[0].classId,'b');assert.equal(risk.health.distribution.reduce((n,s)=>n+s.count,0),0);
 const empty=snapshot([],[],{healthStatus:'watch'});assert.equal(empty.health.students.length,0);assert.ok(empty.health.distribution.every(s=>s.count===0));
});
test('Insufficient Data is null percentage, never fabricated 0%/Healthy',()=>{
 const r=snapshot([],[]);assert.ok(r.health.students.every(s=>s.total===0&&s.percentage===null&&s.level==='Insufficient Data'));assert.equal(r.health.insufficient,3);assert.ok(r.health.distribution.every(s=>s.count===0));
});
test('exclude future, other month, CANCELLED/REPLACED, OPEN, unknown/PENDING; retain Late/Leave semantics',()=>{
 const lessons=[lesson('late'),lesson('leave'),lesson('pending'),lesson('unknown'),lesson('future',{lesson_date:'2020-02-28'}),lesson('other',{lesson_date:'2020-01-31'}),lesson('cancel',{status:'CANCELLED'}),lesson('replaced',{status:'REPLACED'}),lesson('open',{session_status:'OPEN'})];
 const records=lessons.map(l=>record(l.id,'one',l.id==='late'?'LATE':l.id==='leave'?'LEAVE':l.id==='pending'?'PENDING':l.id==='unknown'?'UNKNOWN':'PRESENT'));
 const s=snapshot(lessons,records).health.students.find(s=>s.studentId==='one'&&s.classId==='a');assert.deepEqual([s.present,s.total,s.percentage,s.level],[1,2,50,'At Risk']);assert.deepEqual(s.records.map(r=>r.status).sort(),['A','P']);
});
test('exact Replacement fulfils original once; actual date retained, Extra separate and duplicate attendance rows deduplicated',()=>{
 const lessons=[lesson('regular'),lesson('replacement',{type:'REPLACEMENT',regular_reference:'regular',regular_date:'2020-02-01',lesson_date:'2020-02-03'}),lesson('extra',{type:'EXTRA',lesson_date:'2020-02-04'}),lesson('other-slot',{class_slot_id:'slot-2',lesson_date:'2020-02-03'})];
 const records=[record('regular','one','ABSENT'),record('replacement','one','PRESENT'),record('replacement','one','PRESENT'),record('extra','one','ABSENT'),record('other-slot','one','PRESENT')];
 const s=snapshot(lessons,records).health.students.find(s=>s.studentId==='one'&&s.classId==='a');assert.deepEqual([s.present,s.total],[2,3]);assert.match(s.records.find(r=>r.time.includes('replacement')).time,/linked Regular 2020-02-01/);assert.equal(s.records.find(r=>r.time.includes('replacement')).date,'2020-02-03');
});
test('cross-month fulfilled source excluded, historical non-roster identity retained; no date-based merging',()=>{
 const r=model.buildReportsV2(options,config(),[lesson('source',{superseded_by_completed:1}),lesson('independent'),lesson('unlinked',{type:'REPLACEMENT'})],[record('source','one','PRESENT'),record('independent','one','ABSENT'),record('unlinked','one','PRESENT')],[],now);
 assert.equal(r.health.students.length,1);assert.deepEqual([r.health.students[0].present,r.health.students[0].total],[1,2]);
});
test('streak uses chronological eligible P/A records, resets at Present, sorting supports all orders without mutating source',()=>{
 const lessons=Array.from({length:7},(_,i)=>lesson(String(i),{lesson_date:`2020-02-0${i+1}`})),records=lessons.map((l,i)=>record(l.id,'one',[0,1,3,4,5].includes(i)?'ABSENT':'PRESENT'));
 const r=snapshot([...lessons].reverse(),[...records].reverse()),s=r.health.students.find(s=>s.studentId==='one'&&s.classId==='a');assert.equal(s.consecutiveAbsences,3);assert.deepEqual(s.records.map(r=>r.status),['A','A','P','A','A','A','P']);
 const f=fixture(),students=snapshot(f.lessons,f.records).health.students,before=structuredClone(students);
 assert.equal(healthModel.rankHealthStudents(students,'lowest')[0].classId,'b');assert.equal(healthModel.rankHealthStudents(students,'highest')[0].percentage,80);assert.equal(healthModel.rankHealthStudents(students,'consecutive')[0].consecutiveAbsences,6);assert.equal(healthModel.rankHealthStudents(students,'highest').at(-1).percentage,null);assert.deepEqual(students,before);
});
test('configuration validates health filters and persists round-trip without altering legacy configs',()=>{
 const c=model.reportConfig(new URLSearchParams('type=health&month=2020-02&classId=a&healthStatus=at-risk'));assert.equal(c.healthStatus,'at-risk');assert.deepEqual(model.reportConfig(model.reportParams(c)),c);assert.throws(()=>model.reportConfig(new URLSearchParams('type=health&healthStatus=unknown')),r=>r.status===400);assert.equal(model.reportConfig(new URLSearchParams('type=class')).healthStatus,undefined);
});
for(const postgres of [false,true])test(`server Health scope, exact Replacement and no PDF (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres),handlers=reportHandlers(h);
 await h.exec("UPDATE lesson_instances SET lesson_date='2020-02-01',start_time='09:00',end_time='10:00',status='COMPLETED' WHERE id='qa-fixed-occ'");
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status)VALUES('health-source-session','qa-fixed-occ','qa-fixed','qa-junwei','health-source','health-source','2020-02-01T12:00:00Z','CLOSED')");
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('health-source-record','health-source-session','qa-student-1','qa-fixed','QA Student 1','ABSENT','QR')");
 await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)VALUES('health-replacement','qa-fixed','qa-fixed-slot','qa-junwei','REPLACEMENT','COMPLETED','2020-02-02','10:00','11:00','qa-fixed-occ')");
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status)VALUES('health-replacement-session','health-replacement','qa-fixed','qa-junwei','health-replacement','health-replacement','2020-02-02T12:00:00Z','CLOSED')");
 await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES('health-replacement-record','health-replacement-session','qa-student-1','qa-fixed','QA Student 1','PRESENT','QR')");
 const read=(actor,query='',route=handlers.data)=>route(h.request(actor,`/api/reports${route===handlers.pdf?'/pdf':''}?type=health&month=2020-02&${query}`));
 const before=await h.db.prepare('SELECT id,status FROM attendance_records ORDER BY id').all();
 for(const actor of ['qa-admin','junwei','ngck']){const response=await read(actor);assert.equal(response.status,200);const body=await response.json(),row=body.health.students.find(s=>s.studentId==='qa-student-1'&&s.classId==='qa-fixed');assert.deepEqual([row.present,row.total,row.percentage],[1,1,100]);assert.equal(row.records[0].date,'2020-02-02');}
 const outsider=await(await read('qa-outsider')).json();assert.deepEqual(outsider.health.students,[]);
 assert.equal((await read('qa-outsider','classId=qa-fixed')).status,403);assert.equal((await read('junwei','classId=foreign')).status,403);assert.equal((await read('junwei','healthStatus=bad')).status,400);
 // Individual temporary participation does not grant whole-Class reporting.
 await h.exec("UPDATE lesson_instances SET substitute_teacher_id='qa-outsider' WHERE id='health-replacement'");assert.equal((await read('qa-outsider','classId=qa-fixed')).status,403);
 assert.equal((await read('junwei','v=2',handlers.pdf)).status,400);assert.equal((await read('qa-admin','v=2',handlers.pdf)).status,400);
 assert.deepEqual(await h.db.prepare('SELECT id,status FROM attendance_records ORDER BY id').all(),before);assert.equal(h.providerCalls(),0);
});
