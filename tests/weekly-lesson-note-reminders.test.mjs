import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';
const source=await read('lib/email-notifications.ts');
const config={apiKey:'test-only',from:'BrightPath <test@example.test>',baseUrl:new URL('https://brightpath.example.test')};
// Owner decision 2026-12-28: the weekly missing Lesson Note email is cancelled.
// It used to send on Sunday from 21:00 Malaysia time (13:00Z).
async function setup(t,fetcher){
 const h=await qrHarness(t,{pg:true});const messages=[];
 const mail=compile(source,{malaysiaLessonWindow:h.deps.malaysiaLessonWindow,fetch:async(url,init)=>{const request={url,init,body:JSON.parse(init.body)};messages.push(request);return fetcher?fetcher(request,messages.length):Response.json({id:`test-${messages.length}`});}},'return {processDueReminders};');
 async function lesson(id,{date='2026-10-21',teacher='alice',savedTeacher=teacher,substitute=null,note=null,sessionStatus='CLOSED',lessonStatus='COMPLETED',type='REGULAR',classId='class'}={}){
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,?,?,?,?,?,?,'18:00','18:30')",[id,classId,teacher,substitute,type,lessonStatus,date]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES(?,?,?,?,?,?,?,?,?,'2026-10-19T10:30:00Z')",[`session-${id}`,id,classId,savedTeacher,`hash-${id}`,`code-${id}`,sessionStatus,note,'2026-10-19T10:45:00Z']);
 }
 return {...h,...mail,messages,lesson,run:date=>mail.processDueReminders(h.db,config,new Date(date))};
}

test('no weekly missing-note email is sent or recorded on Sunday night',async t=>{
 const h=await setup(t);await h.lesson('missing');await h.lesson('bob',{teacher:'bob'});
 for(const at of ['2026-10-25T13:00:00Z','2026-10-25T13:05:00Z','2026-10-25T15:55:00Z'])assert.deepEqual(await h.run(at),{sent:0,failed:0});
 assert.equal(h.messages.length,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM email_deliveries')).results[0].n,0);
});

// Owner decision 2026-12-31: the monthly missing Lesson Note email is cancelled too.
// It used to send on the first of the month, Malaysia time (from 16:00Z the day before).
test('no monthly missing-note email is sent or recorded on the first of the month',async t=>{
 const h=await setup(t);await h.lesson('october',{date:'2026-10-26'});await h.lesson('december',{date:'2026-12-30',teacher:'bob'});
 for(const at of ['2026-10-31T16:00:00Z','2026-11-01T13:00:00Z','2026-12-31T16:00:00Z','2026-12-31T16:05:00Z'])assert.deepEqual(await h.run(at),{sent:0,failed:0});
 assert.equal(h.messages.length,0);assert.equal((await h.exec('SELECT COUNT(*) n FROM email_deliveries')).results[0].n,0);
});

test('weekly migration only widens the existing ledger constraint',async()=>{
 const sql=await readFile(new URL('../drizzle-postgres/0037_weekly_lesson_note_reminders.sql',import.meta.url),'utf8');
 assert.match(sql,/'MISSING_LESSON_NOTES_MONTHLY','MISSING_LESSON_NOTES_WEEKLY'/);assert.doesNotMatch(sql,/\b(?:DELETE|UPDATE|TRUNCATE|DROP TABLE|INSERT)\b/i);
 const journal=JSON.parse(await readFile(new URL('../drizzle-postgres/meta/_journal.json',import.meta.url),'utf8'));assert.ok(journal.entries.some(e=>e.tag==='0037_weekly_lesson_note_reminders'));
});
