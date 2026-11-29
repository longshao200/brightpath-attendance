import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';
const source=await read('lib/email-notifications.ts');
const config={apiKey:'test-only',from:'BrightPath <test@example.test>',baseUrl:new URL('https://brightpath.example.test')};
// Week Monday 2026-10-19 .. Sunday 2026-10-25. Sunday 21:00 Malaysia = 13:00Z.
const runAt='2026-10-25T13:00:00.000Z';
async function setup(t,fetcher){
 const h=await qrHarness(t,{pg:true});const messages=[];
 const mail=compile(source,{malaysiaLessonWindow:h.deps.malaysiaLessonWindow,fetch:async(url,init)=>{const request={url,init,body:JSON.parse(init.body)};messages.push(request);return fetcher?fetcher(request,messages.length):Response.json({id:`test-${messages.length}`});}},'return {weeklyNotePeriod,processWeeklyNoteReminders,processDueReminders};');
 async function lesson(id,{date='2026-10-21',teacher='alice',savedTeacher=teacher,substitute=null,note=null,sessionStatus='CLOSED',lessonStatus='COMPLETED',type='REGULAR',classId='class'}={}){
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,?,?,?,?,?,?,'18:00','18:30')",[id,classId,teacher,substitute,type,lessonStatus,date]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES(?,?,?,?,?,?,?,?,?,'2026-10-19T10:30:00Z')",[`session-${id}`,id,classId,savedTeacher,`hash-${id}`,`code-${id}`,sessionStatus,note,'2026-10-19T10:45:00Z']);
 }
 const history=async()=>JSON.stringify([(await h.exec('SELECT id,status,lesson_note,closed_at,teacher_id FROM attendance_sessions ORDER BY id')).results,(await h.exec('SELECT id,status,teacher_id,substitute_teacher_id FROM lesson_instances ORDER BY id')).results]);
 return {...h,...mail,messages,lesson,history,run:date=>mail.processWeeklyNoteReminders(h.db,config,new Date(date??runAt))};
}

test('weekly gate: Sunday 9:00 PM Malaysia onwards, previous Monday–Sunday, year rollover',()=>{
 const {weeklyNotePeriod:period}=compile(source,{},'return {weeklyNotePeriod};');
 assert.equal(period(new Date('2026-10-25T12:59:59Z')),null,'Sunday 20:59 MYT is too early');
 assert.deepEqual(period(new Date(runAt)),{start:'2026-10-19',end:'2026-10-26',lastDay:'2026-10-25',week:'2026-10-19',scheduledFor:runAt});
 assert.equal(period(new Date('2026-10-25T15:59:00Z')).week,'2026-10-19','Sunday 23:59 MYT catches up a missed tick');
 assert.equal(period(new Date('2026-10-25T16:00:00Z')),null,'Monday 00:00 MYT closes the window');
 assert.equal(period(new Date('2026-10-24T13:00:00Z')),null,'Saturday never sends');
 assert.equal(period(new Date('2026-10-25T21:00:00Z')),null,'UTC Sunday 21:00 is Monday in Malaysia');
 assert.deepEqual(period(new Date('2027-01-03T13:00:00Z')),{start:'2026-12-28',end:'2027-01-04',lastDay:'2027-01-03',week:'2026-12-28',scheduledFor:'2027-01-03T13:00:00.000Z'});
});

