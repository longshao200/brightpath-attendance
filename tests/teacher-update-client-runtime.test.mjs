import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpdateClient,createUpdateRefresh} from '../lib/teacher-update-client.mjs';
import {createLiveNoteDraft} from '../lib/live-note-draft.mjs';
import {applySharedSessions} from '../lib/shared-session-state.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
function clientHarness(){
 const sockets=[],timers=[];let showing=true,visible;
 class Socket{constructor(url){this.url=url;this.readyState=0;sockets.push(this);}open(){this.readyState=1;this.onopen?.();}close(){this.readyState=3;this.onclose?.();}message(data){this.onmessage?.({data:JSON.stringify(data)});}}
 const client=createUpdateClient({url:()=> 'ws://fixture/api/updates',Socket,visible:()=>showing,onVisibility:fn=>{visible=fn;return()=>{};},setTimer:(fn,ms)=>{const timer={fn,ms,cancelled:false};timers.push(timer);return timer;},clearTimer:t=>{if(t)t.cancelled=true;},uuid:()=>crypto.randomUUID()});
 const events=[],unsub=client.subscribe(event=>events.push(event));sockets[0].open();sockets[0].message({type:'ready',epoch:'qa-epoch',revision:0,scopes:['app','attendance','zoom']});
 return{client,events,sockets,timers,unsub,visibility(value){showing=value;visible();},changed(revision,extra={}){sockets.at(-1).message({type:'changed',epoch:'qa-epoch',revision,scopes:['attendance'],committedAt:Date.now(),...extra});}};
}
test('two isolated update clients receive peer changes without shared storage; dedupe, gaps and reconnect reconcile authority',()=>{
 const a=clientHarness(),b=clientHarness();a.changed(1);b.changed(1);b.changed(1);assert.equal(b.events.filter(e=>e.reason==='notification').length,1);b.changed(3);assert.deepEqual(b.events.at(-1).scopes,['app','attendance','zoom']);
 const old=b.sockets[0];b.visibility(false);assert.equal(old.readyState,3);b.visibility(true);assert.equal(b.sockets.length,2);old.message({type:'changed',epoch:'qa-epoch',revision:999,scopes:['app']});b.sockets[1].open();b.sockets[1].message({type:'ready',epoch:'new-epoch',revision:0});assert.equal(b.events.at(-1).reason,'reconnect');assert.equal(b.events.at(-1).cursorChanged,true);b.client.dispose();a.client.dispose();
});
test('self request echoes are ignored only locally; concurrent peer notifications are reread after own write settles',()=>{
 const h=clientHarness(),mutation=h.client.mutation('/api/app',{method:'POST',body:JSON.stringify({action:'set_attendance'})});h.changed(1,{mutationId:mutation.id});assert.equal(h.events.filter(e=>e.reason==='notification').length,0);
 h.changed(2);mutation.done();assert.equal(h.events.at(-1).reason,'peer-during-write');assert.deepEqual(h.events.at(-1).scopes,['attendance']);assert.equal(h.client.mutation('/api/app',{method:'POST',body:'{"action":"session_roster"}'}),null);h.client.dispose();
});
test('live leases reauthenticate proactively; disconnected/omitted notifications have low-frequency reconciliation',()=>{
 const h=clientHarness();assert.ok(h.timers.some(t=>t.ms===30000));h.timers.find(t=>t.ms===55000&&!t.cancelled).fn();assert.equal(h.sockets.length,2);assert.equal(h.sockets[0].readyState,3);h.sockets[1].open();h.sockets[1].close();assert.ok(h.timers.some(t=>t.ms===500&&!t.cancelled));h.client.dispose();
});
test('planned lease renewal with an unchanged persisted cursor avoids another bootstrap; genuine reconnection still reconciles',()=>{
 const h=clientHarness(),count=()=>h.events.filter(e=>e.type==='invalidate').length,before=count();
 h.timers.find(t=>t.ms===55000&&!t.cancelled).fn();h.sockets[1].open();h.sockets[1].message({type:'ready',epoch:'qa-epoch',revision:0});assert.equal(count(),before);
 h.sockets[1].close();h.timers.find(t=>t.ms===500&&!t.cancelled).fn();h.sockets[2].open();h.sockets[2].message({type:'ready',epoch:'qa-epoch',revision:0});assert.equal(count(),before+1);h.client.dispose();
});
test('repeated WebSocket failures and planned renewals cannot postpone missed-event safety reconciliation',()=>{
 const h=clientHarness(),safety=h.timers.find(t=>t.ms===30000&&!t.cancelled);
 h.timers.find(t=>t.ms===55000&&!t.cancelled).fn();h.sockets[1].open();h.sockets[1].message({type:'ready',epoch:'qa-epoch',revision:0});
 for(let n=0;n<3;n++){h.sockets.at(-1).close();h.timers.filter(t=>t.ms===500&&!t.cancelled).at(-1).fn();h.sockets.at(-1).open();}
 assert.equal(safety.cancelled,false);safety.fn();assert.equal(h.events.at(-1).reason,'fallback');assert.deepEqual(h.events.at(-1).scopes,['app','attendance','zoom']);h.client.dispose();
});
test('authority refresh coalesces bursts, aborts stale read-only requests and serializes the newest read',async()=>{
 let reads=0,invalidations=0;const calls=[];
 const refresh=createUpdateRefresh(async(scopes,event)=>{reads++;calls.push(scopes);if(reads===1)await new Promise((_,reject)=>event.signal.addEventListener('abort',()=>reject(new DOMException('superseded','AbortError'))));},{delayMs:0,invalidate:()=>invalidations++});
 refresh.request({type:'invalidate',scopes:['attendance']});refresh.request({type:'invalidate',scopes:['attendance']});await wait(5);refresh.request({type:'invalidate',scopes:['app','zoom']});await wait(10);assert.equal(reads,2);assert.deepEqual(calls,[['attendance'],['app','zoom','attendance']]);assert.equal(invalidations,3);refresh.dispose();
});
test('a failed authority read retains confirmed state and retries without a new mutation',async()=>{
 let reads=0,errors=0;const timers=[];
 const refresh=createUpdateRefresh(async()=>{if(++reads===1)throw new Error('offline');},{onError:()=>errors++,setTimer:fn=>{timers.push(fn);return fn;},clearTimer(){}});
 refresh.request({type:'invalidate',scopes:['app']});await timers.shift()();assert.equal(errors,1);await timers.shift()();assert.equal(reads,2);refresh.dispose();
});
test('a narrow notification retains the superseded full-read scope and new evidence bypasses failed-read backoff',async()=>{
 const timers=[],calls=[];let attempts=0;
 const refresh=createUpdateRefresh(async scopes=>{calls.push(scopes);if(++attempts===1)throw Error('temporary API failure');},{setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{if(timer)timer.cancelled=true;}});
 refresh.request({type:'invalidate',scopes:['app']});await timers[0].fn();assert.equal(timers[1].ms,250);
 refresh.request({type:'invalidate',scopes:['attendance']});assert.equal(timers[1].cancelled,true);assert.equal(timers[2].ms,20);await timers[2].fn();assert.deepEqual(calls[1],['app','attendance']);refresh.dispose();
 const readScopes=[];const active=createUpdateRefresh(async(scopes,event)=>{readScopes.push(scopes);if(readScopes.length===1)await new Promise((_,reject)=>event.signal.addEventListener('abort',()=>reject(Error('superseded'))));},{delayMs:0});
 active.request({type:'invalidate',scopes:['app']});await wait(5);active.request({type:'invalidate',scopes:['attendance']});await wait(10);assert.deepEqual(readScopes[1],['attendance','app']);active.dispose();
});
test('Note saves serialize newer typing; saved dirty clears and later remote reads update a clean editor',async()=>{
 const pending=deferred(),calls=[],values=[];const draft=createLiveNoteDraft('base',{onValue:v=>values.push(v),send:async(value,expected)=>{calls.push([value,expected]);if(calls.length===1)await pending.promise;return{lessonNote:value};}});
 draft.change('first');const saving=draft.save();draft.change('second');const another=draft.save();pending.resolve();await Promise.all([saving,another]);assert.deepEqual(calls,[['first','base'],['second','first']]);assert.equal(draft.state().dirty,false);draft.receive('peer');assert.equal(draft.state().value,'peer');
});
test('remote Note changes and compare-save conflict retain typed drafts until explicit review',async()=>{
 const draft=createLiveNoteDraft('base',{send:async()=>{throw Object.assign(new Error('conflict'),{data:{code:'LESSON_NOTE_CONFLICT',lessonNote:'latest'}});}});draft.change('my unfinished draft');draft.receive('peer');assert.equal(draft.state().value,'my unfinished draft');assert.equal(draft.state().conflict,true);await assert.rejects(draft.save(),/draft was kept/);draft.keepDraft();await assert.rejects(draft.save(),/conflict/);assert.equal(draft.state().remote,'latest');draft.useRemote();assert.equal(draft.state().value,'latest');assert.equal(draft.state().dirty,false);
});
test('lost Note acknowledgement is reconciled when the server already holds the exact draft',async()=>{
 const draft=createLiveNoteDraft('base',{send:async()=>{throw Object.assign(new Error('lost response'),{data:{code:'LESSON_NOTE_CONFLICT',lessonNote:'wanted'}});}});draft.change('wanted');await draft.save();assert.equal(draft.state().dirty,false);
});
test('authoritative CLOSED projection updates History/Reports and disables QR without rewriting FIXED assignment or other occurrences',()=>{
 const data={sessions:[{id:'one',lesson_instance_id:'occ',teacher_id:'actual',qr_available:1},{id:'other'}],history:[],historyRecords:[{session_id:'other',student_id:'keep'}],attendanceLessons:[{occurrence_id:'occ',teacher_id:'fixed'},{occurrence_id:'sibling',teacher_id:'other'}],upcoming:[],summary:{attendanceRate:0},substituteDuties:[]};
 const result={sessions:[{id:'one',lesson_instance_id:'occ',status:'CLOSED',lesson_note:'peer note',teacher_id:'actual',qr_available:0}],records:[{session_id:'one',student_id:'student',status:'PRESENT'}],missingSessionIds:[],attendanceRate:100};
 const next=applySharedSessions(data,result);assert.deepEqual(next.sessions,[{id:'other'}]);assert.equal(next.history[0].status,'CLOSED');assert.equal(next.history[0].qr_available,0);assert.equal(next.attendanceLessons[0].teacher_id,'fixed');assert.equal(next.attendanceLessons[0].attendance_state,'CLOSED');assert.equal(next.attendanceLessons[1],data.attendanceLessons[1]);assert.equal(next.historyRecords.length,2);assert.equal(next.summary.attendanceRate,100);
});

