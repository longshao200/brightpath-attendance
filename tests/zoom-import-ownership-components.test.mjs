import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {component,hooks,elements,primitives,text} from './support/component-runtime.mjs';
import * as zoomAccounts from '../lib/zoom-provider-accounts.mjs';
import {zoomImportIdentity} from '../lib/zoom-import.mjs';
import {forwardZoomImportReview} from '../lib/zoom-import-prefill.mjs';
const raw=await readFile(new URL('../components/zoom-import.tsx',import.meta.url),'utf8');
const source=raw.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

test('Import shows exact verified Class navigation, review-only residue, and independent Create controls',()=>{
  const state=hooks(),opened=[],drafts=[];
  const render=component(source,{...primitives(source),...state,...zoomAccounts,zoomImportIdentity,forwardZoomImportReview},'ZoomImport');
  const draw=()=>{state.reset();return render({notify(){},openClassDetail:id=>opened.push(id),openCreateClass:value=>drafts.push(value)});};
  draw();
  const candidate={providerAccountKey:'ZOOM_ACCOUNT_1',providerAccountLabel:'Zoom Account 1',supported:true,topic:'Same title',weeklyDays:[5],startTime:'19:30',endTime:'21:30',weeklySchedules:[{startDate:'2026-10-30',startTime:'19:30',endTime:'21:30'}],hostId:'host'};
  state.values[2]=Object.fromEntries(zoomAccounts.ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({key})=>[key,{status:'LOADED'}]));
  state.values[1]=[{...candidate,meetingId:'8817',disposition:'REVIEW_REQUIRED',classId:null},{...candidate,meetingId:'5375',disposition:'LINKED',classId:'valid-class',className:'Verified Class'},{...candidate,meetingId:'9999',disposition:'UNLINKED'}];
  const tree=draw(),articles=elements(tree).filter(node=>node.type==='article');
  const residue=articles.find(node=>text(node).includes('8817'));
  assert.match(text(residue),/Meeting mapping needs review/);
  assert.doesNotMatch(text(residue),/Already used by BrightPath|Open Class Detail/);
  assert.equal(elements(residue).filter(node=>node.type==='input'||node.type==='Button'||typeof node.type==='function').length,0);
  const valid=articles.find(node=>text(node).includes('5375'));
  elements(valid).find(node=>node.type==='Button'&&text(node)==='Open Class Detail').props.onClick();
  assert.deepEqual(opened,['valid-class']);
  const fresh=articles.find(node=>text(node).includes('9999'));
  assert.equal(elements(fresh).filter(node=>node.type==='input').length,1);
  elements(fresh).find(node=>node.type?.name==='ZoomImportCreateClassButton').props.onClick();
  assert.equal(drafts.length,1);assert.equal(drafts[0][0].importSource.meetingId,'9999');
});

test('Import renders each Zoom account as soon as its own request settles; a late stale reply is dropped',async()=>{
  const keys=zoomAccounts.ZOOM_SELECTABLE_PROVIDER_ACCOUNTS.map(({key})=>key);
  assert.ok(keys.length>=2);
  const [fast,slow]=keys,pending=[],notices=[],realFetch=globalThis.fetch;
  globalThis.fetch=url=>new Promise(resolve=>pending.push({account:new URL(url,'https://x').searchParams.get('account'),resolve}));
  try{
    const state=hooks();
    const render=component(source,{...primitives(source),...state,...zoomAccounts,zoomImportIdentity,forwardZoomImportReview},'ZoomImport');
    const draw=()=>{state.reset();return render({notify:(message,kind)=>notices.push([message,kind]),openCreateClass(){}});};
    elements(draw()).find(node=>node.type==='Button'&&text(node).includes('Import from Zoom')).props.onClick();
    assert.deepEqual(pending.map(row=>row.account).sort(),[...keys].sort(),'one request per selectable account');
    const reply=(row,body,ok=true)=>row.resolve({ok,json:async()=>body});
    const meeting=key=>({providerAccountKey:key,providerAccountLabel:key,supported:true,oneTime:true,startDate:'2026-12-22',startTime:'11:30',endTime:'13:30',topic:`Topic ${key}`,meetingId:`77${keys.indexOf(key)}`,hostId:'h',disposition:'UNLINKED'});
    reply(pending.find(row=>row.account===fast),{meetings:[meeting(fast)],accounts:[{providerAccountKey:fast,status:'LOADED'}]});
    await new Promise(resolve=>setTimeout(resolve,0));
    let tree=draw();
    const section=key=>elements(tree).find(node=>node.type==='section'&&node.props['aria-label']===zoomAccounts.zoomProviderAccountLabel(key));
    assert.match(text(section(fast)),new RegExp(`Topic ${fast}`));
    assert.match(text(section(slow)),/Reading Zoom meetings/,'slower account still loading');
    assert.doesNotMatch(text(tree),/No upcoming Zoom meetings were found/);
    const staleSlow=pending.find(row=>row.account===slow);
    elements(tree).find(node=>node.type==='Button'&&text(node).includes('Import from Zoom')).props.onClick();
    reply(staleSlow,{meetings:[meeting(slow)],accounts:[{providerAccountKey:slow,status:'LOADED'}]});
    await new Promise(resolve=>setTimeout(resolve,0));
    tree=draw();
    assert.doesNotMatch(text(tree),new RegExp(`Topic ${slow}`),'reply from the earlier load is ignored');
    const fresh=pending.filter(row=>row.account===slow).at(-1);
    reply(fresh,{error:'Zoom could not load meetings.'},false);
    await new Promise(resolve=>setTimeout(resolve,0));
    tree=draw();
    assert.match(text(section(slow)),/Zoom could not load meetings\./);
    assert.ok(elements(section(slow)).some(node=>node.type==='Button'&&text(node)==='Retry'));
    assert.ok(notices.some(([,kind])=>kind==='error'));
  }finally{globalThis.fetch=realFetch;}
});
