import assert from 'node:assert/strict';import test from 'node:test';import {readFileSync} from 'node:fs';import ts from 'typescript';import {createRequire}from'node:module';import{hooks,elements,text}from'./support/component-runtime.mjs';
const require=createRequire(import.meta.url),source=readFileSync(new URL('../components/export-file-button.tsx',import.meta.url),'utf8');
function load(state,deps={}){const output=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};new Function('require','exports',...Object.keys(deps),output)(name=>name==='react'?state:require(name),exports,...Object.values(deps));return exports;}
test('common PDF/Excel buttons lock repeated clicks, independently load, expose error/retry, focus/44px, and name exact target',async()=>{
 const a=hooks(),b=hooks(),PDF=load(a).ExportFileButton,Excel=load(b).ExportFileButton;let calls=0,reject;const pending=new Promise((_,r)=>reject=r);
 const draw=()=>{a.reset();return PDF({target:'数学 Class',onExport:async()=>{calls++;if(calls===1)await pending;}});};
 const button=tree=>elements(tree).find(el=>el.type==='button');const first=button(draw());assert.equal(first.props['aria-label'],'Export PDF · 数学 Class');assert.equal(first.props.title,first.props['aria-label']);assert.match(first.props.className,/min-h-11 min-w-11/);assert.match(first.props.className,/focus-visible:outline/);
 first.props.onClick();first.props.onClick();assert.equal(calls,1);assert.equal(button(draw()).props.disabled,true);b.reset();assert.equal(button(Excel({format:'excel',onExport:async()=>{}})).props.disabled,false);
 reject(new Error('Download failed'));await pending.catch(()=>{});await new Promise(resolve=>setImmediate(resolve));assert.match(text(draw()),/Download failed/);assert.equal(button(draw()).props.disabled,false);button(draw()).props.onClick();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);assert.ok(!text(draw()).includes('Download failed'));
});
test('download fixes request URL before async response, validates MIME and preserves original filename/navigation',async()=>{
 const requested=[],downloads=[],revoked=[];let resolve;const response=new Promise(r=>resolve=r);const deps={fetch:url=>{requested.push(url);return response;},URL:{createObjectURL:()=> 'blob:report',revokeObjectURL:url=>revoked.push(url)},document:{createElement:()=>({click(){downloads.push(this.download);},remove(){}}),body:{appendChild(){}}},window:{setTimeout:fn=>fn()}};
 const {downloadReport}=load(hooks(),deps);let selected='class-A';const pending=downloadReport(`/api/reports/pdf?id=${selected}&month=2026-10`,'pdf');selected='class-B';resolve(new Response(new Blob(['%PDF-report'],{type:'application/pdf'}),{headers:{'content-disposition':'attachment; filename="original-rule.pdf"'}}));await pending;assert.match(requested[0],/class-A/);assert.deepEqual(downloads,['original-rule.pdf']);assert.deepEqual(revoked,['blob:report']);
 const invalid=load(hooks(),{...deps,fetch:async()=>new Response(new Blob(['bad'],{type:'text/plain'}))}).downloadReport;await assert.rejects(invalid('/api/reports/pdf?id=A','pdf'),/invalid or empty/);
 const denied=load(hooks(),{...deps,fetch:async()=>Response.json({error:'Access denied'},{status:403})}).downloadReport;await assert.rejects(denied('/api/reports/excel?id=A','excel'),/Access denied/);
});
test('PNG button names the image format and retains the shared download lock without changing PDF/Excel labels',async()=>{
 const state=hooks(),Button=load(state).ExportFileButton,button=tree=>elements(tree).find(e=>e.type==='button');let calls=0,finish;const pending=new Promise(r=>finish=r);
 const draw=()=>{state.reset();return Button({format:'png',onExport:async()=>{calls++;await pending;}});};
 const png=button(draw());assert.equal(png.props.title,'Export PNG');assert.equal(png.props['aria-label'],'Export PNG');
 png.props.onClick();png.props.onClick();assert.equal(calls,1);assert.equal(button(draw()).props.disabled,true);
 finish();await new Promise(r=>setImmediate(r));assert.equal(button(draw()).props.disabled,false);
 for(const [format,label] of [['pdf','Export PDF'],['excel','Export Excel']]){const h=hooks();h.reset();assert.equal(button(load(h).ExportFileButton({format,onExport:async()=>{}})).props['aria-label'],label);}
});
