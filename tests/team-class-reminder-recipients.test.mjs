import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';

// Seed: Class "class" (Monday 18:00–18:30 MYT, Class Teacher alice, Teaching Team alice+bob)
// with Regular lesson "lesson" on Monday 2026-10-19. 30-minute reminder: 17:30 MYT = 09:30Z.
const source=await read('lib/email-notifications.ts');
const config={apiKey:'test-only',from:'BrightPath <test@example.test>',baseUrl:new URL('https://brightpath.example.test')};
const due30='2026-10-19T09:30:00Z';

async function setup(t,{mode='TEAM',fetcher}={}){
 const h=await qrHarness(t,{pg:true});const messages=[];
 const mail=compile(source,{malaysiaLessonWindow:h.deps.malaysiaLessonWindow,fetch:async(url,init)=>{const request={url,init,body:JSON.parse(init.body)};messages.push(request);return fetcher?fetcher(request,messages.length):Response.json({id:`test-${messages.length}`});}},'return {processDueReminders,reminderDeliveryKey};');
 if(mode){
  await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,status)VALUES('slot','class',1,'2026-10-19','18:00','18:30',?,'ACTIVE')",[mode]);
  if(mode==='FIXED')await h.exec("INSERT INTO class_slot_teachers(slot_id,teacher_id)VALUES('slot','alice')");
  await h.exec("UPDATE lesson_instances SET class_slot_id='slot',teacher_id=? WHERE id='lesson'",[mode==='TEAM'?null:'alice']);
 }
 const ledger=async()=>(await h.exec("SELECT occurrence_key,reminder_type,recipient_email,status FROM email_deliveries ORDER BY occurrence_key,reminder_type")).results;
 const recipients=()=>messages.map(m=>m.body.to[0]).sort();
 return {...h,...mail,messages,ledger,recipients,run:at=>mail.processDueReminders(h.db,config,new Date(at??due30))};
}

test('TEAM Weekly Slot: every active Teaching Team member with a valid email gets the Class Reminder once',async t=>{
 const h=await setup(t);
 await h.exec("INSERT INTO teachers(id,english_name,email,status)VALUES('carol','Carol','carol@example.test','DISABLED'),('dave','Dave','not-an-email','ACTIVE'),('erin','Erin','erin@example.test','ACTIVE')");
 await h.exec("INSERT INTO class_teachers(class_id,teacher_id)VALUES('class','carol'),('class','dave'),('class','erin')");
 const result=await h.run();
 assert.equal(result.sent,3);assert.equal(result.failed,0);
 assert.deepEqual(h.recipients(),['alice@example.test','bob@example.test','erin@example.test'],'inactive, invalid-email and non-team Teachers are excluded');
 for(const m of h.messages)assert.equal(m.body.subject,'BrightPath — Class starts in 30 minutes');
 assert.deepEqual((await h.ledger()).map(r=>[r.occurrence_key,r.recipient_email,r.status]),[
  ['instance:lesson','alice@example.test','SENT'],
  ['instance:lesson:teacher:bob','bob@example.test','SENT'],
  ['instance:lesson:teacher:erin','erin@example.test','SENT'],
 ],'Class Teacher keeps the original occurrence key; other members get per-recipient keys');
 // Later ticks inside the same 10-minute window, and parallel runs, never resend.
 assert.equal((await Promise.all([h.run('2026-10-19T09:31:00Z'),h.run('2026-10-19T09:35:00Z')])).reduce((n,r)=>n+r.sent,0),0);
 assert.equal(h.messages.length,3);
});

test('TEAM: the Class Teacher already reminded before deploy is not emailed again; the rest of the Team is',async t=>{
 const h=await setup(t);
 await h.exec("INSERT INTO email_deliveries(id,occurrence_key,reminder_type,recipient_email,status,scheduled_for)VALUES('pre','instance:lesson','CLASS_30_MIN','alice@example.test','SENT',?)",[due30]);
 assert.equal((await h.run()).sent,1);assert.deepEqual(h.recipients(),['bob@example.test']);
});

test('TEAM: two Teacher records sharing one inbox receive a single reminder per occurrence',async t=>{
 const h=await setup(t);await h.exec("UPDATE teachers SET email=' ALICE@example.test' WHERE id='bob'");
 assert.equal((await h.run()).sent,1);assert.deepEqual(h.recipients(),['alice@example.test']);
});

