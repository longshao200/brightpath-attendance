import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';
const source=await read('lib/email-notifications.ts');
const config={apiKey:'test-only',from:'BrightPath <test@example.test>',baseUrl:new URL('https://brightpath.example.test')};
const runAt='2026-10-31T16:00:00.000Z'; // 1 November, Malaysia
async function setup(t,fetcher){
 const h=await qrHarness(t,{pg:true});const messages=[];
 const mail=compile(source,{malaysiaLessonWindow:h.deps.malaysiaLessonWindow,fetch:async(url,init)=>{const request={url,init,body:JSON.parse(init.body)};messages.push(request);return fetcher?fetcher(request,messages.length):Response.json({id:`test-${messages.length}`});}},'return {monthlyNotePeriod,processMonthlyNoteReminders,processDueReminders};');
 async function lesson(id,{date='2026-10-19',teacher='alice',savedTeacher=teacher,note=null,sessionStatus='CLOSED',lessonStatus='COMPLETED',type='REGULAR',classId='class'}={}){
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,status,lesson_date,start_time,end_time)VALUES(?,?,?,?,?,?,'18:00','18:30')",[id,classId,teacher,type,lessonStatus,date]);
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at,closed_at)VALUES(?,?,?,?,?,?,?,?,?,'2026-10-19T10:30:00Z')",[`session-${id}`,id,classId,savedTeacher,`hash-${id}`,`code-${id}`,sessionStatus,note,'2026-10-19T10:45:00Z']);
 }
 return {...h,...mail,messages,lesson,run:date=>mail.processMonthlyNoteReminders(h.db,config,new Date(date??runAt))};
}

test('monthly gate uses Malaysia first day, previous month, year rollover and leap February',()=>{
 const {monthlyNotePeriod:period}=compile(source,{},'return {monthlyNotePeriod};');
 assert.equal(period(new Date('2026-10-31T15:59:59Z')),null);
 assert.deepEqual(period(new Date(runAt)),{start:'2026-10-01',end:'2026-11-01',month:'2026-10',scheduledFor:runAt});
 assert.equal(period(new Date('2026-11-01T15:59:59Z')).month,'2026-10');assert.equal(period(new Date('2026-11-01T16:00:00Z')),null);
 assert.equal(period(new Date('2026-12-31T16:00:00Z')).month,'2026-12');assert.equal(period(new Date('2028-02-29T16:00:00Z')).start,'2028-02-01');assert.equal(period(new Date('2028-02-29T16:00:00Z')).end,'2028-03-01');
});

test('one summary per responsible Teacher: only previous-month completed/CLOSED missing Notes, no Student data or current team fanout',async t=>{
 const h=await setup(t);await h.exec('UPDATE classes SET name=?',[`Math <script> & "A"`]);
 await h.lesson('first',{date:'2026-10-01'});await h.lesson('last',{date:'2026-10-31',note:' \t\n '});await h.lesson('extra',{type:'EXTRA',note:''});await h.lesson('replacement',{type:'REPLACEMENT',teacher:'alice',savedTeacher:'bob'});
 for(const [id,options] of Object.entries({older:{date:'2026-09-30'},future:{date:'2026-11-01'},noted:{note:'Already taught'},open:{sessionStatus:'OPEN'},void:{sessionStatus:'VOID'},cancelled:{lessonStatus:'CANCELLED'},replaced:{lessonStatus:'REPLACED'},active:{lessonStatus:'ACTIVE'},outsider:{teacher:'outside'}}))await h.lesson(id,options);
 assert.deepEqual(await h.run(),{sent:2,failed:0,unconfirmed:0});assert.equal(h.messages.length,2);
 const alice=h.messages.find(m=>m.body.to[0]==='alice@example.test'),bob=h.messages.find(m=>m.body.to[0]==='bob@example.test');assert.ok(alice);assert.ok(bob);
 assert.equal((alice.body.text.match(/Math <script>/g)??[]).length,3);assert.equal((bob.body.text.match(/Math <script>/g)??[]).length,1);
 for(const m of h.messages){assert.ok(m.body.text.includes('https://brightpath.example.test/'));assert.ok(m.body.text.includes('18:00–18:30 (Malaysia time)'));assert.ok(m.body.text.includes('2026-10'));assert.ok(m.init.signal instanceof AbortSignal);assert.match(m.init.headers['Idempotency-Key'],/missing-lesson-notes\/(alice|bob)\/2026-10/);assert.doesNotMatch(m.body.html,/<script>/);assert.match(m.body.html,/&lt;script&gt;/);assert.doesNotMatch(JSON.stringify(m.body),/Same Name|student|hash-|code-|session-|Unenrolled/i);}
 assert.ok(alice.body.text.includes('2026-10-01'));assert.ok(alice.body.text.includes('2026-10-31'));assert.doesNotMatch(alice.body.text,/2026-09-30|2026-11-01|Already taught/);
 assert.equal((await h.exec('SELECT COUNT(*) n FROM email_deliveries')).results[0].n,2);assert.deepEqual(await h.run(),{sent:0,failed:0,unconfirmed:0});assert.equal(h.messages.length,2);
});