test('one summary per Teacher who conducted the lessons; only closed, non-cancelled, missing Notes from that week',async t=>{
 const h=await setup(t);await h.exec('UPDATE classes SET name=?',[`Math <script> & "A"`]);
 await h.lesson('monday',{date:'2026-10-19'});await h.lesson('sunday',{date:'2026-10-25',note:' \t\n '});await h.lesson('extra',{type:'EXTRA',note:''});
 // Conducted by Bob although Alice is the assigned Teacher.
 await h.lesson('bob-ran',{teacher:'alice',savedTeacher:'bob'});
 // Exact occurrence Substitute outside the Teaching Team still receives their lesson.
 await h.lesson('substituted',{teacher:'alice',savedTeacher:'sub',substitute:'sub'});
 for(const [id,options] of Object.entries({previous:{date:'2026-10-18'},next:{date:'2026-10-26'},noted:{note:'Taught chapter 3'},open:{sessionStatus:'OPEN'},void:{sessionStatus:'VOID'},cancelled:{lessonStatus:'CANCELLED'},replaced:{lessonStatus:'REPLACED'},active:{lessonStatus:'ACTIVE'},outsider:{teacher:'outside'}}))await h.lesson(id,options);
 const before=await h.history();
 assert.deepEqual(await h.run(),{sent:3,failed:0,unconfirmed:0});assert.equal(h.messages.length,3);
 const to=address=>h.messages.find(m=>m.body.to[0]===address);const alice=to('alice@example.test'),bob=to('bob@example.test'),sub=to('sub@example.test');
 assert.ok(alice&&bob&&sub);assert.equal(to('outside@example.test'),undefined,'non-team, non-substitute Teacher is never emailed');
 assert.equal((alice.body.text.match(/Math <script>/g)??[]).length,3,'Alice: Monday, Sunday whitespace note, Extra');
 assert.equal((bob.body.text.match(/Math <script>/g)??[]).length,1);assert.equal((sub.body.text.match(/Math <script>/g)??[]).length,1);
 assert.ok(alice.body.text.includes('2026-10-19'));assert.ok(alice.body.text.includes('2026-10-25'));assert.doesNotMatch(alice.body.text,/2026-10-18 ·|2026-10-26 ·|Taught chapter 3/);
 for(const m of h.messages){
  assert.match(m.body.subject,/week of 2026-10-19/);assert.ok(m.body.text.includes('2026-10-19 to 2026-10-25'));assert.ok(m.body.text.includes('18:00–18:30 (Malaysia time)'));
  assert.ok(m.init.signal instanceof AbortSignal);assert.match(m.init.headers['Idempotency-Key'],/^missing-lesson-notes-weekly\/(alice|bob|sub)\/2026-10-19$/);
  assert.doesNotMatch(m.body.html,/<script>/);assert.match(m.body.html,/&lt;script&gt;/);assert.doesNotMatch(JSON.stringify(m.body),/Same Name|student|hash-|code-|session-|Unenrolled/i);
 }
 const ledger=(await h.exec('SELECT occurrence_key,reminder_type,status FROM email_deliveries ORDER BY occurrence_key')).results;
 assert.deepEqual(ledger.map(r=>[r.occurrence_key,r.reminder_type,r.status]),['alice','bob','sub'].map(id=>[`teacher:${id}:missing-notes-weekly:2026-10-19`,'MISSING_LESSON_NOTES_WEEKLY','SENT']));
 assert.equal(await h.history(),before,'historical Attendance and lessons are never modified');
});

test('durable idempotency: later ticks and parallel cron runs send once per Teacher/week; next week uses a new key',async t=>{
 let release;const gate=new Promise(r=>release=r);const h=await setup(t,async()=>{await gate;return Response.json({id:'test'});});await h.lesson('alice');await h.lesson('bob',{teacher:'bob'});
 const jobs=[h.run(),h.run(),h.run()];while(h.messages.length<2)await new Promise(r=>setTimeout(r,5));release();
 assert.equal((await Promise.all(jobs)).reduce((n,r)=>n+r.sent,0),2);assert.equal(h.messages.length,2);
 for(const later of ['2026-10-25T13:05:00Z','2026-10-25T15:55:00Z'])assert.deepEqual(await h.run(later),{sent:0,failed:0,unconfirmed:0});
 assert.equal(h.messages.length,2);assert.equal((await h.exec('SELECT SUM(attempt_count) n FROM email_deliveries')).results[0].n,2);
 await h.lesson('next-week',{date:'2026-10-27'});assert.equal((await h.run('2026-11-01T13:00:00Z')).sent,1);assert.equal(h.messages[2].init.headers['Idempotency-Key'],'missing-lesson-notes-weekly/alice/2026-10-26');
});