test('TEAM: a failed send is retried for that recipient only',async t=>{
 let bobFailed=false;
 const h=await setup(t,{fetcher:(request)=>{if(request.body.to[0]==='bob@example.test'&&!bobFailed){bobFailed=true;return new Response('{}',{status:500});}return Response.json({id:'ok'});}});
 const first=await h.run();assert.equal(first.sent,1);assert.equal(first.failed,1);
 const second=await h.run('2026-10-19T09:35:00Z');assert.equal(second.sent,1);assert.equal(second.failed,0);
 assert.deepEqual(h.recipients(),['alice@example.test','bob@example.test','bob@example.test']);
 assert.deepEqual((await h.ledger()).map(r=>r.status),['SENT','SENT']);
});

test('TEAM: an unmaterialized Regular occurrence projected from the TEAM Slot also reaches the Team',async t=>{
 const h=await setup(t);await h.exec("DELETE FROM lesson_instances WHERE id='lesson'");
 assert.equal((await h.run()).sent,2);assert.deepEqual(h.recipients(),['alice@example.test','bob@example.test']);
 assert.deepEqual((await h.ledger()).map(r=>r.occurrence_key),['regular:class:2026-10-19','regular:class:2026-10-19:teacher:bob']);
});

for(const mode of ['FIXED',null])test(`${mode??'Legacy (no Slot)'} recipients are unchanged: only the Class Teacher, original ledger key`,async t=>{
 const h=await setup(t,{mode});
 assert.equal((await h.run()).sent,1);assert.deepEqual(h.recipients(),['alice@example.test']);
 assert.deepEqual((await h.ledger()).map(r=>r.occurrence_key),['instance:lesson']);
});

test('Extra and Replacement on a TEAM Class keep existing single-recipient routing; Substitute routing is unchanged',async t=>{
 const h=await setup(t);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='lesson'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,lesson_date,start_time,end_time)VALUES('extra','class','bob','sub','EXTRA','2026-10-19','18:00','18:30')");
 assert.equal((await h.run()).sent,1);assert.deepEqual(h.recipients(),['alice@example.test']);
 assert.deepEqual((await h.ledger()).map(r=>r.occurrence_key),['instance:extra']);
});

test('reminderDeliveryKey only suffixes non-Class-Teacher recipients of TEAM occurrences',()=>{
 const {reminderDeliveryKey:key}=compile(source,{},'return {reminderDeliveryKey};');
 assert.equal(key({occurrence_key:'instance:x',teacher_id:'a',recipient_teacher_id:'a',team_slot:true}),'instance:x');
 assert.equal(key({occurrence_key:'instance:x',teacher_id:'a',recipient_teacher_id:'b',team_slot:true}),'instance:x:teacher:b');
 assert.equal(key({occurrence_key:'instance:x',teacher_id:'a',recipient_teacher_id:'a',team_slot:false}),'instance:x');
});

test('Class Reminders need at least one enrolled Student and resume once one is enrolled',async t=>{
 const ticks=['2026-10-19T09:30:00Z','2026-10-19T09:55:00Z','2026-10-19T10:20:00Z'];
 const h=await setup(t,{mode:'FIXED'});
 const runAll=async()=>{let sent=0;for(const at of ticks)sent+=(await h.run(at)).sent;return sent;};
 await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE class_id='class'");
 assert.equal(await runAll(),0,'only withdrawn enrolments: none of the three reminders is sent');
 await h.exec("UPDATE enrolments SET status='ACTIVE' WHERE class_id='class'");
 await h.exec("UPDATE students SET status='ARCHIVED' WHERE id IN (SELECT student_id FROM enrolments WHERE class_id='class')");
 assert.equal(await runAll(),0,'an enrolment of a Student who is not active does not count');
 assert.deepEqual(await h.ledger(),[],'a skipped reminder leaves no ledger row, so it can still be sent later');
 await h.exec("UPDATE students SET status='ACTIVE' WHERE id=(SELECT MIN(student_id) FROM enrolments WHERE class_id='class')");
 assert.equal(await runAll(),3,'one enrolled Student is enough');
 assert.deepEqual(h.messages.map(m=>m.body.subject),['BrightPath — Class starts in 30 minutes','BrightPath — Class starts in 5 minutes','BrightPath — Class ends in 10 minutes']);
});

test('An empty Class sends no reminder for a TEAM lesson or a projected Regular occurrence',async t=>{
 const h=await setup(t);await h.exec("DELETE FROM enrolments WHERE class_id='class'");
 assert.equal((await h.run()).sent,0);
 await h.exec("DELETE FROM lesson_instances WHERE id='lesson'");
 assert.equal((await h.run()).sent,0);assert.equal(h.messages.length,0);
});
