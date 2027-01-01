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
 const state=hooks(),calls=[],changes=[];
 const row={id:'lesson',sessionId:'round',lesson_date:'2026-12-01',start_time:'18:00',end_time:'19:00',type:'REGULAR',status:'OPEN',canStart:true};
 state.values.push('class','Class',[row],new Set(),null,1,false,false,'');
 const render=component(raw,{...primitives(raw),...state,QR_PAGE_SIZE:10,currentMalaysiaDate:()=> '2026-11-09',fetch:async(url,options)=>{calls.push({url,body:options?.body&&JSON.parse(options.body)});return Response.json(options?.method==='POST'?{ok:true}:{occurrences:[{...row,status:'UPCOMING',sessionId:undefined}]});}},'QrDownloadView');
 const draw=()=>{state.reset();return render({onChanging:()=>changes.push('changing'),onChanged:()=>changes.push('changed')});};
 const deactivate=elements(draw()).find(e=>e.type==='Button'&&text(e)==='Reset QR');
 deactivate.props.onClick();deactivate.props.onClick();await new Promise(r=>setImmediate(r));
 assert.deepEqual(calls[0].body,{action:'reset_qr',occurrenceId:'lesson',sessionId:'round'});assert.equal(calls.length,2);assert.deepEqual(changes,['changing','changed']);
 assert.equal(elements(draw()).some(e=>e.type==='Button'&&text(e)==='Reset QR'),false);
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Start QR').props.onClick();
 assert.equal(calls.length,2);assert.equal(elements(draw()).find(e=>e.type==='AlertDialog').props.open,true);assert.deepEqual(changes,['changing','changed'],'confirmation alone does not start the mutation');
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Confirm & Start QR').props.onClick();await new Promise(r=>setImmediate(r));
 assert.equal(calls.length,3);assert.deepEqual(changes,['changing','changed','changing','changed']);
});

