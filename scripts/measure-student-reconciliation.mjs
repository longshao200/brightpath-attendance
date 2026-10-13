// Real local SQL and handlers; lost response is injected after COMMIT. No live databases/providers.
import {studentFixture} from '../tests/support/student-removal-runtime.mjs';
import {newStudentBulkRun,runStudentBulk} from '../lib/student-bulk-client.mjs';
import {writeFile} from 'node:fs/promises';
const rows=[];
for(const postgres of [false,true])for(const n of [1,5,25,63])for(const mode of ['enrol','remove','archive','permanent']){
 const cleanup=[],h=await studentFixture({after:fn=>cleanup.push(fn)},postgres),ids=await h.seed(n,mode!=='enrol');let mutations=0,checks=0,lost=false;const baseline=h.stats(),start=performance.now();
 const outcome=await runStudentBulk(async(path,init)=>{
  const body=JSON.parse(init.body);const mutation=['bulk_students','bulk_permanent_remove_students'].includes(body.action);if(mutation)mutations++;else checks++;
  const response=await h.call(body);if(response.status>=400)throw Object.assign(new Error(response.body.error),{status:response.status,body:response.body});
  if(mutation&&!lost){lost=true;throw new Error('Local QA lost committed response');}return response.body;
 },newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'));
 rows.push({engine:postgres?'PGlite':'SQLite',n,mode,complete:outcome.complete,processing_and_verification_ms:+(performance.now()-start).toFixed(2),mutation_requests:mutations,reconciliation_requests:checks,statements:h.stats().prepared_statements-baseline.prepared_statements,batches:h.stats().transaction_batches-baseline.transaction_batches});
 if(!outcome.complete)throw new Error(JSON.stringify(outcome.results));for(const fn of cleanup.reverse())await fn();
}
await writeFile(process.argv[2],JSON.stringify({environment:'Same host, Node 24.19, synthetic SQLite/PGlite; one independent sample per lost-response case, seed/compile excluded. No network delay. Reversible client recovery includes its existing 100ms first verification backoff. Not staging.',rows},null,2));console.log(JSON.stringify(rows));