test('skip Teachers with no missing Notes, disabled/invalid email identities, removed membership and hidden permanent Class history',async t=>{
 const h=await setup(t);await h.lesson('noted',{note:'Saved'});await h.lesson('bob',{teacher:'bob'});await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='bob'");await h.lesson('bad',{teacher:'sub'});await h.exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES('class','sub')");await h.exec("UPDATE teachers SET email='not-an-email' WHERE id='sub'");
 assert.deepEqual(await h.run(),{sent:0,failed:0,unconfirmed:0});assert.equal(h.messages.length,0);
 await h.exec("UPDATE attendance_sessions SET lesson_note=NULL WHERE id='session-noted'");await h.exec("UPDATE classes SET status='ARCHIVED'");await h.exec("INSERT INTO recovery_snapshots(id,entity_type,entity_id,snapshot_version,snapshot_json,deleted_by_role,expires_at,restore_status)VALUES('hidden','CLASS','class',3,'{}','MAIN_ADMIN','2099-01-01','AVAILABLE')");
 assert.deepEqual(await h.run(),{sent:0,failed:0,unconfirmed:0});assert.equal(h.messages.length,0);
 await h.exec('DELETE FROM recovery_snapshots');assert.equal((await h.run()).sent,1,'ordinary archived history remains editable and reminds its responsible Teacher');
});

test('parallel cron invocations claim one email per Teacher/month; next month uses a new key',async t=>{
 let release;const gate=new Promise(r=>release=r);const h=await setup(t,async()=>{await gate;return Response.json({id:'test'});});await h.lesson('alice');await h.lesson('bob',{teacher:'bob'});
 const jobs=[h.run(),h.run(),h.run()];while(h.messages.length<2)await new Promise(r=>setTimeout(r,5));release();
 const results=await Promise.all(jobs);assert.equal(results.reduce((n,r)=>n+r.sent,0),2);assert.equal(h.messages.length,2);assert.equal((await h.exec('SELECT SUM(attempt_count) n FROM email_deliveries')).results[0].n,2);
 await h.lesson('november',{date:'2026-11-30'});assert.equal((await h.run('2026-11-30T16:00:00Z')).sent,1);assert.equal(h.messages.length,3);assert.equal(h.messages[2].init.headers['Idempotency-Key'],'missing-lesson-notes/alice/2026-11');
});

test('definite provider rejection retries the immutable summary with the same idempotency key',async t=>{
 const h=await setup(t,(_r,n)=>n===1?Response.json({error:'rate limited'},{status:429}):Response.json({id:'accepted'}));await h.lesson('missing');assert.deepEqual(await h.run(),{sent:0,failed:1,unconfirmed:0});
 await h.exec("UPDATE classes SET name='Changed class name'");assert.deepEqual(await h.run('2026-10-31T16:05:00Z'),{sent:1,failed:0,unconfirmed:0});assert.deepEqual(h.messages[0].body,h.messages[1].body);assert.equal(h.messages[0].init.headers['Idempotency-Key'],h.messages[1].init.headers['Idempotency-Key']);
 const row=(await h.exec('SELECT * FROM email_deliveries')).results[0];assert.equal(row.status,'SENT');assert.equal(row.attempt_count,2);assert.equal((await h.run()).sent,0);assert.equal(h.messages.length,2);
});
for(const failure of ['network','5xx','no-id','db-ack'])test(`uncertain ${failure} delivery is never automatically sent again`,async t=>{
 const h=await setup(t,()=>{if(failure==='network')throw Error('test timeout');return failure==='5xx'?Response.json({error:'unknown'},{status:503}):Response.json(failure==='no-id'?{}:{id:'accepted'});});await h.lesson('missing');
 if(failure==='db-ack'){const prepare=h.db.prepare.bind(h.db);let once=true;h.db.prepare=sql=>{const s=prepare(sql);if(sql.startsWith("UPDATE email_deliveries SET status='SENT'")&&once){once=false;s.run=async()=>{throw Error('lost DB acknowledgement');};}return s;};}
 assert.deepEqual(await h.run(),{sent:0,failed:0,unconfirmed:1});assert.equal((await h.exec('SELECT status FROM email_deliveries')).results[0].status,'SENDING');await h.run('2026-11-01T15:59:00Z');await h.run('2026-11-01T16:00:00Z');assert.equal(h.messages.length,1);
});

test('definite failure cannot later send its stored payload to a changed Teacher email',async t=>{
 const h=await setup(t,()=>Response.json({error:'reject'},{status:422}));await h.lesson('missing');await h.run();await h.exec("UPDATE teachers SET email='new-address@example.test' WHERE id='alice'");await h.run();assert.equal(h.messages.length,1);
});

test('existing processDueReminders invokes the monthly digest through the same configured transport and delivery ledger',async t=>{
 const h=await setup(t);await h.lesson('missing');const result=await h.processDueReminders(h.db,config,new Date(runAt));assert.equal(result.sent,1);assert.equal(h.messages.length,1);assert.equal((await h.exec('SELECT reminder_type FROM email_deliveries')).results[0].reminder_type,'MISSING_LESSON_NOTES_MONTHLY');
});
