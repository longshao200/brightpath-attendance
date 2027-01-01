import { homePageSource } from './support/app-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compile} from './support/qr-workflow-runtime.mjs';
const page=homePageSource();
test('Download QR routes by exact lesson directly to its existing open Live Attendance',()=>{
 const start=page.indexOf('    const qrLesson =');
 const source=page.slice(start,page.indexOf('  },[data]);',start));
 const selected=[],views=[];
 const expected={id:'session-2',lesson_instance_id:'lesson-2',status:'OPEN'};
 compile(source,{data:{sessions:[{id:'session-1',lesson_instance_id:'lesson-1',status:'OPEN'},expected]},window:{location:{search:'?qrLesson=lesson-2',pathname:'/'},setTimeout:fn=>{fn();return 1;},clearTimeout(){},history:{replaceState(){}}},setActiveSession:s=>selected.push(s),setReturnClassId:()=>{},setView:s=>views.push(s)});
 assert.equal(selected[0],expected);assert.deepEqual(views,['attendance']);
 const download=readFileSync(new URL('../components/qr-download-view.tsx',import.meta.url),'utf8');
 assert.match(download,/qrLesson=\$\{encodeURIComponent\(row.id\)\}/);
});

test('Download QR immediately resets the displayed round and returns to Start QR; future Start retains confirmation',async()=>{
 const {component,elements,hooks,primitives,text}=await import('./support/component-runtime.mjs');
 const raw=readFileSync(new URL('../components/qr-download-view.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
 const state=hooks(),calls=[];
 const row={id:'lesson',sessionId:'round',lesson_date:'2026-12-01',start_time:'18:00',end_time:'19:00',type:'REGULAR',status:'OPEN',canStart:true};
 state.values.push('class','Class',[row],new Set(),null,1,false,false,'');
 const render=component(raw,{...primitives(raw),...state,QR_PAGE_SIZE:10,currentMalaysiaDate:()=> '2026-11-09',fetch:async(url,options)=>{calls.push({url,body:options?.body&&JSON.parse(options.body)});return Response.json(options?.method==='POST'?{ok:true}:{occurrences:[{...row,status:'UPCOMING',sessionId:undefined}]});}},'QrDownloadView');
 const draw=()=>{state.reset();return render();};
 const deactivate=elements(draw()).find(e=>e.type==='Button'&&text(e)==='Reset QR');
 deactivate.props.onClick();deactivate.props.onClick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(calls[0].body,{action:'reset_qr',occurrenceId:'lesson',sessionId:'round'});assert.equal(calls.length,2);
 assert.equal(elements(draw()).some(e=>e.type==='Button'&&text(e)==='Reset QR'),false);
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Start QR').props.onClick();
 assert.equal(calls.length,2);assert.equal(elements(draw()).find(e=>e.type==='AlertDialog').props.open,true);
});

// Runs the real Home code for returning from Download QR, without a browser.
function returnFlow({results}) {
 const between=(from,to)=>{const start=page.indexOf(from);assert.ok(start>=0,from);return page.slice(start,page.indexOf(to,start));};
 const source=between('  const loadLatest = useCallback','  useEffect(() => {\n    const params')
  +between('  function openQrDownload(','  function openClassDetail(')
  +'return {openQrDownload,continueFromQrDownload,refreshReturnedClass};';
 const log=[],versions=[],timers=[],duringBack=[],location={pathname:'/',search:''},listeners=[];
 const window={location,scrollTo(){},setTimeout:fn=>timers.push(fn),addEventListener:(name,fn)=>listeners.push(fn),removeEventListener(){},
  history:{pushState:(_,__,url)=>{[location.pathname,location.search]=url.split('?');},back(){location.pathname='/';const before=log.length;listeners.forEach(fn=>fn());duringBack.push(log.length-before);timers.splice(0).forEach(fn=>fn());}}};
 const set=name=>value=>log.push([name,value]);
 const qrDownloadOpen={current:null},qrDownloadSession={current:null};
 const flow=compile(source,{window,qrDownloadOpen,qrDownloadSession,dataVersion:{current:0},useCallback:fn=>fn,useEffect:fn=>fn(),
  load:async version=>{versions.push(version);return results.shift();},
  setClassRefresh:set('refresh'),setQrDownloadClassId:set('qr'),setReturnClassId:set('return'),setSelectedClass:set('class'),setActiveSession:set('session'),setView:set('view')});
 return {...flow,window,log,versions,duringBack,qrDownloadOpen};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('Back from Download QR shows Class Detail first, then reads newer data; a superseded read is repeated',async()=>{
 const h=returnFlow({results:[undefined,{sessions:[]}]});
 h.openQrDownload('class 1');assert.equal(h.window.location.pathname,'/qr-download');assert.equal(h.window.location.search,'classId=class%201');
 h.log.length=0;h.window.history.back();
 assert.deepEqual(h.duringBack,[0],'Class Detail returns after the shared Back handler, which closes open dialogs');
 assert.deepEqual(h.log,[['qr',null],['refresh',{classId:'class 1',state:'loading'}]]);
 await settle();assert.deepEqual(h.versions,[1,1]);assert.deepEqual(h.log.at(-1),['refresh',null]);
 h.window.history.back();await settle();assert.equal(h.versions.length,2,'an unrelated Back does not reload');
});

test('a failed refresh keeps Class Detail with a retry and never clears the class',async()=>{
 const h=returnFlow({results:[false,{sessions:[]}]});
 h.openQrDownload('class');h.log.length=0;h.window.history.back();await settle();
 assert.deepEqual(h.log.at(-1),['refresh',{classId:'class',state:'failed'}]);assert.equal(h.log.some(([name])=>name==='class'),false);
 await h.refreshReturnedClass('class');assert.deepEqual(h.log.slice(-2),[['refresh',{classId:'class',state:'loading'}],['refresh',null]]);
 assert.match(page,/<fieldset disabled=\{Boolean\(refreshState\)\}[^>]*>\{lessonActions\(/);
});

test('Continue Attendance opens only the exact OPEN session from fresh data',async()=>{
 const open={id:'s2',lesson_instance_id:'l2',status:'OPEN'};
 const h=returnFlow({results:[{sessions:[{id:'s1',lesson_instance_id:'l1',status:'OPEN'},open]},{sessions:[]},false]});
 h.openQrDownload('class');h.log.length=0;await h.continueFromQrDownload('l2');
 assert.deepEqual(h.log.find(([name])=>name==='session'),['session',open]);assert.deepEqual(h.log.at(-1),['view','attendance']);
 assert.equal(h.window.location.pathname,'/');assert.equal(h.versions.length,1);assert.deepEqual(h.duringBack,[0]);
 h.openQrDownload('class');await assert.rejects(h.continueFromQrDownload('l2'),/no longer open/);
 await assert.rejects(h.continueFromQrDownload('l2'),/Please try again/);assert.equal(h.qrDownloadOpen.current,'class');
});

test('Download QR keeps its web links for a direct visit and uses the app callbacks when opened from Class Detail',async()=>{
 const {component,elements,hooks,primitives,text}=await import('./support/component-runtime.mjs');
 const raw=readFileSync(new URL('../components/qr-download-view.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
 const row={id:'lesson',sessionId:'round',lesson_date:'2026-12-01',start_time:'18:00',end_time:'19:00',type:'REGULAR',status:'OPEN',canStart:true};
 const view=props=>{const state=hooks();state.values.push('class','Class',[row],new Set(),null,1,false,false,'');
  const render=component(raw,{...primitives(raw),...state,QR_PAGE_SIZE:10,currentMalaysiaDate:()=>'2026-12-01',fetch:async()=>Response.json({ok:true,occurrences:[row]})},'QrDownloadView');
  return()=>{state.reset();return render(props);};};
 const link=(tree,name)=>elements(tree).find(e=>e.type==='a'&&text(e).includes(name));
 const click=(extra={})=>{const event={button:0,prevented:false,preventDefault(){this.prevented=true;},...extra};return event;};
 const direct=view({})();for(const name of ['Back to Class Detail','Continue Attendance']){const event=click();link(direct,name).props.onClick(event);assert.equal(event.prevented,false);}
 const calls=[];const draw=view({onBack:()=>calls.push('back'),onContinue:async id=>{calls.push(id);throw new Error('Attendance for this lesson is no longer open.');},onChanged:()=>calls.push('changed')});
 const newTab=click({ctrlKey:true});link(draw(),'Back to Class Detail').props.onClick(newTab);assert.equal(newTab.prevented,false);
 link(draw(),'Back to Class Detail').props.onClick(click());link(draw(),'Continue Attendance').props.onClick(click());await settle();
 assert.deepEqual(calls,['back','lesson']);assert.match(text(draw()),/no longer open/);
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Deactivate QR').props.onClick();await settle();assert.equal(calls.at(-1),'changed');
});
