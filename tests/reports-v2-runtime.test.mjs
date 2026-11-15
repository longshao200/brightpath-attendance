import assert from 'node:assert/strict';
import test from 'node:test';
import {crossAccountFixture} from './support/cross-account-runtime.mjs';
import {readFileSync} from 'node:fs';
import {component,hooks,elements,text,primitives} from './support/component-runtime.mjs';
import {model,reportHandlers} from './support/reports-v2-runtime.mjs';
const config=(type,extra={})=>({type,month:'2026-10',classId:'all',studentId:'all',teacherId:'all',q:'',...extra});
const options={user:{id:'admin',role:'MAIN_ADMIN'},classes:[{id:'a',name:'数学 Mathematics'},{id:'b',name:'English'},{id:'empty',name:'Empty'}],students:[{id:'one',name:'Alex 陈'},{id:'two',name:'Alex 陈'}],teachers:[{id:'t',name:'Teacher 陈'},{id:'zero',name:'Zero'}]};
const rosters=[{...options.classes[0],students:options.students},{...options.classes[1],students:[options.students[0]]},{...options.classes[2],students:[]}];
const now=new Date('2026-10-20T08:00:00Z');
const lesson=(id,extra={})=>({id,class_id:'a',class_name:'数学 Mathematics',lesson_date:'2026-10-01',start_time:'09:00',end_time:'10:30',type:'REGULAR',status:'COMPLETED',session_id:`s-${id}`,session_status:'CLOSED',actual_teacher_id:'t',...extra});
const records=[{session_id:'s-original',class_id:'a',student_id:'one',student_name:'Alex 陈',status:'ABSENT'},{session_id:'s-replacement',class_id:'a',student_id:'one',student_name:'Alex 陈',status:'PRESENT'},{session_id:'s-extra',class_id:'a',student_id:'two',student_name:'Alex 陈',status:'LEAVE'},{session_id:'s-b',class_id:'b',student_id:'one',student_name:'Alex 陈',status:'LATE'}];
const lessons=[lesson('original',{superseded_by_completed:1}),lesson('replacement',{type:'REPLACEMENT',regular_reference:'original',regular_date:'2026-10-01',lesson_date:'2026-10-03'}),lesson('extra',{type:'EXTRA',lesson_date:'2026-10-03',class_slot_id:'second'}),lesson('b',{class_id:'b',class_name:'English'}),lesson('cancelled',{status:'CANCELLED'}),lesson('future',{lesson_date:'2026-10-30',session_status:'OPEN'}),lesson('open',{session_status:'OPEN',lesson_date:'2026-10-15'})];
const build=(type,extra={},ls=lessons,rs=records)=>model.buildReportsV2(options,config(type,extra),ls,rs,rosters,now);
test('MYT default changes month at Malaysia midnight; invalid months/types rejected',()=>{assert.equal(model.malaysiaReportMonth(new Date('2026-12-31T16:01:00Z')),'2027-01');assert.throws(()=>model.reportConfig(new URLSearchParams('month=2026-13')));assert.throws(()=>model.reportConfig(new URLSearchParams('type=substitute')));});
test('student partial name search returns every class, retains homonyms and class intersection',()=>{const r=build('class_students',{q:'lEx'});assert.deepEqual(r.groups.map(g=>g.id),['a','b']);assert.deepEqual(r.groups[0].students.map(s=>s.id),['one','two']);assert.deepEqual(build('class_students',{q:'陈',classId:'b'}).groups.map(g=>g.id),['b']);assert.equal(build('class_students',{q:'absent'}).groups.length,0);});
test('current roster ignores month while empty classes are retained without search',()=>{assert.equal(build('class_students').groups[2].students.length,0);const other=model.buildReportsV2(options,config('class_students',{month:'2024-02'}),lessons,records,rosters,now);assert.deepEqual(other.groups,build('class_students').groups);assert.equal(other.disclaimer,'');});
test('calendar matrices use exact replacement fulfilment and independent Extra; blank future/open; compatibility marks',()=>{const g=build('class').groups[0].matrix;assert.equal(g.days.length,31);assert.equal(g.dates[2],'2026-10-03');assert.equal(g.rows[0].cells[2].value,'P');assert.equal(g.rows[1].cells[2].value,'A');assert.equal(g.rows[0].cells.filter(c=>c.value==='P').length,1);assert.equal(g.rows[0].cells.some(c=>c.value==='A'),false);assert.equal(g.rows[1].cells.filter(c=>c.value==='A').length,1);assert.match(g.lessonTimes.find(l=>l.time.includes('replacement')).time,/linked Regular 2026-10-01/);assert.equal(g.lessonTimes.find(l=>l.time.includes('replacement')).date,'2026-10-03');assert.ok(g.rows.every(r=>r.cells.slice(-2).every(c=>c.value==='')));});
test('same-date separate weekly slots retain identities; unlinked replacement never collapses by date',()=>{const r=build('class',{},[lesson('first'),lesson('second',{class_slot_id:'second'}),lesson('unlinked',{type:'REPLACEMENT'})],[]);assert.equal(r.groups[0].matrix.days.length,31);assert.equal(r.groups[0].matrix.lessonTimes.length,3);});
test('student matrices preserve multiple class enrolments with class-scoped numbers and historical withdrawn students',()=>{const r=build('student',{studentId:'one'});assert.equal(r.groups.length,1);assert.deepEqual(r.groups[0].matrix.rows.map(r=>r.id),['a','b']);assert.equal(r.groups[0].matrix.rows[1].cells[0].value,'P');const historical=model.buildReportsV2(options,config('student',{studentId:'one'}),lessons,records,rosters.map(r=>({...r,students:[]})),now);assert.equal(historical.groups[0].matrix.rows.length,2);});
test('teacher totals count actual teacher, exact replacement once, Extra independently; exclude cancelled/open/future and zero records',()=>{const r=build('teacher');assert.deepEqual(r.groups[0].summary,{completed:3,minutes:270,classes:2});assert.deepEqual(r.groups[1].summary,{completed:0,minutes:0,classes:0});assert.equal(r.groups[0].records.length,7);assert.equal(build('teacher',{teacherId:'zero'}).groups.length,1);assert.equal(model.scheduledMinutes('23:00','01:00'),120);});
test('cross-month superseded regular is not completed twice; replacement attributed only to actual occurrence teacher',()=>{const r=build('teacher',{},[lesson('regular',{superseded_by_completed:1}),lesson('replacement',{actual_teacher_id:'zero',type:'REPLACEMENT',regular_reference:'regular'})],[]);assert.equal(r.groups[0].summary.completed,0);assert.equal(r.groups[1].summary.completed,1);});
test('PDF sections use same snapshot, exact group data, empty search, A4 width and calendar dates',()=>{const r=build('class_students',{q:'Alex',classId:'b'}),s=model.reportsV2PdfSections(r);assert.equal(s.length,1);assert.deepEqual(s[0].headers,['No.','Student Name']);assert.deepEqual(s[0].rows,[['1','Alex 陈']]);assert.match(model.reportsV2PdfSections(build('class_students',{q:'missing'}))[0].heading,/No matching/);const many=build('class',{},Array.from({length:27},(_,i)=>lesson(`l${i}`)),[]);const pages=model.reportsV2PdfSections(many);assert.equal(pages.filter(p=>p.heading.startsWith('数学')&&!p.heading.includes('Times')).length,1);assert.deepEqual(pages[0].headers,['Student Name',...Array.from({length:31},(_,i)=>String(i+1))]);assert.equal(pages.some(p=>p.heading.includes('Times')),false);assert.ok(pages.every(p=>Math.abs(p.widths.reduce((a,b)=>a+b,0)-758)<0.01));});
for(const postgres of [false,true])test(`authenticated report/PDF scopes, search, actual SQL and read-only behavior (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres),{data,pdf}=reportHandlers(h),month=h.today.slice(0,7);
 const call=(actor,p,handler=data)=>{const params=new URLSearchParams(p);if(!params.has('month'))params.set('month',month);return handler(h.request(actor,`/api/reports${handler===pdf?'/pdf':''}?${params}`));};
 let response=await call('junwei','options=1'),o=await response.json();assert.equal(response.status,200);assert.deepEqual(o.classes.map(c=>c.id).sort(),['qa-fixed','qa-team']);assert.deepEqual(o.teachers,[]);
 await h.exec("UPDATE students SET preferred_name='小明',english_full_name='陈 Alex' WHERE id IN ('qa-student-1','qa-student-2')");
 response=await call('junwei','type=class_students&q=Alex');let r=await response.json();assert.equal(r.groups.length,2);assert.equal(r.groups[0].students.length,2);assert.ok(r.groups[0].students.every(s=>s.name==='陈 Alex · 小明'));
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type) VALUES('private','Private','X','qa-outsider',1,?,'09:00','10:00','OTHER')",[h.today]);
 for(const query of ['type=class&classId=private','type=student&classId=private','type=teacher']){assert.equal((await call('junwei',query)).status,403);assert.equal((await call('junwei',`${query}&v=2`,pdf)).status,403);}
 // Temporary individual-lesson teacher cannot read the private class or roster.
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES('temp','private','qa-junwei','EXTRA','ACTIVE',?,'09:00','10:00')",[h.today]);
 assert.equal((await call('junwei','type=class&classId=private')).status,403);
 // Stored session teacher overrides the Class/lesson teacher. Exact replacement
 // fulfils that Regular once; Extra remains a second independent occurrence.
 const add=async(id,type,teacher,source=null)=>{
  await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,replaces_lesson_id)VALUES(?,'qa-fixed','qa-fixed-slot','qa-junwei',?,'COMPLETED','2020-02-01','09:00','10:30',?)",[id,type,source]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status)VALUES(?,?,'qa-fixed',?,?,?,'2020-02-01T12:00:00Z','CLOSED')",[`${id}-session`,id,teacher,id,id]);
 };
 await add('report-original','REGULAR','qa-ngck');
 let teachers=await(await call('qa-admin','type=teacher&month=2020-02')).json();
 assert.equal(teachers.groups.find(t=>t.id==='qa-ngck').summary.completed,1);assert.equal(teachers.groups.find(t=>t.id==='qa-junwei').summary.completed,0);
 await add('report-replacement','REPLACEMENT','qa-junwei','report-original');await add('report-extra','EXTRA','qa-ngck');
 teachers=await(await call('qa-admin','type=teacher&month=2020-02')).json();
 assert.deepEqual(teachers.groups.find(t=>t.id==='qa-junwei').summary,{completed:1,minutes:90,classes:1});assert.deepEqual(teachers.groups.find(t=>t.id==='qa-ngck').summary,{completed:1,minutes:90,classes:1});
 const before=await h.db.prepare('SELECT id,status FROM lesson_instances ORDER BY id').all();
 response=await call('junwei','type=class_students&q=Alex&classId=qa-fixed&v=2&groupId=qa-team',pdf);assert.equal(response.status,403);
 response=await call('junwei','type=class_students&q=missing&v=2',pdf);assert.equal(response.status,200);assert.match(Buffer.from(await response.arrayBuffer()).toString('latin1'),/No matching records/);
 response=await call('junwei','type=class_students&q=Alex&v=2&groupId=qa-fixed',pdf);assert.equal(response.status,200);assert.match(response.headers.get('content-disposition'),new RegExp(`${month}\\.pdf`));
 assert.deepEqual(await h.db.prepare('SELECT id,status FROM lesson_instances ORDER BY id').all(),before);assert.equal(h.providerCalls(),0);
 assert.equal((await call('qa-admin','type=teacher')).status,200);
});

test('Class calendar keeps same-day P/A in deterministic order, actual replacement/Extra dates and PDF cells',()=>{
 const ls=[lesson('regular',{lesson_date:'2026-10-02'}),lesson('replacement',{type:'REPLACEMENT',regular_reference:'regular',lesson_date:'2026-10-07',start_time:'10:00'}),lesson('extra',{type:'EXTRA',lesson_date:'2026-10-07',start_time:'14:00'})];
 const rs=['replacement','extra'].map((id,i)=>({session_id:`s-${id}`,class_id:'a',student_id:'one',student_name:'Alex 陈',status:i?'ABSENT':'PRESENT'}));
 const r=build('class',{classId:'a'},ls,rs),m=r.groups[0].matrix;
 assert.equal(m.rows[0].cells[1].value,'');assert.equal(m.rows[0].cells[6].value,'P / A');
 assert.deepEqual(m.rows[0].cells[6].marks.map(m=>m.status),['P','A']);assert.match(m.rows[0].cells[6].detail,/10:00.*P[\s\S]*14:00.*A/);
 const sections=model.reportsV2PdfSections(r);assert.equal(sections.length,1);assert.equal(sections[0].rows[0][7],'P\nA');
});
for(const [month,count] of [['2024-02',29],['2025-02',28],['2026-04',30],['2026-10',31]])test(`Class calendar includes only valid dates in ${month}`,()=>{
 const r=model.buildReportsV2(options,config('class',{month}),[],[],rosters,now);
 for(const g of r.groups){assert.equal(g.matrix.days.length,count);assert.equal(g.matrix.dates.at(-1),`${month}-${count}`);assert.ok(g.matrix.rows.every(r=>r.cells.length===count&&r.cells.every(c=>c.value==='')));}
});

// Synthetic local databases only: report reads must preserve every historical row.
for(const postgres of [false,true])test(`Class Attendance active scope, stale IDs, PDFs and preserved history (${postgres?'Postgres':'SQLite'})`,async t=>{
 const h=await crossAccountFixture(t,postgres),{data,pdf}=reportHandlers(h);
 for(const [id,status] of [['archived','ARCHIVED'],['removed','REMOVED']])await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,status,calendar_sync_enabled)VALUES(?,?,'QA','qa-junwei',2,'2020-01-01','09:00','10:00','OTHER',?,0)",[id,`QA ${id} Class`,status]);
 for(const id of ['qa-fixed','archived','removed']){
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,'qa-junwei','EXTRA','COMPLETED','2020-02-04','09:00','10:00',0)",[`active-scope-lesson-${id}`,id]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,status,qr_token_hash,qr_access_code,expires_at,closed_at,lesson_note)VALUES(?,?,?,'qa-junwei','CLOSED',?,?,'2020-02-04T02:00:00Z','2020-02-04T02:00:00Z',?)",[`active-scope-session-${id}`,`active-scope-lesson-${id}`,id,`token-${id}`,`code-${id}`,`Keep ${id} note`]);
  await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method)VALUES(?,?,'qa-student-1',?,'QA Student 1','PRESENT','MANUAL_CORRECTION')",[`active-scope-record-${id}`,`active-scope-session-${id}`,id]);
 }
 const call=(actor,query,handler=data)=>handler(h.request(actor,`/api/reports?month=2020-02&${query}`));
 const before={};for(const table of ['attendance_records','attendance_sessions','lesson_instances','class_weekly_slots'])before[table]=await h.exec(`SELECT * FROM ${table} ORDER BY id`);
 const historyBefore=(await h.get('qa-admin')).body.history.filter(s=>String(s.id).startsWith('active-scope-'));
 assert.equal(historyBefore.length,3);
 for(const actor of ['qa-admin','junwei','ngck']){
  const r=await call(actor,'type=class');assert.equal(r.status,200);const report=await r.json();assert.deepEqual(report.groups.map(g=>g.id).sort(),['qa-fixed','qa-team']);
  assert.equal((await call(actor,'type=class&classId=qa-fixed')).status,200);
 }
 for(const actor of ['qa-admin','junwei'])for(const id of ['archived','removed']){
  assert.equal((await call(actor,`type=class&classId=${id}`)).status,403);
  assert.equal((await call(actor,`type=class&classId=${id}&v=2`,pdf)).status,403);
  assert.equal((await call(actor,`type=class&id=${id}&start=2020-02-01&end=2020-02-29`,pdf)).status,403);
  assert.equal((await call(actor,`type=class&v=2&groupId=${id}`,pdf)).status,403);
 }
 for(const handler of [data,pdf]){
  assert.equal((await call('qa-outsider',`type=class&classId=qa-fixed${handler===pdf?'&v=2':''}`,handler)).status,403);
  assert.equal((await call('unauthenticated',`type=class${handler===pdf?'&v=2':''}`,handler)).status,401);
 }
 const options=await(await call('junwei','options=1')).json();assert.ok(options.classes.some(c=>c.id==='archived'));assert.ok(options.classes.some(c=>c.id==='removed'),'shared options retain other reports historical scope');
 const student=await(await call('junwei','type=student&studentId=qa-student-1')).json();assert.deepEqual(student.groups[0].matrix.rows.map(r=>r.id).sort(),['archived','qa-fixed','qa-team','removed']);
 const teacher=await(await call('qa-admin','type=teacher')).json();assert.equal(teacher.groups.find(g=>g.id==='qa-junwei').summary.completed,3);
 for(const actor of ['qa-admin','junwei','ngck']){
  const response=await call(actor,'type=health');assert.equal(response.status,200);const health=await response.json();
  assert.ok(health.health.students.every(row=>['qa-fixed','qa-team'].includes(row.classId)));
  assert.equal(health.health.students.find(row=>row.classId==='qa-fixed'&&row.studentId==='qa-student-1').total,1);
  const selected=await(await call(actor,'type=health&classId=qa-fixed')).json();assert.ok(selected.health.students.length>0);assert.ok(selected.health.students.every(row=>row.classId==='qa-fixed'));
 }
 for(const actor of ['qa-admin','junwei'])for(const id of ['archived','removed'])assert.equal((await call(actor,'type=health&classId='+id)).status,403);
 assert.equal((await call('qa-outsider','type=health&classId=qa-fixed')).status,403);
 const roster=await(await call('junwei','type=class_students')).json();assert.deepEqual(roster.groups.map(g=>g.id).sort(),['qa-fixed','qa-team']);
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 for(const query of ['type=class&v=2','type=class&v=2&classId=qa-fixed','type=class&start=2020-02-01&end=2020-02-29','type=class&layout=monthly&start=2020-02-01&end=2020-02-29','type=class&layout=weekly&start=2020-02-03&end=2020-02-09']){
  const response=await call('junwei',query,pdf);assert.equal(response.status,200,query);
  const task=getDocument({data:new Uint8Array(await response.arrayBuffer()),useSystemFonts:true});const doc=await task.promise;let text='';
  try{for(let n=1;n<=doc.numPages;n++)text+=(await(await doc.getPage(n)).getTextContent()).items.map(i=>i.str??'').join(' ');}finally{await task.destroy();}
  assert.match(text,/QA FIXED shared/,query);assert.doesNotMatch(text,/QA archived Class|QA removed Class/,query);
 }
 // No active authorized Classes is an empty report, never an inactive fallback.
 await h.exec("UPDATE classes SET status='ARCHIVED' WHERE id IN ('qa-fixed','qa-team')");
 const empty=await(await call('junwei','type=class')).json();assert.deepEqual(empty.groups,[]);
 const emptyHealth=await(await call('junwei','type=health')).json();assert.deepEqual(emptyHealth.health.students,[]);assert.ok(emptyHealth.health.distribution.every(row=>row.count===0));
 for(const table of ['attendance_records','attendance_sessions','class_weekly_slots'])assert.deepEqual(await h.exec(`SELECT * FROM ${table} ORDER BY id`),before[table],table);
 // Bootstrap History may materialize future rows; existing historical lessons are immutable.
 const originalLessons=(await h.exec('SELECT * FROM lesson_instances ORDER BY id')).results.filter(r=>before.lesson_instances.results.some(old=>old.id===r.id));assert.deepEqual(originalLessons,before.lesson_instances.results);
 const historyAfter=(await h.get('qa-admin')).body.history.filter(s=>String(s.id).startsWith('active-scope-'));assert.deepEqual(historyAfter,historyBefore);
 assert.equal(h.providerCalls(),0);
});

test('Class Attendance dropdown and saved selections use active scope without changing other report options',async()=>{
 const source=readFileSync(new URL('../components/reports-v2.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
 const titles={class_students:'Student List',student:'Student Attendance',class:'Class Attendance',teacher:'Teacher Attendance',health:'Attendance Health'};
 for(const role of ['MAIN_ADMIN','TEACHER']){
  const state=hooks();let effect,started=false,url;
  const options={user:{id:'qa-ui',role,teacherId:role==='TEACHER'?'teacher':null},classes:[{id:'active',name:'Active Class',status:'ACTIVE'},{id:'archived',name:'Archived Class',status:'ARCHIVED'},{id:'removed',name:'Removed Class',status:'REMOVED'}],students:[],teachers:[]};
  const saved={class:{...config('class'),classId:'archived'},health:{...config('health'),classId:'archived'}};
  const render=component(source,{...primitives(source),...model,REPORT_TITLES:titles,useState:state.useState,useEffect:fn=>{if(!started){started=true;effect=fn;}},fetch:async()=>({ok:true,json:async()=>options}),window:{location:{search:'',assign:value=>{url=value;}}},sessionStorage:{getItem:()=>JSON.stringify(saved),setItem(){}},HeartPulse:'HeartPulse',BookOpen:'BookOpen',Users:'Users',UserRound:'UserRound',CalendarCheck:'CalendarCheck'},'ReportsV2');
  const tree=()=>{state.reset();return render({});};tree();effect();await new Promise(resolve=>setImmediate(resolve));
  const card=name=>{const node=elements(tree()).find(n=>n.type==='button'&&text(n).startsWith(name));assert.ok(node,name);node.props.onClick();};
  card('Class Attendance');
  let nodes=elements(tree()),select=nodes.find(n=>n.type==='select'&&n.props['aria-label']==='Class');
  assert.equal(select.props.value,'all','inactive persisted selection is invalidated before Run');
  assert.deepEqual(elements(select).filter(n=>n.type==='option').map(n=>[n.props.value,text(n)]),[['all',role==='TEACHER'?'All My Classes':'All Classes'],['active','Active Class']]);
  nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.equal(new URL(url,'http://qa.local').searchParams.get('classId'),'all');
  card('Attendance Health');select=elements(tree()).find(n=>n.type==='select'&&n.props['aria-label']==='Class');
  assert.equal(select.props.value,'all');assert.deepEqual(elements(select).filter(n=>n.type==='option').map(n=>n.props.value),['all','active']);
 }
});