// Runs the real Home code for returning from Download QR, without a browser.
function returnFlow({results,classes=[],selected=null}) {
 const between=(from,to)=>{const start=page.indexOf(from);assert.ok(start>=0,from);return page.slice(start,page.indexOf(to,start));};
 const source=between('  const loadLatest = useCallback','  useEffect(() => {\n    const params')
  +between('  function openQrDownload(','  function openClassDetail(')
  +'return {leaveQrDownload,openQrDownload,continueFromQrDownload,refreshReturnedClass,qrChangeStarted,qrChangeFinished};';
 const log=[],versions=[],keys=[],location={pathname:'/',search:'',hash:'#classes'},qrTraverse={current:null};
 const screen={dialogs:0};
 const go=url=>{const at=new URL(url,'https://app.test');location.pathname=at.pathname;location.search=at.search;location.hash=at.hash;};
 const window={location,scrollTo(){},setTimeout(){},clearTimeout(){},history:{state:null,pushState(state,_,url){this.state=state;go(url);},replaceState(state,_,url){this.state=state;go(url);},back(){this.state=null;go('/#classes');return qrTraverse.current();}}};
 const forward=url=>{go(url);return qrTraverse.current();};
 const set=name=>value=>log.push([name,value]);
 const qrDownloadOpen={current:null},qrDownloadSession={current:null},qrDownloadVisit={current:0};
 const qrPendingChanges={current:new Map()},qrRefreshGeneration={current:new Map()};
 let classRefresh={};
 const flow=compile(source,{window,URLSearchParams,qrTraverse,openDialogCount:()=>screen.dialogs,closeTopDialog:()=>keys.push('Escape'),data:{classes},selectedClass:selected,qrDownloadOpen,qrDownloadSession,qrDownloadVisit,qrPendingChanges,qrRefreshGeneration,dataVersion:{current:0},useCallback:fn=>fn,useEffect:fn=>fn(),
  load:async version=>{versions.push(version);return results.shift();},
  setClassRefresh:updater=>{const next=updater(classRefresh);if(next!==classRefresh){classRefresh=next;log.push(['refresh',classRefresh]);}},setQrDownloadClassId:set('qr'),setReturnClassId:set('return'),setSelectedClass:set('class'),setActiveSession:set('session'),setView:set('view')});
 return {...flow,window,screen,keys,forward,log,versions,qrDownloadOpen,refreshState:id=>classRefresh[id]};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('Back from Download QR shows Class Detail first, then reads newer data; a superseded read is repeated',async()=>{
 const h=returnFlow({results:[undefined,{sessions:[]}]});
 h.openQrDownload('class 1');assert.equal(h.window.location.pathname,'/');assert.equal(h.window.location.search,'?qrDownload=class%201');
 h.log.length=0;h.window.history.back();
 assert.deepEqual(h.log,[['qr',null],['refresh',{'class 1':'loading'}]]);
 await settle();assert.deepEqual(h.versions,[1,1]);assert.deepEqual(h.log.at(-1),['refresh',{}]);
 h.window.history.back();await settle();assert.equal(h.versions.length,2,'an unrelated Back does not reload');
});

test('a failed refresh keeps Class Detail with a retry and never clears the class',async()=>{
 const h=returnFlow({results:[false,{sessions:[]}]});
 h.openQrDownload('class');h.log.length=0;h.window.history.back();await settle();
 assert.deepEqual(h.log.at(-1),['refresh',{class:'failed'}]);assert.equal(h.log.some(([name])=>name==='class'),false);
 await h.refreshReturnedClass('class');assert.deepEqual(h.log.slice(-2),[['refresh',{class:'loading'}],['refresh',{}]]);
 assert.match(page,/<fieldset disabled=\{Boolean\(refreshState\)\}[^>]*>\{lessonActions\(/);
});

test('Continue Attendance opens only the exact OPEN session from fresh data',async()=>{
 const open={id:'s2',lesson_instance_id:'l2',status:'OPEN',class_id:'class'};
 const h=returnFlow({results:[{sessions:[{id:'s1',lesson_instance_id:'l1',status:'OPEN',class_id:'class'},open]},{sessions:[{...open,class_id:'another-class'}]},false]});
 h.openQrDownload('class');h.log.length=0;await h.continueFromQrDownload('l2');
 assert.deepEqual(h.log.find(([name])=>name==='session'),['session',open]);assert.deepEqual(h.log.at(-1),['view','attendance']);
 assert.equal(h.window.location.pathname,'/');assert.equal(h.versions.length,1);assert.equal(h.window.location.search,'');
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
 const calls=[];const draw=view({onBack:()=>calls.push('back'),onContinue:async id=>{calls.push(id);throw new Error('Attendance for this lesson is no longer open.');},onChanging:()=>calls.push('changing'),onChanged:()=>calls.push('changed')});
 const newTab=click({ctrlKey:true});link(draw(),'Back to Class Detail').props.onClick(newTab);assert.equal(newTab.prevented,false);
 link(draw(),'Back to Class Detail').props.onClick(click());link(draw(),'Continue Attendance').props.onClick(click());await settle();
 assert.deepEqual(calls,['back','lesson']);assert.match(text(draw()),/no longer open/);
 elements(draw()).find(e=>e.type==='Button'&&text(e)==='Deactivate QR').props.onClick();await settle();assert.deepEqual(calls.slice(-2),['changing','changed']);
});

test('a Continue Attendance request cannot navigate after Back and reopening any QR view',async()=>{
 for(const reopenedClass of ['B','A']){
  let complete;
  const original=new Promise(resolve=>{complete=resolve;});
  const h=returnFlow({results:[original,{sessions:[]}]});
  h.openQrDownload('A');
  const previous=h.continueFromQrDownload('lesson-A');
  h.window.history.back();await settle();
  h.openQrDownload(reopenedClass);h.log.length=0;
  complete({sessions:[{id:'sA',class_id:'A',lesson_instance_id:'lesson-A',status:'OPEN'}]});
  await previous;
  assert.equal(h.qrDownloadOpen.current,reopenedClass);
  assert.equal(h.window.location.search,`?qrDownload=${reopenedClass}`);
  assert.deepEqual(h.log,[],'the abandoned visit cannot open an attendance session or close the replacement view');
 }
});

test('return keeps actions locked until every QR write settles and the newest per-class refresh succeeds',async()=>{
 let completeA,completeB;
 const oldA=new Promise(resolve=>{completeA=resolve;});
 const newB=new Promise(resolve=>{completeB=resolve;});
 const h=returnFlow({results:[oldA,newB,{sessions:[]}]});
 h.openQrDownload('A');h.qrChangeStarted('A');h.qrChangeStarted('A');
 h.window.history.back();await settle();
 assert.equal(h.refreshState('A'),'loading');
 assert.deepEqual(h.versions,[],'Back must not unlock from a pre-write read');
 h.qrChangeFinished('A');await settle();
 assert.deepEqual(h.versions,[],'an outstanding write still blocks the read');
 h.qrChangeFinished('A');
 assert.equal(h.refreshState('A'),'loading');
 assert.equal(h.versions.length,1,'read starts only after the last write settles');

 h.openQrDownload('B');h.qrChangeStarted('B');
 h.window.history.back();await settle();
 assert.equal(h.refreshState('B'),'loading');
 h.qrChangeFinished('B');
 assert.equal(h.versions.length,2);
 completeA({sessions:[]});await settle();
 assert.equal(h.refreshState('A'),undefined);
 assert.equal(h.refreshState('B'),'loading','another class cannot clear this lock');
 completeB(false);await settle();
 assert.equal(h.refreshState('B'),'failed','on failure the actions stay locked');
 await h.refreshReturnedClass('B');
 assert.equal(h.refreshState('B'),undefined,'only the successful fresh read unlocks actions');

 let stale;
 const h2=returnFlow({results:[new Promise(resolve=>{stale=resolve;}),{sessions:[]}]});
 h2.openQrDownload('A');h2.window.history.back();
 h2.qrChangeStarted('A');
 stale({sessions:[]});await settle();
 assert.equal(h2.refreshState('A'),'loading','an older refresh cannot unlock a class with a newer pending mutation');
 h2.qrChangeFinished('A');await settle();
 assert.equal(h2.refreshState('A'),undefined);

 const open={id:'sA',class_id:'A',lesson_instance_id:'lesson-A',status:'OPEN'};
 const h3=returnFlow({results:[{sessions:[open]}]});
 h3.openQrDownload('A');h3.qrChangeStarted('A');h3.qrChangeFinished('A');
 assert.equal(h3.refreshState('A'),'loading');
 await h3.continueFromQrDownload('lesson-A');
 assert.equal(h3.refreshState('A'),undefined,'Continue has already loaded fresh data and clears the hidden lock');
 assert.deepEqual(h3.log.find(([name])=>name==='session'),['session',open]);
});

test('browser Back with the future lesson confirmation open closes only the confirmation',()=>{
 const h=returnFlow({results:[]});h.openQrDownload('class');h.log.length=0;h.screen.dialogs=1;
 h.window.history.back();
 assert.deepEqual(h.keys,['Escape']);assert.deepEqual(h.log,[],'the page stays mounted, so its selection and page number stay');
 assert.equal(h.window.location.search,'?qrDownload=class');assert.equal(h.window.location.hash,'#classes');assert.equal(h.qrDownloadOpen.current,'class');assert.equal(h.versions.length,0);
});

test('browser Forward reopens Download QR inside the app for a class this account still has',()=>{
 const row={id:'class'},h=returnFlow({results:[{sessions:[]}],classes:[row],selected:row});
 h.openQrDownload('class');h.window.history.back();h.log.length=0;h.screen.dialogs=1;
 assert.equal(h.forward('/?qrDownload=class#classes'),true,'the general Back rule does not close Class Detail');
 assert.deepEqual(h.log,[['class',row],['qr','class']]);assert.equal(h.qrDownloadOpen.current,'class');
 const pasted=returnFlow({results:[{sessions:[]}],classes:[row]});pasted.forward('/?qrDownload=class#classes');pasted.window.history.back=()=>assert.fail('would leave the app');
 pasted.leaveQrDownload();assert.equal(pasted.window.location.search,'');assert.equal(pasted.qrDownloadOpen.current,null);
 const other=returnFlow({results:[],classes:[row]});
 assert.equal(other.forward('/?qrDownload=gone#classes'),false);assert.equal(other.window.location.search,'');assert.deepEqual(other.log,[]);
 const form=returnFlow({results:[],classes:[row],selected:row});form.screen.dialogs=2;
 form.forward('/?qrDownload=class#classes');assert.deepEqual(form.log,[]);assert.equal(form.window.location.search,'','an open form is not replaced');
 const history=readFileSync(new URL('../lib/view-history.ts',import.meta.url),'utf8');
 assert.match(history,/if \(current\.intercept\?\.\(\)\) return;\n[^\n]*\n\s+if \(openDialogCount\(\)\)/,'Download QR answers before the rule that closes dialogs');
});
