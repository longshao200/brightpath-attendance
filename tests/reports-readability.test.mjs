import assert from 'node:assert/strict';
import test from 'node:test';
import {model,reportHandlers} from './support/reports-v2-runtime.mjs';
import {crossAccountFixture} from './support/cross-account-runtime.mjs';
const options={user:{id:'admin',role:'MAIN_ADMIN'},classes:[{id:'a',name:'Math 数学'},{id:'b',name:'English'}],students:[{id:'student',name:'Alex 陈'}]};
const rosters=options.classes.map(c=>({...c,students:options.students}));
const config=(type,extra={})=>({type,month:'2026-10',classId:'all',studentId:'all',q:'',...extra});
const now=new Date('2026-10-20T08:00:00Z');
const lesson=(id,extra={})=>({id,class_id:'a',class_name:'Math 数学',lesson_date:'2026-10-03',start_time:'19:45:00',end_time:'21:15:00',type:'REGULAR',status:'COMPLETED',session_id:`session-${id}`,session_status:'CLOSED',...extra});
const build=(type,lessons,records=[],extra={})=>model.buildReportsV2(options,config(type,extra),lessons,records,rosters,now);
test('Class notes read each eligible saved session once at actual date/type and never alter the Class PDF',()=>{
 const lessons=[lesson('original',{superseded_by_completed:1,lesson_note:'Original'}),lesson('replacement',{type:'REPLACEMENT',regular_reference:'original',lesson_date:'2026-10-07',lesson_note:'中文 revision'}),lesson('extra',{type:'EXTRA',lesson_date:'2026-10-07',lesson_note:'  '}),lesson('open',{session_status:'OPEN',lesson_note:'Draft'}),lesson('cancelled',{status:'CANCELLED',lesson_note:'Cancelled'})];
 const records=[{session_id:'session-replacement',class_id:'a',student_id:'student',student_name:'Alex 陈',status:'PRESENT'}];
 const r=build('class',lessons,[...records,...records]);
 assert.deepEqual(r.groups[0].lessonNotes.map(n=>[n.id,n.date,n.type,n.note]),[['session-extra','2026-10-07','EXTRA','  '],['session-replacement','2026-10-07','REPLACEMENT','中文 revision']]);
 const plain=build('class',lessons.map(l=>({...l,lesson_note:null})),records);
 assert.deepEqual(model.reportsV2PdfSections(r),model.reportsV2PdfSections(plain));
 assert.deepEqual(r.groups[1].lessonNotes,[]);
});
test('Student screen and PDF calendars retain every same-day mark across Classes; screen lesson matrix stays unchanged',()=>{
 const lessons=[lesson('a'),lesson('extra',{type:'EXTRA'}),lesson('b',{class_id:'b',class_name:'English'})];
 const records=lessons.map((l,i)=>({session_id:l.session_id,class_id:l.class_id,student_id:'student',student_name:'Alex 陈',status:i===1?'ABSENT':'PRESENT'}));
 const r=build('student',lessons,records),g=r.groups[0];
 assert.deepEqual(g.calendar.days,Array.from({length:31},(_,i)=>String(i+1)));assert.deepEqual(g.calendar.rows.map(r=>r.id),['a','b']);
 assert.equal(g.calendar.rows[0].cells[2].value,'P / A');assert.equal(g.calendar.rows[1].cells[2].value,'P');assert.equal(g.calendar.rows[0].cells[0].value,'');
 assert.equal(g.matrix.days.length,2);assert.deepEqual(model.reportsV2PdfSections(r)[0].headers,['Class Name',...g.calendar.days]);assert.equal(model.reportsV2PdfSections(r)[0].rows[0][3],'P\nA');
});
for(const postgres of [false,true])test(`authorized read-only schedules, bilingual options and saved session notes (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres),{data}=reportHandlers(h),month=h.today.slice(0,7);
 await h.exec("UPDATE class_weekly_slots SET weekday=2,start_time='19:45',end_time='21:15' WHERE id='qa-fixed-slot'");
 await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type,status)VALUES('report-second','qa-fixed',4,?,'17:00','18:00','FIXED','OTHER','ACTIVE'),('disabled-report','qa-fixed',5,?,'12:00','13:00','FIXED','OTHER','DISABLED'),('future-report','qa-fixed',6,'2099-01-01','12:00','13:00','FIXED','OTHER','ACTIVE')",[h.today,h.today]);
 await h.exec("UPDATE students SET preferred_name='小明' WHERE id='qa-student-1'");
 await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status,lesson_note)VALUES('report-notes','qa-fixed-occ','qa-fixed','qa-junwei','report-notes','report-notes',?,'CLOSED','实际 Lesson Note')",[`${h.today}T23:59:00Z`]);
 const before=await h.db.prepare('SELECT id,status,lesson_note FROM attendance_sessions ORDER BY id').all();
 const response=await data(h.request('junwei',`/api/reports?type=class&month=${month}`));assert.equal(response.status,200);const report=await response.json(),g=report.groups.find(g=>g.id==='qa-fixed');
 assert.deepEqual(g.schedule,[{weekday:2,start:'19:45',end:'21:15'},{weekday:4,start:'17:00',end:'18:00'}]);assert.equal(g.lessonNotes.length,1);assert.equal(g.lessonNotes[0].note,'实际 Lesson Note');
 const opts=await(await data(h.request('junwei','/api/reports?options=1'))).json();assert.equal(opts.students.find(s=>s.id==='qa-student-1').preferredName,'小明');
 assert.deepEqual(await h.db.prepare('SELECT id,status,lesson_note FROM attendance_sessions ORDER BY id').all(),before);assert.equal(h.providerCalls(),0);
});