test('disabled, invalid-email and no-missing-note Teachers receive nothing',async t=>{
 const h=await setup(t);await h.lesson('noted',{note:'Saved'});await h.lesson('bob',{teacher:'bob'});await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='bob'");
 await h.lesson('sub',{teacher:'alice',savedTeacher:'sub',substitute:'sub'});await h.exec("UPDATE teachers SET email='not-an-email' WHERE id='sub'");
 assert.deepEqual(await h.run(),{sent:0,failed:0,unconfirmed:0});assert.equal(h.messages.length,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM email_deliveries')).results[0].n,0);
});

test('definite rejection retries the frozen summary with the same key, bounded to three attempts; uncertain sends never repeat',async t=>{
 const h=await setup(t,()=>Response.json({error:'rejected'},{status:422}));await h.lesson('missing');
 for(const at of ['2026-10-25T13:00:00Z','2026-10-25T13:05:00Z','2026-10-25T13:10:00Z','2026-10-25T13:15:00Z'])await h.run(at);
 assert.equal(h.messages.length,3,'at most three attempts');assert.deepEqual(new Set(h.messages.map(m=>m.init.headers['Idempotency-Key'])).size,1);assert.deepEqual(h.messages[0].body,h.messages[2].body);
 const row=(await h.exec('SELECT status,attempt_count FROM email_deliveries')).results[0];assert.deepEqual([row.status,row.attempt_count],['FAILED',3]);
 const u=await setup(t,()=>Response.json({error:'unknown'},{status:503}));await u.lesson('missing');
 assert.deepEqual(await u.run(),{sent:0,failed:0,unconfirmed:1});await u.run('2026-10-25T13:05:00Z');assert.equal(u.messages.length,1);
});

test('processDueReminders sends weekly alongside the unchanged monthly digest on a shared Sunday the 1st',async t=>{
 // 2026-11-01 is a Sunday and the first of the month in Malaysia.
 const h=await setup(t);await h.lesson('oct-26',{date:'2026-10-26'});
 const result=await h.processDueReminders(h.db,config,new Date('2026-11-01T13:00:00Z'));assert.equal(result.sent,2);
 const ledger=(await h.exec('SELECT occurrence_key,reminder_type FROM email_deliveries ORDER BY reminder_type')).results;
 assert.deepEqual(ledger.map(r=>[r.reminder_type,r.occurrence_key]),[['MISSING_LESSON_NOTES_MONTHLY','teacher:alice:missing-notes:2026-10'],['MISSING_LESSON_NOTES_WEEKLY','teacher:alice:missing-notes-weekly:2026-10-26']]);
 assert.deepEqual(h.messages.map(m=>m.init.headers['Idempotency-Key']).sort(),['missing-lesson-notes-weekly/alice/2026-10-26','missing-lesson-notes/alice/2026-10']);
});

test('a weekly failure (for example, the ledger migration pending) cannot break class or monthly reminders',async t=>{
 const h=await setup(t);await h.lesson('oct-26',{date:'2026-10-26'});
 await h.exec('ALTER TABLE brightpath.email_deliveries DROP CONSTRAINT email_deliveries_reminder_type_check');
 await h.exec("ALTER TABLE brightpath.email_deliveries ADD CONSTRAINT email_deliveries_reminder_type_check CHECK (reminder_type IN ('CLASS_30_MIN','CLASS_5_MIN','CLASS_END_5_MIN','MISSING_LESSON_NOTES_MONTHLY'))");
 const result=await h.processDueReminders(h.db,config,new Date('2026-11-01T13:00:00Z'));
 assert.equal(result.sent,1);assert.deepEqual((await h.exec('SELECT reminder_type FROM email_deliveries')).results.map(r=>r.reminder_type),['MISSING_LESSON_NOTES_MONTHLY']);
});

test('weekly migration only widens the existing ledger constraint',async()=>{
 const sql=await readFile(new URL('../drizzle-postgres/0036_weekly_lesson_note_reminders.sql',import.meta.url),'utf8');
 assert.match(sql,/'MISSING_LESSON_NOTES_MONTHLY','MISSING_LESSON_NOTES_WEEKLY'/);assert.doesNotMatch(sql,/\b(?:DELETE|UPDATE|TRUNCATE|DROP TABLE|INSERT)\b/i);
 const journal=JSON.parse(await readFile(new URL('../drizzle-postgres/meta/_journal.json',import.meta.url),'utf8'));assert.ok(journal.entries.some(e=>e.tag==='0036_weekly_lesson_note_reminders'));
});
