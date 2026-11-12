import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {component,hooks,elements,primitives} from './support/component-runtime.mjs';
import {compile} from './support/route-runtime.mjs';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const strip=source=>source.replace(/^import .*;\n/gm,'').replace('export default ','');
function text(tree){if(Array.isArray(tree))return tree.map(text).join('');return tree?.props?text(tree.props.children):typeof tree==='string'||typeof tree==='number'?String(tree):'';}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const names=[{englishFullName:'Alex Same'},{englishFullName:'Alex Same'},{englishFullName:'陈 Mei'}];
function picker(){
 const source=strip(read('../components/qr-student-name-picker.tsx')),state=hooks(),effects=[];
 let selected=null;const render=component(source,{...primitives(source),...state,useEffect:fn=>effects.push(fn)},'QrStudentNamePicker');
 const draw=()=>{state.reset();return render({students:names,selected,disabled:false,onSelect:index=>selected=index});};
 return {draw,effects,select:()=>selected};
}
test('actual name picker retains duplicate entries, searches without merging identity and closes after a single selection',()=>{
 const h=picker(),tree=h.draw();elements(tree).find(n=>n.type==='Sheet').props.onOpenChange(true);
 let radios=elements(h.draw()).filter(n=>n.type==='input');assert.equal(radios.length,3);assert.notEqual(radios[0].props.value,radios[1].props.value);
 elements(h.draw()).find(n=>n.type==='Input').props.onChange({target:{value:'alex'}});assert.equal(elements(h.draw()).filter(n=>n.type==='input').length,2);
 radios=elements(h.draw()).filter(n=>n.type==='input');radios[1].props.onChange();assert.equal(h.select(),1);
 assert.equal(elements(h.draw()).find(n=>n.type==='Sheet').props.open,false);
 elements(h.draw()).find(n=>n.type==='Sheet').props.onOpenChange(true);assert.equal(elements(h.draw()).find(n=>n.type==='Input').props.value,'');
 elements(h.draw()).find(n=>n.type==='Input').props.onChange({target:{value:'not enrolled'}});assert.match(text(h.draw()),/No matching names/);
 assert.doesNotMatch(text(h.draw()),/UUID|Student Number/);
});
test('picker fits the visual viewport above an overlay keyboard and cleans up listeners',()=>{
 const h=picker();elements(h.draw()).find(n=>n.type==='Sheet').props.onOpenChange(true);const tree=h.draw();
 const panel=elements(tree).find(n=>n.type==='SheetContent');panel.props.ref.current={style:{}};
 const added=[],removed=[];
 const previous=globalThis.window;
 globalThis.window={innerHeight:844,visualViewport:{height:340,offsetTop:20,addEventListener:(...v)=>added.push(v),removeEventListener:(...v)=>removed.push(v)},addEventListener:(...v)=>added.push(v),removeEventListener:(...v)=>removed.push(v)};
 try{const cleanup=h.effects.at(-1)();assert.deepEqual(panel.props.ref.current.style,{height:'324px',bottom:'484px'});assert.equal(added.length,3);cleanup();assert.equal(removed.length,3);}finally{globalThis.window=previous;}
});
// Main Admin-only screens live in the Admin module (Phase 4 portal separation).
const adminModule=read('../components/admin/main-admin-workspace.tsx');
const recoverySource=adminModule.slice(adminModule.indexOf('function RecoveryCenter('),adminModule.indexOf('\nfunction ',adminModule.indexOf('function RecoveryCenter(')+1));
const item=type=>({id:type,entityType:type,entityId:`qa-${type}`,summary:{name:`QA ${type}`},deletedAt:'2026-10-01',expiresAt:'2026-12-30',deletedBy:'QA Admin',restoreStatus:'AVAILABLE',calendarCleanupStatus:'NOT_REQUIRED'});
function recovery(api){
 const state=hooks();let load;
 const render=component(recoverySource,{...primitives(recoverySource),...state,useCallback:fn=>fn,useEffect:fn=>{load=fn;},api,formatMalaysiaDateTime:value=>String(value)},'RecoveryCenter');
 const draw=()=>{state.reset();return render({refreshApp:async()=>{}});};
 draw();load();return{draw};
}
test('Recovery defaults open; independent disclosure controls remain outside View/Restore, with counts and associated regions',async()=>{
 const h=recovery(async()=>({snapshots:[item('CLASS'),item('STUDENT')]}));await flush();
 const buttons=()=>elements(h.draw()).filter(n=>n.type==='button'&&n.props['aria-controls']);
 assert.deepEqual(buttons().map(n=>n.props['aria-expanded']),[true,true]);
 assert.deepEqual(buttons().map(text),['Deleted Classes (1)','Deleted Students (1)']);
 buttons()[0].props.onClick();assert.deepEqual(buttons().map(n=>n.props['aria-expanded']),[false,true]);
 const regions=()=>elements(h.draw()).filter(n=>n.props.role==='region');assert.equal(regions()[0].props.hidden,true);assert.equal(regions()[1].props.hidden,false);
 assert.equal(regions()[0].props.id,buttons()[0].props['aria-controls']);assert.equal(regions()[0].props['aria-labelledby'],buttons()[0].props.id);
 buttons()[1].props.onClick();buttons()[0].props.onClick();assert.deepEqual(buttons().map(n=>n.props['aria-expanded']),[true,false]);
 assert.ok(buttons().every(button=>!elements(button).some(n=>n.type==='Button')));
 elements(h.draw()).find(n=>n.type==='Button'&&text(n).trim()==='View Snapshot').props.onClick();assert.ok(elements(h.draw()).some(n=>n.type==='Dialog'));
});
test('Recovery asynchronous load, empty/error, restore progress and tab switching retain disclosure state and original callbacks',async()=>{
 let finish;const calls=[];
 const h=recovery(async(path,init)=>{calls.push([path,init]);if(init)return new Promise(resolve=>{finish=resolve;});return{snapshots:[item('CLASS')]};});await flush();
 assert.ok(elements(h.draw()).some(n=>n.type==='EmptyState'&&n.props.title==='No Deleted Students'));
 const header=()=>elements(h.draw()).find(n=>n.type==='button'&&text(n)==='Deleted Students (0)');header().props.onClick();
 elements(h.draw()).find(n=>n.type==='Button'&&text(n).trim()==='Restore').props.onClick();assert.ok(elements(h.draw()).some(n=>n.type==='Button'&&n.props.disabled&&text(n).trim()==='Restoring…'));
 assert.equal(JSON.parse(calls.at(-1)[1].body).snapshotId,'CLASS');finish({warnings:['QA warning']});await flush();assert.match(text(h.draw()),/QA warning/);
 const tab=label=>elements(h.draw()).find(n=>n.type==='Button'&&text(n)===label);tab('System Recovery').props.onClick();assert.ok(elements(h.draw()).some(n=>n.type==='SystemRecovery'));tab('Deleted Data').props.onClick();assert.equal(header().props['aria-expanded'],false);
 const failed=recovery(async()=>{throw new Error('QA loading error');});await flush();assert.match(text(failed.draw()),/QA loading error/);assert.equal(elements(failed.draw()).filter(n=>n.type==='button'&&n.props['aria-expanded']).length,2);
});
test('unchanged Recovery API independently denies Teacher and Main Admin Teacher View, while Main Admin reads remain authorized',async()=>{
 let actor={role:'TEACHER',actorRole:'TEACHER'},reads=0;
 const source=read('../app/api/recovery/route.ts').replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
 const get=compile(source,{requireUser:async()=>actor,getDb:()=>({prepare:()=>({all:async()=>{reads++;return{results:[]};}})})},'return GET;');
 for(const user of [{role:'TEACHER',actorRole:'TEACHER'},{role:'TEACHER',actorRole:'MAIN_ADMIN'},{role:'MAIN_ADMIN',actorRole:'TEACHER'}]){actor=user;assert.equal((await get(new Request('https://qa.local/api/recovery'))).status,403);}
 assert.equal(reads,0);actor={role:'MAIN_ADMIN',actorRole:'MAIN_ADMIN'};const response=await get(new Request('https://qa.local/api/recovery'));assert.equal(response.status,200);assert.deepEqual((await response.json()).snapshots,[]);assert.equal(reads,1);
});
