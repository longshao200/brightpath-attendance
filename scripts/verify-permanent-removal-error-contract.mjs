// Local actual Home ApiError and real rollback; no remote operations.
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL,fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {studentFixture} from '../tests/support/student-removal-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
const root=process.env.QA_SOURCE_ROOT??fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/permanent-error-contract`,baseline=process.env.QA_EXPECT_BASELINE==='1';
const client=await import(pathToFileURL(`${root}/lib/student-bulk-client.mjs`));const page=await readFile(`${root}/app/page.tsx`,'utf8');const ApiError=compile(page.slice(page.indexOf('class ApiError'),page.indexOf('async function api(')),{},'return ApiError;');const results=[];
for(const pg of [false,true]){
 const cleanups=[],h=await studentFixture({after:fn=>cleanups.push(fn)},pg);try{
  const ids=await h.seed(25,true),run=client.newStudentBulkRun('qa-admin','students:active','permanent',ids);h.fail('INSERT INTO recovery_snapshots');let writes=0,checks=0;
  const start=performance.now();const outcome=await client.runStudentBulk(async(path,init)=>{
   const payload=JSON.parse(init.body);if(payload.action==='student_removal_status'){checks++;throw new ApiError('SYNTHETIC temporary status outage',{code:'TEST_STATUS_503'},503);}writes++;const r=await h.call(payload);if(r.status>=400)throw new ApiError(r.body.error,r.body,r.status);return r.body;
  },run);
  const counts=Object.fromEntries(['SUCCEEDED','FAILED','UNCONFIRMED'].map(status=>[status,outcome.results.filter(r=>r.status===status).length]));assert.equal(counts[baseline?'UNCONFIRMED':'FAILED'],25);assert.equal(writes,1);assert.equal(checks,baseline?4:0);
  const originals=(await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,snapshots=(await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,audits=(await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='STUDENT_PERMANENT_REMOVE'")).results[0].n;assert.equal(originals,26);assert.equal(snapshots,0);assert.equal(audits,0);
  results.push({engine:pg?'PGlite':'SQLite',baseline,counts,writes,checks,elapsed_ms:Math.round(performance.now()-start),originals,snapshots,audits});
 }finally{for(const fn of cleanups.reverse())await fn();}
}
await mkdir(out,{recursive:true});await writeFile(`${out}/error-contract.json`,JSON.stringify({environment:'ISOLATED LOCAL actual Home ApiError + actual SQL rollback, synthetic status outage; NOT a staging root cause',results},null,2));console.log(JSON.stringify(results));
