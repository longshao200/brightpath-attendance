import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/qr-workflow-runtime.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
test('Download QR routes by exact lesson directly to its existing open Live Attendance',()=>{
 const start=page.indexOf('    const qrLesson =');
 const source=page.slice(start,page.indexOf('  },[data]);',start));
 const selected=[],views=[];
 const expected={id:'session-2',lesson_instance_id:'lesson-2',status:'OPEN'};
 compile(source,{data:{sessions:[{id:'session-1',lesson_instance_id:'lesson-1',status:'OPEN'},expected]},window:{location:{search:'?qrLesson=lesson-2',pathname:'/'},setTimeout:fn=>{fn();return 1;},clearTimeout(){},history:{replaceState(){}}},setActiveSession:s=>selected.push(s),setReturnClassId:()=>{},setView:s=>views.push(s)});
 assert.equal(selected[0],expected);assert.deepEqual(views,['attendance']);
 const download=readFileSync(new URL('../app/qr-download/page.tsx',import.meta.url),'utf8');
 assert.match(download,/qrLesson=\$\{encodeURIComponent\(row.id\)\}/);
});

test('Download QR immediately deactivates the displayed round and returns to Start QR; future Start retains confirmation',async()=>{
 const {component,elements,hooks,primitives,text}=await import('./support/component-runtime.mjs');
 const raw=readFileSync(new URL('../app/qr-download/page.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
 const state=hooks(),calls=[];
 const row={id:'lesson',sessionId:'round',lesson_date:'2026-12-01',start_time:'18:00',end_time:'19:00',type:'REGULAR',status:'OPEN',canStart:true};
 state.values.push('class','Class',[row],new Set(),null,1,false,false,'');
 const render=component(raw,{...primitives(raw),...state,QR_PAGE_SIZE:10,currentMalaysiaDate:()=> '2026-11-09',fetch:async(url,options)=>{calls.push({url,body:options?.body&&JSON.parse(options.body)});return Response.json(options?.method==='POST'?{ok:true}:{occurrences:[{...row,status:'UPCOMING',sessionId:undefined}]});}},'QrDownloadPage');
 const draw=()=>{state.reset();return render();};
 const deactivate=elements(draw()).find(e=>e.type==='Button'&&text(e)==='Deactivate QR');
 deactivate.props.onClick();deactivate.props.onClick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(calls[0].body,{action:'deactivate_qr',occurrenceId:'lesson',sessionId:'round'});assert.equal(calls.length,2);
 assert.equal(elements(draw()).some(e=>e.type==='Button'&&text(e)==='Deactivate QR'),false);
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Start QR').props.onClick();
 assert.equal(calls.length,2);assert.equal(elements(draw()).find(e=>e.type==='AlertDialog').props.open,true);
});
