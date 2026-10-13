import {studentFixture,operation} from '../tests/support/student-removal-runtime.mjs';
import {writeFile} from 'node:fs/promises';
const afterMode=process.argv.includes('--after'),rows=[];
const option=name=>process.argv.find(v=>v.startsWith(`--${name}=`))?.split('=')[1];
const latency=Number(option('latency-ms')??0),onlyEngine=option('engine'),onlySize=Number(option('size')??0);
if(!Number.isFinite(latency)||latency<0||latency>1000)throw new Error('latency-ms must be 0–1000');
const client=afterMode?await import('../lib/student-bulk-client.mjs'):null;
for(const pg of [false,true].filter(pg=>!onlyEngine||(pg?'PGlite':'SQLite')===onlyEngine))for(const n of [1,5,25,63].filter(n=>!onlySize||n===onlySize))for(const mode of ['enrol','remove','archive','permanent'])for(let trial=0;trial<3;trial++){
 const cleanup=[],h=await studentFixture({after:fn=>cleanup.push(fn)},pg),ids=await h.seed(n,mode!=='enrol');
 if(latency){
  const prepare=h.db.prepare.bind(h.db);
  h.db.prepare=sql=>{const q=prepare(sql);for(const method of ['first','all','run']){const original=q[method].bind(q);q[method]=async(...args)=>{await new Promise(resolve=>setTimeout(resolve,latency));return original(...args);};}return q;};
 }
 const before=h.stats(),start=performance.now();let status;let mutationRequests=0,reconciliationRequests=0;
 if(afterMode){const result=await client.runStudentBulk(async(path,init)=>{const payload=JSON.parse(init.body);if(["student_bulk_status","student_removal_status"].includes(payload.action))reconciliationRequests++;else mutationRequests++;const r=await h.call(payload);if(r.status>=400)throw Object.assign(new Error(r.body.error),{status:r.status,body:r.body});return r.body;},client.newStudentBulkRun('qa-admin','qa',mode,ids,'qa-class'));status=result.complete?200:500;}
 else {mutationRequests++;const r=mode==='permanent'?await h.remove(ids,operation(1)):await h.call({action:'bulk_students',mode,classId:'qa-class',studentIds:ids});status=r.status;}
 const processingMs=+(performance.now()-start).toFixed(2),stats=h.stats();
 const refreshStart=performance.now();await h.get();const refreshMs=+(performance.now()-refreshStart).toFixed(2);
 rows.push({engine:pg?'PGlite':'SQLite',n,mode,trial,processing_ms:processingMs,authoritative_refresh_ms:refreshMs,status,mutation_requests:mutationRequests,reconciliation_requests:reconciliationRequests,statements:stats.prepared_statements-before.prepared_statements,batches:stats.transaction_batches-before.transaction_batches});
 for(const fn of cleanup.reverse())await fn();
}
await writeFile(process.argv[2],JSON.stringify({injected_query_delay_ms:latency,environment:'Node 24.19, migrated in-memory SQLite and PGlite on same host. Three independent samples per case; seed/compile excluded; real SQL, No simulated query/network delay unless injected_query_delay_ms is nonzero; that is a controlled model, not a measured network. After includes client batching/yield; refresh measured separately. Not staging.',rows},null,2));console.log(JSON.stringify(rows));
