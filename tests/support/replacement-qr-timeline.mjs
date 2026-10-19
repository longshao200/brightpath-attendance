import assert from 'node:assert/strict';
import {qrHarness} from './qr-workflow-runtime.mjs';

// Same early-morning TIME values and exact source linkage as the reported case.
export async function replacementTimeline(t,{pg=true,originalDate='2026-10-27'}={}) {
 const h=await qrHarness(t,{pg});
 h.clock('2026-10-18T00:00:00Z');
 await h.exec("UPDATE lesson_instances SET lesson_date=?,start_time='02:00',end_time='04:30' WHERE id='lesson'",[originalDate]);
 const original=(await h.download(['lesson'])).body.exports[0];
 await h.exec("UPDATE lesson_instances SET status='REPLACED' WHERE id='lesson'");
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time,replaces_lesson_id,original_occurrence_date) VALUES('replacement','class','bob','REPLACEMENT','2026-10-20','02:30','04:30','lesson',?)",[originalDate]);
 await h.exec("UPDATE teachers SET qr_expiry_minutes=5 WHERE id='bob'");
 const result=await h.download(['replacement']);assert.equal(result.status,200);
 const replacement=result.body.exports[0];assert.equal(replacement.url,original.url);
 return {h,original,replacement,token:new URL(replacement.url).searchParams.get('token')};
}
