import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../lib/timetable-png-export.ts',import.meta.url),'utf8');

function fixture({encodeFailure=false,captureFailure=false,saveFailure=false}={}){
 const removed=[],draws=[],downloads=[],revoked=[],timers=[],diagnostics=[],captures=[];
 const node=()=>({dataset:{},style:{},classList:{remove(){},contains(){return false;}},setAttribute(){},append(){},remove(){removed.push(this);},querySelectorAll(){return [];},getBoundingClientRect(){return {width:1800,height:700};},scrollHeight:700});
 const clone=node(),original={...node(),offsetWidth:700,scrollWidth:1800,offsetHeight:300,childElementCount:1,cloneNode:()=>clone};
 const captured={width:3600,height:1400};
 const context={fillRect(){},fillText(){},drawImage(...args){draws.push(args);}};
 const output={width:0,height:0,getContext:()=>context,toBlob(callback,type){assert.equal(type,'image/png');callback(encodeFailure?null:new Blob(['png'],{type}));}};
 const document={fonts:{ready:Promise.resolve()},body:{appendChild(){}},createElement(tag){if(tag==='canvas')return output;if(tag==='a')return {click(){if(saveFailure)throw new Error('save failed');downloads.push({filename:this.download,url:this.href,width:output.width,height:output.height});},remove(){removed.push(this);}};return node();}};
 const computed={style:()=>({display:'block',visibility:'visible'})};
 const dependencies={document,getComputedStyle:element=>computed.style(element),requestAnimationFrame:fn=>fn(),toCanvas:async(element,options)=>{captures.push({element,options});if(captureFailure)throw new Error('capture failed');return captured;},URL:{createObjectURL:blob=>{assert.equal(blob.type,'image/png');return 'blob:png';},revokeObjectURL:url=>revoked.push(url)},window:{setTimeout:fn=>timers.push(fn)}};
 const js=ts.transpileModule(source.replace(/^import .*;\n/gm,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};new Function('exports',...Object.keys(dependencies),js)(exports,...Object.values(dependencies));
 return {...exports,computed,original,clone,captured,output,draws,removed,downloads,revoked,timers,diagnostics,captures,run:()=>exports.exportTimetablePng({source:original,weekStart:'2026-10-05',onDiagnostic:d=>diagnostics.push(d)})};
}

test('PNG keeps the entire full-resolution grid in one lossless download and releases temporary resources',async()=>{
 const h=fixture();await h.run();
 assert.equal(h.captures.length,1);assert.equal(h.captures[0].element,h.clone);
 assert.deepEqual(h.captures[0].options,{backgroundColor:'#ffffff',cacheBust:true,height:700,pixelRatio:2,width:1800});
 assert.deepEqual(h.draws,[[h.captured,40,192]],'copy whole canvas without page slices or scaling');
 assert.deepEqual(h.downloads,[{filename:'brightpath-timetable-2026-10-05.png',url:'blob:png',width:3680,height:1632}]);
 assert.equal(h.output.width,0);assert.equal(h.captured.width,0);assert.equal(h.removed.length,2);
 assert.deepEqual(h.diagnostics.filter(d=>!d.ok),[]);
 h.timers.forEach(fn=>fn());assert.deepEqual(h.revoked,['blob:png']);
});
for(const failure of ['encodeFailure','captureFailure','saveFailure'])test(`PNG ${failure} surfaces the correct stage and removes its temporary clone`,async()=>{
 const h=fixture({[failure]:true});
 await assert.rejects(h.run(),error=>error instanceof h.TimetablePngExportError&&error.stage===({encodeFailure:'toBlob',captureFailure:'toCanvas',saveFailure:'save'}[failure]));
 assert.ok(h.removed.length>=1);assert.equal(h.downloads.length,0);
 if(failure!=='captureFailure'){assert.equal(h.output.height,0);assert.equal(h.captured.height,0);}
 h.timers.forEach(fn=>fn());if(failure==='saveFailure')assert.deepEqual(h.revoked,['blob:png']);
});

test('row spacing leaves slack so a rounded badge cannot wrap over the lesson name',async()=>{
 const h=fixture(),spacer=used=>({used,style:{}}),rows=[spacer('84.53px'),spacer('1.2px'),spacer('auto')];
 h.clone.querySelectorAll=selector=>selector==='.mr-auto'?rows:[];
 h.computed.style=element=>({display:'block',visibility:'visible',marginRight:element.used});
 await h.run();
 assert.deepEqual(rows.map(row=>row.style.marginRight),['82px','0px','0px']);
});
