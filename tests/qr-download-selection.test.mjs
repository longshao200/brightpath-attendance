import test from 'node:test';
import assert from 'node:assert/strict';
import {qrSelectionPreset,QR_PAGE_SIZE} from '../lib/qr-download-selection.ts';
import {qrImageFilenames,qrImageLabels} from '../lib/qr-image-export.ts';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
test('Malaysia Monday-Sunday and month selection presets include boundary dates without filtering the source',()=>{
 const rows=['2026-10-18','2026-10-19','2026-10-25','2026-10-26','2026-10-31','2026-11-01'].map((lesson_date,i)=>({id:String(i),lesson_date,start_time:'18:00',end_time:'18:30',type:'REGULAR'}));
 const now=new Date('2026-10-18T16:00:00Z');assert.deepEqual(qrSelectionPreset(rows,'week',now),['1','2']);assert.deepEqual(qrSelectionPreset(rows,'month',now),['0','1','2','3','4']);assert.equal(rows.length,6);assert.equal(QR_PAGE_SIZE,10);
});
test('PNG filenames are safe, unique for identical times and never contain internal identities; visible labels are separate',()=>{
 const base={id:'internal-private-uuid',className:'../Mathematics F4 / “A”',lessonDate:'2026-10-19',startTime:'18:00:00',endTime:'18:30:00',type:'REPLACEMENT',validityMinutes:15,url:'https://qa.example.test/qr?token=opaque-secret'};
 const names=qrImageFilenames([base,{...base,type:'EXTRA'},{...base}]);assert.equal(new Set(names).size,3);assert.ok(names.every(name=>!/[/.]{2}|secret|uuid|token/.test(name)));assert.equal(names[1],names[0].replace('.png','_2.png'));assert.deepEqual(qrImageLabels(base),{date:'19 October 2026',time:'6:00 PM – 6:30 PM',type:'Replacement',validity:'QR validity: 15 minutes from first successful check-in'});
});
test('exact same-day V2 lessons export with Replacement source identity; cancelled/expired rows are excluded and stale batches fail completely',async t=>{
 const h=await qrHarness(t);await h.exec("INSERT INTO class_weekly_slots(id,class_id,weekday,start_date,start_time,end_time,assignment_mode,platform_type)VALUES('slot-a','class',1,'2026-10-19','18:00','18:30','FIXED','OTHER'),('slot-b','class',1,'2026-10-19','18:00','18:30','TEAM','ZOOM')");
 await h.exec("UPDATE lesson_instances SET class_slot_id='slot-a' WHERE id='lesson'");
 const originalToken=(await h.issue()).access_code;
 await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date)VALUES('regular-b','class','slot-b','bob','REGULAR','2026-10-19','18:00','18:30',NULL,NULL),('extra','class',NULL,'alice','EXTRA','2026-10-20','18:00','18:30',NULL,NULL),('replacement','class','slot-a','bob','REPLACEMENT','2026-10-19','18:00','18:30','lesson','2026-10-19')");
 await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
 const list=await h.list();assert.equal(list.body.occurrences.length,30);assert.deepEqual(list.body.occurrences.slice(0,3).map(row=>row.id).sort(),['extra','regular-b','replacement']);const batch=await h.download(['regular-b','extra','replacement']);assert.equal(batch.status,200);assert.equal(new Set(batch.body.exports.map(row=>row.url)).size,3);assert.ok(batch.body.exports.find(row=>row.id==='replacement').url.endsWith(originalToken));assert.equal(await h.exec('SELECT COUNT(*) n FROM attendance_sessions').then(r=>r.results[0].n),0);
 await h.exec("UPDATE lesson_instances SET status='CANCELLED' WHERE id='extra'");await h.exec("UPDATE lesson_instances SET lesson_date='2026-10-18' WHERE id='regular-b'");
 assert.deepEqual((await h.list()).body.occurrences.filter(row=>['replacement','extra','regular-b'].includes(row.id)).map(row=>row.id),['replacement']);const rejected=await h.download(['replacement','extra','regular-b']);assert.equal(rejected.status,409);assert.deepEqual(rejected.body.rejected.map(row=>row.id),['extra','regular-b']);assert.equal(rejected.body.exports,undefined);
 assert.equal((await h.exec("SELECT replaces_lesson_id FROM lesson_instances WHERE id='replacement'")).results[0].replaces_lesson_id,'lesson');
});
