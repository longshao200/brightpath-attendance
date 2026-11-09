import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {qrHarness} from './support/qr-workflow-runtime.mjs';
import {component,elements,hooks,primitives,text} from './support/component-runtime.mjs';
const token=exported=>new URL(exported.url).searchParams.get('token');
for(const pg of [false,true])test(`${pg?'Postgres':'SQLite'}: new download after restart preserves round, expiry and marks; old PNG credential stays revoked`,async t=>{
 const h=await qrHarness(t,{pg});await h.settings(10);
 await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time)VALUES('sibling','class','alice','EXTRA','2026-10-19','18:00','18:30')");
 const a=(await h.download(['lesson'])).body.exports[0];
 assert.equal((await h.list()).body.occurrences.find(r=>r.id==='lesson').hasPreviousRound,false);
 const first=await h.start('lesson');const roster=(await h.get(token(a))).body;
 assert.equal((await h.post({token:token(a),selection:roster.students[0].selection})).status,201);
 const sibling=await h.start('sibling');const otherToken=new URL(sibling.body.url,'https://qa.test').searchParams.get('token');
 assert.equal((await h.app({action:'deactivate_qr',occurrenceId:'lesson',sessionId:first.body.sessionId})).status,200);
 assert.notEqual((await h.get(token(a))).status,200);
 const restarted=await h.start('lesson');assert.equal(restarted.status,200);
 const listed=(await h.list()).body.occurrences;
 assert.equal(listed.find(r=>r.id==='lesson').hasPreviousRound,true);
 assert.equal(listed.find(r=>r.id==='sibling').hasPreviousRound,false);
 const before=await h.db.prepare('SELECT * FROM attendance_sessions ORDER BY id').all();
 const b=(await h.download(['lesson'])).body.exports[0];assert.notEqual(token(b),token(a));
 const active=await h.get(token(b));assert.equal(active.status,200);
 assert.equal((await h.post({token:token(b),selection:active.body.students[0].selection})).status,201);
 const records=await h.db.prepare('SELECT * FROM attendance_records ORDER BY id').all();
 const expiry=await h.db.prepare('SELECT qr_expires_at FROM lesson_qr_credentials WHERE lesson_instance_id=?').bind('lesson').first();
 assert.equal((await h.download(['lesson'])).status,200);
 assert.deepEqual(await h.db.prepare('SELECT * FROM attendance_sessions ORDER BY id').all(),before);
 assert.deepEqual(await h.db.prepare('SELECT * FROM attendance_records ORDER BY id').all(),records);
 assert.deepEqual(await h.db.prepare('SELECT qr_expires_at FROM lesson_qr_credentials WHERE lesson_instance_id=?').bind('lesson').first(),expiry);
 assert.notEqual((await h.get(token(a))).status,200);
 assert.notEqual((await h.post({token:token(a),selection:roster.students[0].selection})).status,201);
 assert.equal((await h.get(otherToken)).status,200);
 h.actor({id:'outsider',role:'TEACHER',teacherId:'outside'});assert.equal((await h.download(['lesson'])).status,403);
});
const source=readFileSync(new URL('../app/qr-download/page.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
function ui(rows,fetch){
 const state=hooks(),files=[],clicks=[],selection=new Set(['sibling']);
 state.values.push('class','Class',rows,selection,null,1,false,false,'');
 const render=component(source,{...primitives(source),...state,QR_PAGE_SIZE:10,currentMalaysiaDate:()=> '2026-10-19',fetch,
  buildQrDownload:async rows=>{files.push(rows);return {bytes:new Uint8Array([1]),type:'image/png',filename:'lesson.png'};},
  document:{createElement:()=>({click(){clicks.push(this.download);},remove(){}}),body:{appendChild(){}}},
  URL:{createObjectURL:()=> 'blob:png',revokeObjectURL(){}},window:{setTimeout(){}},
 },'QrDownloadPage');
 const draw=()=>{state.reset();return render();};
 const button=name=>elements(draw()).find(e=>e.type==='Button'&&text(e)===name);
 return{state,files,clicks,selection,draw,button};
}
const flush=()=>new Promise(r=>setImmediate(r));
test('actual Download QR page resets, restarts, offers exact one-click PNG and retains unrelated bulk selection',async t=>{
 const h=await qrHarness(t);const first=await h.start('lesson');
 const row=(await h.list()).body.occurrences.find(r=>r.id==='lesson');const calls=[];
 const p=ui([row],async(url,options)=>{
  const body=options?.body?JSON.parse(options.body):null;calls.push({url,body});
  const r=url==='/api/app'?await h.app(body):body?.action==='start'?await h.start(body.occurrenceIds[0]):body?await h.download(body.occurrenceIds):await h.list();
  return Response.json(r.body,{status:r.status});
 });
 assert.equal(p.button('Download New QR'),undefined);
 p.button('Deactivate QR').props.onClick();
 // Await actual asynchronous DB work without a fixed assumption about completion.
 for(let i=0;i<300&&(!p.button('Start QR')||p.button('Start QR').props.disabled);i++)await new Promise(r=>setTimeout(r,10));
 assert.ok(p.button('Start QR'));p.button('Start QR').props.onClick();
 for(let i=0;i<300&&!p.button('Download New QR');i++)await new Promise(r=>setTimeout(r,10));
 assert.match(text(p.draw()),/QR restarted\. Please download a new QR code\./);
 const download=p.button('Download New QR');assert.ok(download);download.props.onClick();download.props.onClick();
 for(let i=0;i<300&&!p.files.length;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(p.files.length,1);assert.deepEqual(calls.at(-1).body,{classId:'class',occurrenceIds:['lesson']});
 assert.equal(p.files[0].length,1);assert.equal(p.files[0][0].id,'lesson');assert.deepEqual(p.clicks,['lesson.png']);
 assert.deepEqual([...p.state.values[3]],['sibling']);
 const sessions=(await h.db.prepare('SELECT * FROM attendance_sessions').all()).results;
 assert.equal(sessions.length,1);assert.notEqual(sessions[0].id,first.body.sessionId);assert.equal(sessions[0].status,'OPEN');
});
test('download failure remains retryable, future restart retains confirmation and download never calls Start',async()=>{
 const row={id:'lesson',lesson_date:'2026-12-01',start_time:'18:00',end_time:'19:00',type:'REGULAR',status:'UPCOMING',hasPreviousRound:true,canStart:true};
 const calls=[];let fail=true;
 const p=ui([row],async(url,options)=>{const body=JSON.parse(options.body);calls.push(body);return body.action==='start'?Response.json({sessionId:'round'}):fail?Response.json({error:'Unavailable'},{status:409}):Response.json({exports:[{id:'lesson'}]});});
 p.button('Start QR').props.onClick();assert.equal(calls.length,0);
 assert.equal(elements(p.draw()).find(e=>e.type==='AlertDialog').props.open,true);
 p.button('Confirm & Start QR').props.onClick();await flush();
 p.button('Download New QR').props.onClick();await flush();assert.match(text(p.draw()),/Unavailable/);assert.equal(p.files.length,0);
 fail=false;p.button('Download New QR').props.onClick();await flush();assert.equal(p.files.length,1);
 assert.equal(calls.filter(c=>c.action==='start').length,1);assert.deepEqual(calls.at(-1),{classId:'class',occurrenceIds:['lesson']});
 p.button('Download Selected QR (1)').props.onClick();await flush();assert.deepEqual(calls.at(-1),{classId:'class',occurrenceIds:['sibling']});
});
