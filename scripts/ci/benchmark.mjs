import {readdirSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const manifest=JSON.parse(readFileSync('scripts/ci/test-shards.json'));
const inventory=readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).map(f=>'tests/'+f).sort();
export function verify(groups, expected) {
  const actual=groups.flat();
  assert.equal(new Set(actual).size,actual.length,'duplicate test file');
  assert.deepEqual([...actual].sort(),[...expected].sort(),'missing or unexpected test file');
}
verify(manifest.shards,inventory);
const mode=process.argv[2];
if(mode==='selftest'){
  verify([['a'],['b']],['a','b']);
  assert.throws(()=>verify([['a'],['a']],['a','b']));
  assert.throws(()=>verify([['a'],[]],['a','b']));
  assert.throws(()=>verify([['a'],['c']],['a','b']));
  console.log('Inventory guard positive/negative checks passed');process.exit(0);
}
if(mode==='verify'){console.log(`Verified ${inventory.length} files exactly once`);process.exit(0);}
if(mode==='aggregate'){
  const results=process.argv.slice(3).map(p=>JSON.parse(readFileSync(p)));
  assert.equal(results.length,3,'baseline and both shards required');
  const baseline=results.find(r=>r.mode==='baseline'),shards=results.filter(r=>r.mode!=='baseline');
  assert.ok(baseline);assert.deepEqual(shards.map(r=>r.mode).sort(),['0','1']);
  for(const r of results){assert.equal(r.exitCode,0,`${r.mode} failed`);assert.equal(r.sha,baseline.sha);assert.deepEqual(r.executed.slice().sort(),r.files.slice().sort(),'missing file completion');}
  verify(shards.map(r=>r.files),inventory);verify([baseline.files],inventory);
  for(const key of ['passed','failed','skipped','cancelled','tests'])assert.equal(shards.reduce((n,r)=>n+r.counts[key],0),baseline.counts[key],`count mismatch: ${key}`);
  const seconds=results.map(r=>({mode:r.mode,seconds:r.seconds,counts:r.counts}));
  console.log(JSON.stringify({results:seconds,shardedElapsed:Math.max(...shards.map(r=>r.seconds)),baselineTestRunnerMinutes:baseline.seconds/60,shardTestRunnerMinutes:shards.reduce((n,r)=>n+r.seconds,0)/60,jobSecondsThroughTests:results.map(r=>({mode:r.mode,seconds:r.jobSecondsThroughTests})),billingNote:'Compare completed GitHub job durations for billable minutes; monetary cost depends on repository plan and runner rate.'},null,2));process.exit(0);
}
assert.ok(['baseline','0','1'].includes(mode),'use verify, baseline, 0, 1 or aggregate');
const files=mode==='baseline'?inventory:manifest.shards[Number(mode)];
const out=process.env.BENCHMARK_OUTPUT??`/tmp/brightpath-benchmark-${mode}`;mkdirSync(out,{recursive:true});
const resources={cpus:os.cpus().length,availableParallelism:os.availableParallelism(),totalMemory:os.totalmem(),freeMemory:os.freemem(),node:process.version,platform:os.platform(),release:os.release()};
console.log(JSON.stringify({mode,files:files.length,resources}));
const start=performance.now();
const child=spawnSync(process.execPath,['--test','--test-reporter=./scripts/ci/benchmark-reporter.mjs',...files],{encoding:'utf8',maxBuffer:128*1024*1024});
writeFileSync(`${out}/events.jsonl`,child.stdout??'');writeFileSync(`${out}/stderr.log`,child.stderr??'');
const events=(child.stdout??'').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
const summaries=events.filter(e=>e.type==='test:summary');
const perFile=summaries.filter(e=>e.data.file).map(e=>({...e.data,file:relative(process.cwd(),resolve(e.data.file))}));
const total=summaries.findLast(e=>!e.data.file)?.data;
assert.ok(total,'missing runner summary');
const result={mode,sha:spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim(),files,executed:perFile.map(e=>e.file),seconds:(performance.now()-start)/1000,jobSecondsThroughTests:process.env.BENCHMARK_JOB_START?Date.now()/1000-Number(process.env.BENCHMARK_JOB_START):null,resources,exitCode:child.status??1,counts:total.counts,perFile};
writeFileSync(`${out}/result.json`,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
assert.deepEqual(result.executed.slice().sort(),files.slice().sort(),'missing/duplicate file summaries');
process.exit(result.exitCode);
