import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness,compile,read} from './support/qr-workflow-runtime.mjs';
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'} No Limit default, saved policy preservation, exact grace and immutable active timer`,async t=>{
 const h=await qrHarness(t,{pg});
 assert.equal((await h.settings()).body.minutes,15); // migration preserves existing Teacher
 await h.exec("INSERT INTO teachers(id,english_name,email,status)VALUES('new','New','new@example.test','ACTIVE')");
 assert.equal((await h.exec("SELECT qr_expiry_minutes FROM teachers WHERE id='new'")).results[0].qr_expiry_minutes,0);
 assert.equal((await h.settings(0)).status,200);assert.equal((await h.settings()).body.minutes,0);
 const token=(await h.issue()).access_code;
 assert.equal((await h.download(['lesson'])).body.exports[0].validityMinutes,0);
 h.clock('2026-10-19T09:59:59.999Z');assert.equal((await h.get(token)).status,410);
 h.clock('2026-10-19T10:00:00Z');const names=(await h.get(token)).body.students;
 assert.equal((await h.post({token,selection:names[0].selection})).status,201);
 let credential=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
 assert.equal(credential.duration_minutes,0);assert.equal(new Date(credential.qr_expires_at).toISOString(),'2026-10-19T10:45:00.000Z');
 await h.settings(5);assert.equal((await h.download(['lesson'])).body.exports[0].validityMinutes,0);
 h.clock('2026-10-19T10:44:59.999Z');assert.equal((await h.get(token)).status,200);
 h.clock('2026-10-19T10:45:00Z');assert.equal((await h.get(token)).status,410);
 // Fresh timed QR keeps its deadline after switching settings to No Limit.
 await h.exec('DELETE FROM attendance_records');await h.exec('DELETE FROM attendance_sessions');await h.exec('DELETE FROM lesson_qr_credentials');h.clock('2026-10-19T10:00:00Z');
 const timed=(await h.issue()).access_code;const roster=(await h.get(timed)).body.students;
 assert.equal((await h.post({token:timed,selection:roster[0].selection})).status,201);
 await h.settings(0);credential=(await h.exec('SELECT * FROM lesson_qr_credentials')).results[0];
 assert.equal(credential.duration_minutes,5);assert.equal((await h.download(['lesson'])).body.exports[0].validityMinutes,5);
 h.clock('2026-10-19T10:05:00Z');assert.equal((await h.get(timed)).status,410);
});
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'} No Limit overnight Extra/Substitute and CLOSED/revocation guards`,async t=>{
 const h=await qrHarness(t,{pg});await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,substitute_teacher_id,type,lesson_date,start_time,end_time)VALUES('night','class','alice','sub','EXTRA','2026-10-19','23:30','00:30')");
 h.actor({role:'TEACHER',teacherId:'sub'});await h.settings(0);h.clock('2026-10-19T15:30:00Z');const token=(await h.issue('night')).access_code;
 const names=(await h.get(token)).body.students;assert.equal((await h.post({token,selection:names[0].selection})).status,201);
 assert.equal((await h.download(['night'])).body.exports[0].validityMinutes,0);
 h.clock('2026-10-19T16:44:59.999Z');assert.equal((await h.get(token)).status,200);
 await h.exec("UPDATE lesson_qr_credentials SET revoked=1");assert.equal((await h.get(token)).status,410);
 await h.exec("UPDATE lesson_qr_credentials SET revoked=0");await h.exec("UPDATE attendance_sessions SET status='CLOSED'");assert.equal((await h.get(token)).status,410);
});
test('No Limit PNG omits validity and expiry wording; timed labels retain confirmed duration',async()=>{
 const {qrImageLabels,renderQrPng}=compile(await read('lib/qr-image-export.ts'),{},'return {qrImageLabels,renderQrPng};');
 const base={id:'a',className:'Math',lessonDate:'2026-10-19',startTime:'18:00',endTime:'18:30',type:'REGULAR',url:'https://test/qr',validityMinutes:0};
 assert.equal(qrImageLabels(base).validity,null);
 for(const minutes of [5,10,15,20,30])assert.match(qrImageLabels({...base,validityMinutes:minutes}).validity,new RegExp(`${minutes} minutes`));
 assert.throws(()=>qrImageLabels({...base,validityMinutes:-1}));
 const labels=[];const ctx={fillRect(){},measureText:()=>({width:10}),fillText:text=>labels.push(text),drawImage(){}};
 const png=compile(await read('lib/qr-image-export.ts'),{document:{createElement:()=>({getContext:()=>ctx,toBlob:fn=>fn(new Blob(['png']))})},QRCode:{toCanvas:async()=>{}}},'return renderQrPng;');
 await png(base);assert.equal(labels.some(text=>/validity|expiry|server settings|lesson window/i.test(text)),false);
 assert.ok(labels.includes('Math'));assert.ok(labels.some(text=>/18|6:00/.test(text)));
 void renderQrPng;
});
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'} Replacement shares Regular identity and uses its responsible Teacher No Limit`,async t=>{
 const h=await qrHarness(t,{pg});const printed=(await h.issue()).access_code;
 await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date)VALUES('replacement','class','bob','REPLACEMENT','2026-10-20','18:00','18:30','lesson','2026-10-19')");
 h.actor({role:'TEACHER',teacherId:'bob'});await h.settings(0);h.clock('2026-10-20T10:00:00Z');
 assert.equal((await h.issue('replacement')).access_code,printed);const names=(await h.get(printed)).body.students;
 assert.equal((await h.post({token:printed,selection:names[0].selection})).status,201);
 assert.equal((await h.download(['replacement'])).body.exports[0].validityMinutes,0);
 const session=(await h.exec('SELECT * FROM attendance_sessions')).results[0];assert.equal(session.lesson_instance_id,'replacement');assert.equal(session.teacher_id,'bob');
 h.clock('2026-10-20T10:30:00Z');assert.equal((await h.auto()).finalized,0);
 h.clock('2026-10-20T10:45:00Z');assert.equal((await h.auto()).finalized,1);assert.equal((await h.get(printed)).status,410);
});
