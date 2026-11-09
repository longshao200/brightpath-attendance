import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
const source=readFileSync(new URL('../app/qr/page.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
const flush=()=>new Promise(r=>setImmediate(r));
function page(fetch,token='token'){
 const state=hooks(),events=new Map();let effect,interval,cleanup,pending;
 const document={visibilityState:'visible',addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n)};
 const render=component(source,{...primitives(source),...state,useEffect:fn=>{effect??=fn;},document,window:{location:{search:`?token=${token}`},setTimeout:fn=>{fn();return 1;},clearTimeout(){},setInterval:fn=>{interval=fn;return 2;},clearInterval(){interval=null;},addEventListener:(n,f)=>events.set(n,f),removeEventListener:n=>events.delete(n)},fetch:(...args)=>{pending=Promise.resolve(fetch(...args));return pending;},formatMalaysiaDate:()=>'',formatMalaysiaTime:()=>''},'QrAttendancePage');
 const draw=()=>{state.reset();return render();};draw();cleanup=effect();
 return {draw,document,events,ready:async()=>{await pending;await flush();},poll:()=>interval?.(),cleanup,select(){elements(draw()).find(e=>e.type==='QrStudentNamePicker').props.onSelect(0);},submit(){return elements(draw()).find(e=>e.type==='form').props.onSubmit({preventDefault(){}});}};
}
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'}: open Student page detects exact reset, stale submit denied, new QR and other lesson work`,async t=>{
 const h=await qrHarness(t,{pg});const start=await h.start('lesson');const token=new URL(start.body.url,'https://test').searchParams.get('token');let posts=0;
 const p=page(async(url,options)=>{if(options?.method==='POST'){posts++;return h.qrResponse(new Request('https://test/api/qr',options));}return h.qrResponse(new Request(`https://test${url}`));},token);
 await p.ready();p.select();
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('other-lesson','class','alice','EXTRA','2026-10-19','18:00','18:30')");
 const other=await h.issue('other-lesson');
 const oldForm=elements(p.draw()).find(e=>e.type==='form');
 assert.equal((await h.app({action:'deactivate_qr',occurrenceId:'lesson',sessionId:start.body.sessionId})).status,200);
 p.poll();await p.ready();assert.match(text(p.draw()),/Attendance unavailable/);
 await oldForm.props.onSubmit({preventDefault(){}});assert.equal(posts,0);
 assert.notEqual((await h.post({token,selection:'stale'})).status,201);
 const fresh=await h.start('lesson');assert.equal(fresh.status,200);assert.equal((await h.get(new URL(fresh.body.url,'https://test').searchParams.get('token'))).status,200);
 assert.equal((await h.get(other.access_code)).status,200);p.cleanup();assert.equal(p.events.size,0);
});
test('foreground events revalidate, active checks retain selection, and submission preflight blocks stale form',async()=>{
 let status=200,reads=0,posts=0;
 const p=page(async(url,options)=>{if(options?.method==='POST')posts++;else reads++;return Response.json(status===200?{session:{className:'Class'},students:[{englishFullName:'Name',selection:'identity'}]}:{error:'QR revoked'},{status});});
 await flush();p.select();p.poll();await flush();assert.equal(elements(p.draw()).find(e=>e.type==='QrStudentNamePicker').props.selected,0);
 p.document.visibilityState='hidden';const before=reads;p.events.get('visibilitychange')();await flush();assert.equal(reads,before);
 p.document.visibilityState='visible';for(const event of ['visibilitychange','focus','pageshow']){p.events.get(event)();await flush();}assert.equal(reads,before+3);
 status=410;await p.submit();assert.equal(posts,0);assert.match(text(p.draw()),/Attendance unavailable/);p.cleanup();
});
test('transient GET failure keeps valid form and selection; removed explanatory copy is absent',async()=>{
 let fail=false;
 const p=page(async()=>{if(fail)throw new Error('Network unavailable');return Response.json({session:{className:'Class'},students:[{englishFullName:'Name',selection:'id'}]});});
 await flush();p.select();fail=true;p.poll();await flush();assert.ok(elements(p.draw()).some(e=>e.type==='form'));assert.equal(elements(p.draw()).find(e=>e.type==='QrStudentNamePicker').props.selected,0);
 assert.doesNotMatch(text(p.draw()),/Choose your own name|No student login is required/);assert.doesNotMatch(source,/qr-name-help/);p.cleanup();
});
