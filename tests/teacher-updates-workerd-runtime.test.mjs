import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {updatesWorkerd} from './support/teacher-updates-workerd.mjs';
import {crossAccountFixture,strip} from './support/cross-account-runtime.mjs';
import {observeDatabase,withDatabaseUpdates} from '../lib/database-update-context.ts';
import {updateScopes} from '../lib/teacher-update-scopes.mjs';
import {compile} from './support/route-runtime.mjs';
const waitFor=(socket)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('No WebSocket message')),2000);socket.addEventListener('message',function receive(event){if(event.data==='pong')return;clearTimeout(timer);socket.removeEventListener('message',receive);resolve(JSON.parse(event.data));});});

test('actual Worker subscription authenticates isolated sessions, rejects cross-origin/room spoofing, and native workerd delivers only private committed revisions',async t=>{
 const mf=await updatesWorkerd(t),h=await crossAccountFixture(t);
 const source=strip(await readFile(new URL('../worker/index.ts',import.meta.url),'utf8'));
 const worker=compile(source,{requireUser:h.auth.requireUser,getDb:()=>observeDatabase(h.db),withDatabaseUpdates,updateScopes,...h.publication,handler:{fetch:req=>req.method==='POST'?h.api.POST(req):h.api.GET(req)}},'return worker;');
 const env={TEACHER_UPDATES:{getByName:account=>({fetch:r=>mf.dispatchFetch(`http://localhost/subscribe?account=${account}`,{headers:r.headers}),notify:async(scopes,committedAt,mutationId)=>{await mf.dispatchFetch(`http://localhost/publish?account=${account}`,{method:'POST',body:JSON.stringify({scopes,committedAt,mutationId})});}})}};
 const req=(actor,origin='http://qa.local',query='')=>new Request(`http://qa.local/api/updates${query}`,{headers:{upgrade:'websocket',origin,cookie:h.cookies[actor]??''}});
 assert.equal((await worker.fetch(req('',undefined),env,{})).status,401);
 assert.equal((await worker.fetch(req('junwei','http://evil.test'),env,{})).status,403);
 const a=await worker.fetch(req('junwei'),env,{}),b=await worker.fetch(req('ngck',undefined,'?account=qa-junwei'),env,{}),out=await worker.fetch(req('qa-outsider'),env,{});
 assert.equal(a.status,101);assert.equal(b.status,101);
 const sockets=[a.webSocket,b.webSocket,out.webSocket],messages=sockets.map(()=>[]);
 for(let i=0;i<sockets.length;i++){sockets[i].addEventListener('message',e=>messages[i].push(JSON.parse(e.data)));sockets[i].accept();t.after(()=>sockets[i].close());}
 await new Promise(r=>setTimeout(r,30));
 const nextA=waitFor(sockets[0]),nextB=waitFor(sockets[1]);
 const tasks=[],request=h.request('junwei','/api/app',{action:'enrol_student',classId:'qa-fixed',studentId:'qa-student-3'}),trace=crypto.randomUUID();request.headers.set('x-brightpath-mutation-id',trace);const response=await worker.fetch(request,env,{waitUntil:promise=>tasks.push(promise)});assert.equal(response.status,200);await Promise.all(tasks);await h.drain();const changed=await nextB,own=await nextA;assert.equal(own.mutationId,trace);assert.equal(changed.mutationId,undefined);
 assert.equal(changed.type,'changed');assert.equal(changed.revision,1);assert.deepEqual(Object.keys(changed).sort(),['committedAt','epoch','revision','scopes','type']);assert.equal(messages[2].length,1,'outsider receives ready but no shared Class event');
 const authority=await h.get('ngck');assert.ok(authority.body.classStudents.some(row=>row.student_id==='qa-student-3'&&row.class_id==='qa-fixed'));
 await h.exec("UPDATE auth_sessions SET expires_at='2000-01-01' WHERE account_id='qa-ngck'");assert.equal((await worker.fetch(req('ngck'),env,{})).status,401);
 const reconnect=await mf.dispatchFetch('http://localhost/subscribe?account=qa-junwei',{headers:{upgrade:'websocket'}});const ready=waitFor(reconnect.webSocket);reconnect.webSocket.accept();const cursor=await ready;assert.equal(cursor.revision,1);assert.equal(cursor.epoch,messages[0][0].epoch);reconnect.webSocket.close();
});

test('native Durable Object rejects invalid leases, client publication and expires an authenticated lease',async t=>{
 const mf=await updatesWorkerd(t);assert.equal((await mf.dispatchFetch('http://localhost/subscribe?lease=62000',{headers:{upgrade:'websocket'}})).status,400);
 const r=await mf.dispatchFetch('http://localhost/subscribe?lease=150',{headers:{upgrade:'websocket'}}),socket=r.webSocket;const ready=waitFor(socket);socket.accept();await ready;
 const closed=new Promise(resolve=>socket.addEventListener('close',resolve));await new Promise(resolve=>setTimeout(resolve,200));await mf.dispatchFetch('http://localhost/publish',{method:'POST',body:JSON.stringify({scopes:['app'],committedAt:Date.now()})});const event=await closed;assert.equal(event.code,1008);
 const other=await mf.dispatchFetch('http://localhost/subscribe',{headers:{upgrade:'websocket'}});other.webSocket.accept();const rejected=new Promise(resolve=>other.webSocket.addEventListener('close',resolve));other.webSocket.send('{"scopes":["app"]}');assert.equal((await rejected).code,1008);
});
