import test from 'node:test';
import assert from 'node:assert/strict';
import {qrHarness} from './support/qr-workflow-runtime.mjs';

for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'} QR settings persist zero and timed policies across requests and isolate Teachers`,async t=>{
 const h=await qrHarness(t,{pg});
 for(const minutes of [0,5,10,15,0]){
  assert.equal((await h.settings(minutes)).status,200);
  h.actor({id:'another-login',role:'TEACHER',teacherId:'alice'});
  assert.equal((await h.settings()).body.minutes,minutes);
  assert.equal((await h.exec("SELECT qr_expiry_minutes FROM teachers WHERE id='alice'")).results[0].qr_expiry_minutes,minutes);
 }
 h.actor({role:'TEACHER',teacherId:'bob'});assert.equal((await h.settings()).body.minutes,15);
 for(const value of [-1,1,'0',null])assert.equal((await h.settings(value)).status,400);
 h.actor({role:'MAIN_ADMIN',teacherId:null});assert.equal((await h.settings(0)).status,403);
 h.actor({role:'TEACHER',teacherId:'alice'});await h.exec("UPDATE teachers SET status='DISABLED' WHERE id='alice'");assert.equal((await h.settings(0)).status,403);
});

test('old staging constraint reproduces zero failure; existing reviewed migration repairs persistence',async t=>{
 const h=await qrHarness(t,{pg:true});
 await h.postgres.exec('ALTER TABLE brightpath.teachers DROP CONSTRAINT teachers_qr_expiry_minutes_check; ALTER TABLE brightpath.teachers ADD CONSTRAINT teachers_qr_expiry_minutes_check CHECK(qr_expiry_minutes IN(5,10,15,20,30))');
 for(const minutes of [5,10,15])assert.equal((await h.settings(minutes)).status,200);
 for(let i=0;i<3;i++){
  const result=await h.settings(0);assert.equal(result.status,503);assert.equal(result.body.code,'QR_SETTINGS_SCHEMA_NOT_READY');
  assert.equal((await h.settings()).body.minutes,15);
 }
 const {read}=await import('./support/qr-workflow-runtime.mjs');
 await h.postgres.exec((await read('drizzle-postgres/0029_qr_no_limit.sql')).replaceAll('--> statement-breakpoint',''));
 assert.equal((await h.settings(0)).status,200);assert.equal((await h.settings()).body.minutes,0);
});
