import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
import {component,hooks,elements,primitives} from './support/component-runtime.mjs';
import {createLiveNoteDraft} from '../lib/live-note-draft.mjs';
import {attendanceMethodLabel} from '../lib/attendance-occurrence.mjs';
const row=async(h,sql,values=[])=>(await h.exec(sql,values)).results[0];
const credential=h=>row(h,'SELECT * FROM lesson_qr_credentials');
const count=async(h,table)=>Number((await row(h,`SELECT COUNT(*) n FROM ${table}`)).n);
const tokenOf=started=>new URL(started.body.url,'https://qa.test').searchParams.get('token');
const act=(h,action,sessionId)=>h.app({action,occurrenceId:'lesson',...(sessionId?{sessionId}:{})});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Deactivate pauses the same QR, Activate resumes it, nothing rotates or is deleted`,async t=>{
 const h=await qrHarness(t,{pg});
 const started=await h.start('lesson');assert.equal(started.status,200,JSON.stringify(started));
 const token=tokenOf(started),names=(await h.get(token)).body.students;
 assert.equal((await h.post({token,selection:names[1].selection})).status,201);
 const before={credential:await credential(h),lesson:await row(h,"SELECT * FROM lesson_instances WHERE id='lesson'"),records:await count(h,'attendance_records')};
 assert.ok(before.credential.first_check_in_at&&before.credential.qr_expires_at);

 const paused=await act(h,'deactivate_qr',started.body.sessionId);assert.equal(paused.status,200,JSON.stringify(paused));
 assert.equal((await act(h,'deactivate_qr')).body.unchanged,true,'repeat Deactivate is harmless');
 const after=await credential(h);for(const key of ['token_hash','access_code','revision','revoked','first_check_in_at','duration_minutes','qr_expires_at'])assert.equal(after[key],before.credential[key],key);
 assert.equal((await row(h,"SELECT qr_revision FROM lesson_instances WHERE id='lesson'")).qr_revision,before.lesson.qr_revision);
 assert.equal(await count(h,'attendance_records'),before.records);
 assert.equal((await row(h,'SELECT status FROM attendance_sessions')).status,'OPEN');
 // check-in, Start and Download are all blocked while paused
 assert.equal((await h.get(token)).status,410);
 assert.equal((await h.post({token,selection:names[2].selection})).status,410);
 assert.equal(await count(h,'attendance_records'),before.records);
 assert.equal((await h.download(['lesson'])).status,409);
 assert.equal((await h.start('lesson')).status,409);
 const listed=(await h.list()).body.occurrences.find(r=>r.id==='lesson');assert.equal(listed.qrDeactivated,true);
 // manual Attendance still works while the QR is paused
 assert.equal((await h.app({action:'set_attendance',sessionId:started.body.sessionId,studentId:'other',status:'PRESENT'})).status,200);

 const resumed=await act(h,'activate_qr');assert.equal(resumed.status,200,JSON.stringify(resumed));
 assert.equal((await act(h,'activate_qr')).body.unchanged,true);
 const resumedCredential=await credential(h);for(const key of ['token_hash','access_code','revision','revoked','first_check_in_at','duration_minutes','qr_expires_at'])assert.equal(resumedCredential[key],before.credential[key],key);
 assert.equal((await h.get(token)).status,200);
 assert.equal((await h.post({token,selection:names[2].selection})).status,201);
 const downloaded=await h.download(['lesson']);assert.equal(downloaded.status,200);assert.ok(downloaded.body.exports[0].url.endsWith(token));
 assert.equal((await h.list()).body.occurrences.find(r=>r.id==='lesson').qrDeactivated,false);
 assert.equal(await count(h,'audit_logs')>0,true);
 assert.equal(Number((await row(h,"SELECT COUNT(*) n FROM audit_logs WHERE action IN ('QR_DEACTIVATED','QR_ACTIVATED')")).n),1,'only the Activate history row remains; the pause row is removed');
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Deactivate does not expire the QR early or extend it; permissions and rounds are exact`,async t=>{
 const h=await qrHarness(t,{pg});await h.settings(5);
 const started=await h.start('lesson'),token=tokenOf(started),names=(await h.get(token)).body.students;
 assert.equal((await h.post({token,selection:names[1].selection})).status,201);
 const expires=(await credential(h)).qr_expires_at;
 h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'outside'});
 assert.equal((await act(h,'deactivate_qr',started.body.sessionId)).status,403);
 assert.equal((await act(h,'activate_qr')).status,403);
 h.actor({id:'teacher-a-account',role:'TEACHER',teacherId:'alice'});
 assert.equal((await act(h,'deactivate_qr','another-round')).status,409,'a different round is rejected');
 assert.equal((await act(h,'deactivate_qr',started.body.sessionId)).status,200);
 h.clock('2026-10-19T10:06:00Z');
 assert.equal((await act(h,'activate_qr')).status,200);
 assert.equal((await credential(h)).qr_expires_at,expires,'original first-check-in expiry is kept');
 assert.equal((await h.get(token)).status,410,'the original 5 minute expiry still applies after Activate');
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: Reset QR replaces a deactivated QR and the pause never carries over; material change supersedes the pause`,async t=>{
 const h=await qrHarness(t,{pg});
 const started=await h.start('lesson'),token=tokenOf(started);
 assert.equal((await act(h,'deactivate_qr',started.body.sessionId)).status,200);
 assert.equal((await act(h,'reset_qr',started.body.sessionId)).status,200);
 assert.notEqual((await h.get(token)).status,200,'the old QR is permanently invalid');
 assert.equal((await act(h,'activate_qr')).status,409,'nothing to resume once reset');
 const restarted=await h.start('lesson');assert.equal(restarted.status,200,JSON.stringify(restarted));
 const next=tokenOf(restarted);assert.notEqual(next,token);assert.equal((await h.get(next)).status,200);
 assert.equal((await act(h,'deactivate_qr',restarted.body.sessionId)).status,200);
 assert.equal((await h.get(next)).status,410);
 // a material change (time edit) bumps the revision: the paused credential is stale and the pause no longer applies
 await h.exec("UPDATE lesson_instances SET end_time='18:45' WHERE id='lesson'");
 assert.equal((await act(h,'activate_qr')).status,409);
 const download=await h.download(['lesson']);assert.equal(download.status,200,JSON.stringify(download));
 assert.notEqual(new URL(download.body.exports[0].url).searchParams.get('token'),next);
});

for(const pg of [false,true])test(`${pg?'PostgreSQL':'SQLite'}: concurrent Deactivate, Activate and check-in stay consistent`,async t=>{
 const h=await qrHarness(t,{pg});
 const started=await h.start('lesson'),token=tokenOf(started),names=(await h.get(token)).body.students;
 const twice=await Promise.all([act(h,'deactivate_qr',started.body.sessionId),act(h,'deactivate_qr',started.body.sessionId)]);
 assert.deepEqual(twice.map(r=>r.status),[200,200]);
 assert.equal(Number((await row(h,"SELECT COUNT(*) n FROM audit_logs WHERE id LIKE 'qr-deactivated:%'")).n),1);
 await act(h,'activate_qr');
 const race=await Promise.all([h.post({token,selection:names[1].selection}),act(h,'deactivate_qr',started.body.sessionId)]);
 assert.equal(race[1].status,200,JSON.stringify(race));
 const recorded=await count(h,'attendance_records');
 assert.equal((await h.post({token,selection:names[2].selection})).status,410);
 assert.equal(await count(h,'attendance_records'),recorded,'nothing is accepted after the pause committed');
 const flip=await Promise.all([act(h,'activate_qr'),act(h,'deactivate_qr',started.body.sessionId)]);
 assert.ok(flip.every(r=>r.status===200||r.status===409),JSON.stringify(flip));
 assert.equal(Number((await row(h,"SELECT COUNT(*) n FROM audit_logs WHERE id LIKE 'qr-deactivated:%'")).n)<=1,true);
});

const uiText=tree=>Array.isArray(tree)?tree.map(uiText).join(''):tree?.props?uiText(tree.props.children):typeof tree==='string'||typeof tree==='number'?String(tree):'';
test('Class Detail live session: Deactivate and Activate pause the same QR in place; Reset QR is a separate button',async()=>{
 const page=readFileSync(new URL('../app/page.tsx',import.meta.url),'utf8');
 const source=page.slice(page.indexOf('function LiveSession('),page.indexOf('function HistoryDetail('));
 const state=hooks(),calls=[];let closed=0;
 const render=component(source,{...primitives(source),...state,window:{location:{origin:'https://fake.test'}},formatLessonDate:()=>'',formatMalaysiaDate:()=>'',formatMalaysiaDateTime:()=>'',malaysiaLessonTiming:()=>({active:true}),attendanceMethodLabel,createLiveNoteDraft},'LiveSession');
 const session={id:'round',lesson_instance_id:'lesson',status:'OPEN',roster:[]};
 const draw=()=>{state.reset();return render({session,close(){closed++;},post:async payload=>{calls.push(payload);return {ok:true};}});};
 const button=(label,tree=draw())=>elements(tree).find(node=>node.type==='Button'&&uiText(node)===label);
 assert.ok(button('Reset QR'));assert.equal(button('Activate QR'),undefined);
 await button('Deactivate QR').props.onClick();
 assert.deepEqual(calls,[{action:'deactivate_qr',occurrenceId:'lesson',sessionId:'round'}]);assert.equal(closed,0,'Deactivate keeps the session open');
 assert.equal(button('Deactivate QR'),undefined);
 await button('Activate QR').props.onClick();
 assert.deepEqual(calls[1],{action:'activate_qr',occurrenceId:'lesson',sessionId:'round'});assert.ok(button('Deactivate QR'));
 await button('Reset QR').props.onClick();
 assert.deepEqual(calls[2],{action:'reset_qr',occurrenceId:'lesson',sessionId:'round'});assert.equal(closed,1);
});
