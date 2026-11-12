import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
const page=await readFile(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8'),detail=page.slice(page.indexOf('function ClassDetail(')),start=detail.indexOf('  useEffect('),effect=detail.slice(start,detail.indexOf('  const students',start));
async function run({platform='ZOOM',slots=0,failed=true,removed=false,role='MAIN_ADMIN',reject=false}={}){
 const calls=[],states=[];let dependencies;
 compile(effect,{classRow:{platform_type:platform},slotProviderInfo:Array.from({length:slots}),zoomSyncFailed:failed,removed,data:{user:{role}},useEffect(fn,values){dependencies=values;fn();},api:path=>{calls.push(path);return reject?Promise.reject(new Error('Synthetic provider read failure')):Promise.resolve({hosts:[{id:'qa-host',name:'QA Host'}]});},setRetryZoomHosts:rows=>states.push(rows)});
 await new Promise(resolve=>setImmediate(resolve));return{calls,states,dependencies};
}
for(const options of [{platform:'OTHER'},{platform:'ZOOM',slots:1},{platform:'OTHER',slots:1},{removed:true},{failed:false},{role:'TEACHER'}])test(`Class Detail avoids unused host options: ${JSON.stringify(options)}`,async()=>{
 const result=await run(options);assert.deepEqual(result.calls,[]);assert.deepEqual(result.states,[]);
});
test('visible legacy Zoom selector still reads confirmed host options; provider failure retains the existing empty fallback',async()=>{
 const success=await run();assert.deepEqual(success.calls,['/api/zoom-hosts']);assert.equal(success.states[0][0].id,'qa-host');const failure=await run({reject:true});assert.deepEqual(failure.calls,['/api/zoom-hosts']);assert.deepEqual(failure.states,[[]]);
});
test('host-selector scope participates in effect dependencies as saved platform/slot count changes',async()=>{
 const legacy=await run(),v2=await run({slots:1}),other=await run({platform:'OTHER'});assert.ok(legacy.dependencies.includes('ZOOM'));assert.ok(v2.dependencies.includes(1));assert.notDeepEqual(legacy.dependencies,v2.dependencies);assert.notDeepEqual(legacy.dependencies,other.dependencies);
});