test('focus/visible/fallback/unchanged reconnect share an active authority read instead of aborting it',async()=>{
 const pending=deferred();let reads=0,aborts=0,invalidations=0;
 const refresh=createUpdateRefresh(async(_scopes,event)=>{reads++;event.signal.addEventListener('abort',()=>aborts++);await pending.promise;},{delayMs:0,invalidate:()=>invalidations++});
 refresh.request({type:'invalidate',scopes:['app','zoom'],reason:'focus'});await wait(5);
 for(const reason of ['visible','fallback','reconnect','focus','subscribe'])refresh.request({type:'invalidate',scopes:['app','zoom'],reason});
 await wait(5);assert.equal(reads,1);assert.equal(aborts,0);assert.equal(invalidations,0);pending.resolve();await wait(5);assert.equal(reads,1);refresh.dispose();
});
test('a changed reconnect cursor fences a passive read, while an uncovered passive scope gets one trailing read',async()=>{
 let release;const calls=[];let invalidations=0;
 const refresh=createUpdateRefresh(async(scopes,event)=>{calls.push({scopes,reason:event.reason});if(calls.length===1)await new Promise((resolve,reject)=>{release=resolve;event.signal.addEventListener('abort',()=>reject(new DOMException('stale','AbortError')));});},{delayMs:0,invalidate:()=>invalidations++});
 refresh.request({type:'invalidate',scopes:['app'],reason:'focus'});await wait(5);
 refresh.request({type:'invalidate',scopes:['zoom'],reason:'visible'});release();await wait(10);
 assert.deepEqual(calls,[{scopes:['app'],reason:'focus'},{scopes:['zoom'],reason:'visible'}]);assert.equal(invalidations,0);
 refresh.request({type:'invalidate',scopes:['app'],reason:'reconnect',cursorChanged:true});await wait(5);assert.equal(invalidations,1);refresh.dispose();
});
test('passive polling after a committed change keeps its own reason and does not pretend to be another notification',async()=>{
 const reasons=[];let invalidations=0;
 const refresh=createUpdateRefresh(async(_scopes,event)=>{reasons.push(event.reason);},{delayMs:0,invalidate:()=>invalidations++});
 for(const reason of ['notification','fallback','focus']){refresh.request({type:'invalidate',scopes:['app'],reason});await wait(5);}
 assert.deepEqual(reasons,['notification','fallback','focus']);assert.equal(invalidations,1);refresh.dispose();
});
test('a reconnect with a changed cursor supersedes an active passive snapshot',async()=>{
 const calls=[];let invalidations=0;
 const refresh=createUpdateRefresh(async(scopes,event)=>{calls.push({scopes,signal:event.signal});if(calls.length===1)await new Promise(resolve=>event.signal.addEventListener('abort',resolve,{once:true}));},{delayMs:0,invalidate:()=>invalidations++});
 refresh.request({type:'invalidate',reason:'focus',scopes:['app','zoom']});await wait(5);
 refresh.request({type:'invalidate',reason:'reconnect',cursorChanged:true,scopes:['app']});await wait(10);
 assert.equal(calls[0].signal.aborted,true);assert.deepEqual(calls[1].scopes,['app','zoom']);assert.equal(invalidations,1);refresh.dispose();
});
