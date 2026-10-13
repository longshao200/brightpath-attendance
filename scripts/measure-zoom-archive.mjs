// Exact before/after archive cleanup helper, synthetic provider state only.
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/qr-zoom/archive-timing`;
const before=await import(pathToFileURL(process.env.QA_ARCHIVE_BASELINE??`${root}/work/qr-zoom/archive-before.mjs`));
const after=await import('../lib/zoom-class-lifecycle.mjs');
await mkdir(out,{recursive:true});const samples=[];
const pause=ms=>new Promise(r=>setTimeout(r,ms));
for(const [label,module]of [['before',before],['after',after]])for(const n of [1,5,25,63])for(let trial=0;trial<3;trial++){
 let meeting={type:8,occurrences:[{occurrence_id:'synthetic-history',start_time:'2000-01-01T02:00:00Z'},...Array.from({length:n},(_,i)=>({occurrence_id:`synthetic-future-${i}`,start_time:`2099-10-${String(1+i%28).padStart(2,'0')}T02:00:00Z`}))]},requests=0,active=0,peak=0;
 const latency_ms=10,start=performance.now();
 await module.removeFutureZoomOccurrences({getMeeting:async()=>{requests++;await pause(latency_ms);return structuredClone(meeting);},deleteOccurrence:async id=>{requests++;peak=Math.max(peak,++active);try{await pause(latency_ms);meeting.occurrences=meeting.occurrences.filter(row=>row.occurrence_id!==id);}finally{active--;}}});
 const elapsed_ms=+(performance.now()-start).toFixed(2);assert.equal(meeting.occurrences.length,1);assert.equal(meeting.occurrences[0].occurrence_id,'synthetic-history');assert.equal(requests,n+2);assert.ok(peak<=(label==='before'?1:4));samples.push({label,n,trial,latency_ms,elapsed_ms,requests,peak});
}
const summary=[];for(const n of [1,5,25,63]){const row={n};for(const label of ['before','after']){const selected=samples.filter(s=>s.n===n&&s.label===label).sort((a,b)=>a.elapsed_ms-b.elapsed_ms);row[label]={median_ms:selected[1].elapsed_ms,requests:selected[1].requests,max_concurrency:Math.max(...selected.map(s=>s.peak))};}summary.push(row);}
await writeFile(`${out}/timing.json`,JSON.stringify({environment:'LOCAL Node24, exact source helper, synthetic provider, 10ms per mocked GET/DELETE; not actual Zoom/Worker/Staging performance',samples,summary},null,2));console.log(JSON.stringify(summary));
