import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {component,hooks,elements,primitives,text} from './support/component-runtime.mjs';
import {zoomImportIdentity} from '../lib/zoom-import.mjs';
import {forwardZoomImportReview} from '../lib/zoom-import-prefill.mjs';
const raw=await readFile(new URL('../components/zoom-import.tsx',import.meta.url),'utf8');
const source=raw.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');

test('Import shows exact verified Class navigation, review-only residue, and independent Create controls',()=>{
  const state=hooks(),opened=[],drafts=[];
  const render=component(source,{...primitives(source),...state,zoomImportIdentity,forwardZoomImportReview},'ZoomImport');
  const draw=()=>{state.reset();return render({notify(){},openClassDetail:id=>opened.push(id),openCreateClass:value=>drafts.push(value)});};
  draw();
  const candidate={providerAccountKey:'ZOOM_ACCOUNT_1',providerAccountLabel:'Zoom Account 1',supported:true,topic:'Same title',weeklyDays:[5],startTime:'19:30',endTime:'21:30',weeklySchedules:[{startDate:'2026-10-30',startTime:'19:30',endTime:'21:30'}],hostId:'host'};
  state.values[2]={accounts:[],meetings:[{...candidate,meetingId:'8817',disposition:'REVIEW_REQUIRED',classId:null},{...candidate,meetingId:'5375',disposition:'LINKED',classId:'valid-class',className:'Verified Class'},{...candidate,meetingId:'9999',disposition:'UNLINKED'}]};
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
