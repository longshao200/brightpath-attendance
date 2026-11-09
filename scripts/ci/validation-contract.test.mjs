import test from 'node:test';
import assert from 'node:assert/strict';
import {verify, validateShards} from './validation-contract.mjs';
const counts={tests:1,passed:1,failed:0,skipped:0,cancelled:0,todo:0};
function fixture() {
  const inventory=['tests/a.test.mjs','tests/b.test.mjs'];
  const manifest={shards:inventory.map(f=>[f])};
  const expectations={files:Object.fromEntries(inventory.map(f=>[f,{...counts}])),skips:[]};
  const results=inventory.map((f,i)=>({mode:String(i),sha:'source',exitCode:0,files:[f],executed:[f],perFile:[{file:f,counts:{...counts}}],counts:{...counts},skips:[]}));
  return {inventory,manifest,expectations,results};
}
const validate=f=>validateShards(f.results,f.manifest,f.expectations,f.inventory,'source');
test('complete isolated shards pass without a third full suite',()=>validate(fixture()));
for(const [name,mutate] of [
  ['new PR307 file',f=>f.inventory.push('tests/qr-page-revalidation.test.mjs')],
  ['duplicate file',f=>f.manifest.shards[1].push(f.inventory[0])],
  ['missing result',f=>f.results.pop()],
  ['duplicate shard',f=>f.results[1].mode='0'],
  ['wrong SHA',f=>f.results[0].sha='stale'],
  ['failed process',f=>f.results[0].exitCode=1],
  ['missing completion',f=>f.results[0].executed=[]],
  ['duplicate completion',f=>f.results[0].executed.push(f.inventory[0])],
  ['missing per-file evidence',f=>f.results[0].perFile=[]],
  ['new test silently omitted',f=>f.results[0].perFile[0].counts.tests=0],
  ['unexpected skip',f=>f.results[0].perFile[0].counts.skipped=1],
  ['inconsistent summary',f=>f.results[0].counts.tests=2],
  ['unexpected skip identity',f=>f.results[0].skips=[{file:f.inventory[0],name:'unapproved'}]],
]) test(`reject ${name}`,()=>{const f=fixture();mutate(f);assert.throws(()=>validate(f));});
test('known platform skip is allowed, but replacing its identity is rejected',()=>{
 const f=fixture(),r=f.results[0],name={file:f.inventory[0],name:'Windows-only helper'};
 for(const c of [r.counts,r.perFile[0].counts,f.expectations.files[f.inventory[0]]]){c.passed=0;c.skipped=1;}
 r.skips=[name];f.expectations.skips=[name];validate(f);
 r.skips=[{...name,name:'different test'}];assert.throws(()=>validate(f));
});
test('inventory detects removal and fails with regeneration guidance',()=>assert.throws(()=>verify([['a']],['a','b']),/regenerate/));
