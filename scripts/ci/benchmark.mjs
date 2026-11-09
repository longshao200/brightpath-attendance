import {readdirSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const manifest=JSON.parse(readFileSync('scripts/ci/test-shards.json'));
const inventory=readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).map(f=>'tests/'+f).sort();
import {verify, validateResult, validateShards} from './validation-contract.mjs';
const expectations=JSON.parse(readFileSync('scripts/ci/test-expectations.json'));
const sha=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
const mode=process.argv[2];
// The opt-in local control permits regeneration after inventory changes.
if(mode!=='baseline'){
  verify(manifest.shards,inventory);
  verify([Object.keys(expectations.files)],inventory);
}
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
  validateShards(results,manifest,expectations,inventory,sha);
  console.log(JSON.stringify({sourceSha:sha,files:inventory.length,results:results.map(r=>({mode:r.mode,seconds:r.seconds,counts:r.counts})),shardedElapsed:Math.max(...results.map(r=>r.seconds)),testRunnerMinutes:results.reduce((n,r)=>n+r.seconds,0)/60},null,2));
  process.exit(0);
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
const result={mode,sha,files,executed:perFile.map(e=>e.file),seconds:(performance.now()-start)/1000,jobSecondsThroughTests:process.env.BENCHMARK_JOB_START?Date.now()/1000-Number(process.env.BENCHMARK_JOB_START):null,resources,exitCode:child.status??1,counts:total.counts,perFile,skips:events.filter(e=>e.type==='test:pass'&&e.data.skip).map(e=>({file:relative(process.cwd(),resolve(e.data.file)),name:e.data.name}))};
writeFileSync(`${out}/result.json`,JSON.stringify(result,null,2));console.log(JSON.stringify({...result,files:files.length,executed:result.executed.length,perFile:undefined},null,2));
if(mode!=='baseline')validateResult(result,files,expectations,sha);
assert.deepEqual(result.executed.slice().sort(),files.slice().sort(),'missing/duplicate file summaries');
process.exit(result.exitCode);
