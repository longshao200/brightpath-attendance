// Reproduce the manifest using the complete control run's measured file durations.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const baseline=JSON.parse(readFileSync(process.argv[2]));
const inventory=readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).map(f=>'tests/'+f).sort();
assert.equal(baseline.exitCode,0);assert.equal(baseline.mode,'baseline');
assert.ok(Array.isArray(baseline.skips),'Control result must include exact skipped test identities');
const timings=baseline.perFile.map(f=>({file:f.file,ms:f.duration_ms}));
assert.deepEqual(timings.map(t=>t.file).sort(),inventory);
assert.ok(timings.every(t=>Number.isFinite(t.ms)&&t.ms>=0));
const shards=[[],[]],estimatedMs=[0,0];
for(const {file,ms} of timings.sort((a,b)=>b.ms-a.ms||a.file.localeCompare(b.file,'en'))){
 const i=estimatedMs[0]<=estimatedMs[1]?0:1;shards[i].push(file);estimatedMs[i]+=ms;
}
shards.forEach(s=>s.sort());
writeFileSync('scripts/ci/test-shards.json',JSON.stringify({sourceSha:baseline.sha,measurement:'Node test:summary duration_ms, complete local control run',estimatedMs,timingsMs:Object.fromEntries(timings.map(t=>[t.file,t.ms])),shards},null,2)+'\n');
const keys=['tests','passed','failed','skipped','cancelled','todo'];
writeFileSync('scripts/ci/test-expectations.json',JSON.stringify({sourceSha:baseline.sha,files:Object.fromEntries(baseline.perFile.map(f=>[f.file,Object.fromEntries(keys.map(k=>[k,f.counts[k]]))])),skips:baseline.skips},null,2)+'\n');
console.log({files:shards.map(s=>s.length),estimatedMs});
