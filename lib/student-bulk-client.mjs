import { resolveStudentRemoval, STUDENT_REMOVAL_PENDING_KEY } from './student-bulk-removal-client.mjs';
export const STUDENT_BULK_PENDING_KEY = 'brightpath:student-bulk-operation-v2';
export const STUDENT_REMOVAL_DIAGNOSIS_KEY = 'brightpath:student-removal-diagnosis-v1';
let inFlight = false;
const backgroundChecks = new Map();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const runIdentity=run=>run.runId??run.batches.map(batch=>batch.operationId).join(':');
const diagnosisKey=run=>`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:${run.accountId}:${runIdentity(run)}`;
const diagnosisIndex=accountId=>`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:index:${accountId}`;
const unresolvedBatch=batch=>['running','unconfirmed'].includes(batch.state);
export const studentBulkVerificationBlocked=run=>Boolean(run?.mode==='permanent'&&run.batches.some(unresolvedBatch)&&run.batches.filter(unresolvedBatch).every(batch=>batch.verificationBlocked));
function saveDiagnosis(storage,run){
  if(!storage)throw new Error('Historical verification could not be saved. No new operation was started.');
  const key=diagnosisKey(run);
  const keys=JSON.parse(storage.getItem(diagnosisIndex(run.accountId))||'[]');
  storage.setItem(key,JSON.stringify(run));
  storage.setItem(diagnosisIndex(run.accountId),JSON.stringify([...new Set([...keys,key])]));
}
export function savedStudentBulkHistory(storage,accountId,scope){
  const keys=JSON.parse(storage.getItem(diagnosisIndex(accountId))||'[]');
  return keys.map(key=>JSON.parse(storage.getItem(key)||'null')).filter(run=>run?.accountId===accountId&&(!scope||run.scope===scope));
}
export function savedPermanentRemovalRuns(storage,accountId){
  const raws=[storage.getItem(`${STUDENT_BULK_PENDING_KEY}:${accountId}`),storage.getItem(STUDENT_BULK_PENDING_KEY)].filter(Boolean).map(raw=>JSON.parse(raw));
  const legacy=JSON.parse(storage.getItem(STUDENT_REMOVAL_PENDING_KEY)||'null');
  if(legacy?.accountId===accountId&&Array.isArray(legacy.studentIds))raws.push({accountId,scope:'students:active',mode:'permanent',classId:'',total:legacy.studentIds.length,legacyJournal:legacy,batches:[{operationId:legacy.operationId,studentIds:legacy.studentIds,state:'unconfirmed',results:[]}]});
  return [...new Map([...raws,...savedStudentBulkHistory(storage,accountId)].filter(run=>run?.accountId===accountId&&run.mode==='permanent').map(run=>[runIdentity(run),run])).values()];
}
export function assertStudentRemovalUnreserved(storage,accountId,studentIds){
  const wanted=new Set(studentIds.map(String));
  if(savedPermanentRemovalRuns(storage,accountId).some(run=>run.batches.filter(unresolvedBatch).some(batch=>batch.studentIds.some(id=>wanted.has(id)))))throw new Error('These Students belong to an unconfirmed historical Permanent Remove. Check its original result; no new deletion was submitted.');
}
export function savedStudentBulkRun(storage, accountId, scope) {
  const raw=storage.getItem(`${STUDENT_BULK_PENDING_KEY}:${accountId}`)||storage.getItem(STUDENT_BULK_PENDING_KEY);
  if(raw){const run=JSON.parse(raw);if(run.accountId===accountId&&run.scope===scope)return savedStudentBulkHistory(storage,accountId,scope).find(item=>runIdentity(item)===runIdentity(run))??run;}
  const old=JSON.parse(storage.getItem(STUDENT_REMOVAL_PENDING_KEY)||'null');
  if(old?.accountId===accountId&&scope==='students:active'&&Array.isArray(old.studentIds))return {accountId,scope,mode:'permanent',classId:'',total:old.studentIds.length,legacyJournal:old,batches:[{operationId:old.operationId,studentIds:old.studentIds,state:'unconfirmed',results:[]}]};
  const diagnosticKey=storage.getItem(`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:latest:${accountId}`);
  const diagnostic=diagnosticKey?JSON.parse(storage.getItem(diagnosticKey)||'null'):null;
  if(diagnostic?.accountId===accountId&&diagnostic.scope===scope&&diagnostic.batches?.some(batch=>batch.state==='superseded'))return diagnostic;
  return null;
}
export function savedPermanentRemovalRun(storage, accountId) {
  return savedPermanentRemovalRuns(storage,accountId).find(run=>run.batches.some(b=>['pending','running','unconfirmed'].includes(b.state))&&!studentBulkVerificationBlocked(run))??null;
}
export function studentBulkDisplayName(run, studentId, students=[]) {
  const name=run?.studentNames?.[studentId]??students.find(s=>String(s.student_id??s.id)===studentId)?.english_full_name;
  return typeof name==='string'&&name.trim()&&!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(name)?name:'Student name unavailable';
}
export async function boundedStudentRequest(request, payload, timeoutMs = 30000) {
  const controller = new AbortController(); let timer;
  try { return await Promise.race([request('/api/app', { method: 'POST', body: JSON.stringify(payload), signal: controller.signal }), new Promise((_,reject) => { timer=setTimeout(() => {controller.abort();reject(new Error('Request timed out; verifying current state.'));},timeoutMs); })]); }
  finally { clearTimeout(timer); }
}
export function newStudentBulkRun(accountId, scope, mode, ids, classId = '') {
  const unique=[...new Set(ids.map(String))];
  const size=['permanent','archive'].includes(mode)?200:32;
  return {accountId,scope,mode,classId,startedAt:new Date().toISOString(),runId:crypto.randomUUID(),targetStudentIds:unique,receiptVersion:1,total:unique.length,batches:Array.from({length:Math.ceil(unique.length/size)},(_,i)=>({operationId:crypto.randomUUID(),studentIds:unique.slice(i*size,(i+1)*size),state:'pending',results:[]}))};
}
export function studentBulkRunResults(run) {
  const targets=new Set(run.targetStudentIds??run.batches.flatMap(batch=>batch.studentIds));
  const rows=run.batches.flatMap(batch=>{
    if(batch.state!=='superseded')return batch.results;
    return batch.studentIds.map(studentId=>batch.supersession.coveredStudentIds.includes(studentId)
      ? {studentId,status:'SUPERSEDED',reason:'Covered by a newer completed removal; the original outcome remains unconfirmed.'}
      : batch.results.find(row=>row.studentId===studentId)).filter(Boolean);
  });
  return [...new Map(rows.filter(row=>targets.has(row.studentId)).map(row=>[row.studentId,row])).values()];
}
export async function runStudentBulk(request, run, {storage, onProgress=()=>{}, onConfirmed=()=>{}, checkOnly=false, timeoutMs=30000, background=false, onSettled=()=>{}, active=()=>true, backgroundDelay=2000, automatic=false} = {}) {
  if(inFlight)throw new Error('A Student operation is already processing.');
  if(!active())throw Object.assign(new Error('The signed-in context changed; verification will resume in its original context.'),{superseded:true});
  run.runId??=runIdentity(run);
  const primaryKey=`${STUDENT_BULK_PENDING_KEY}:${run.accountId}`;
  const previous=JSON.parse(storage?.getItem(primaryKey)||storage?.getItem(STUDENT_BULK_PENDING_KEY)||'null');
  const legacy=storage?.getItem(STUDENT_REMOVAL_PENDING_KEY);
  const history=storage?savedPermanentRemovalRuns(storage,run.accountId):[];
  const savedHistory=history.find(old=>runIdentity(old)===run.runId);
  // A stale reload/manual-check object must not overwrite a terminal receipt
  // result already preserved in this operation's diagnostic journal.
  for(const batch of run.batches){
    const known=savedHistory?.batches.find(old=>old.operationId===batch.operationId&&JSON.stringify(old.studentIds)===JSON.stringify(batch.studentIds));
    if(known&&['done','failed','superseded'].includes(known.state))Object.assign(batch,known);
  }
  const previousState=history.find(old=>previous&&runIdentity(old)===runIdentity(previous))??previous;
  const continuing=old=>old.batches?.filter(unresolvedBatch).every(batch=>run.batches.some(next=>next.operationId===batch.operationId&&JSON.stringify(next.studentIds)===JSON.stringify(batch.studentIds)));
  const suspend=old=>saveDiagnosis(storage,{...old,journalHistory:true,batches:old.batches.map(batch=>unresolvedBatch(batch)?{...batch,verificationBlocked:batch.verificationBlocked??{code:'HISTORICAL_CHECK_REQUIRED',reason:'The historical outcome is still unknown. Automatic checking is paused; investigate or check its original receipt. No deletion will be resubmitted.'}}:batch)});
  if(!checkOnly){
    const pending=history.filter(old=>old.batches.some(unresolvedBatch)&&!continuing(old));
    // Unknown deletions reserve only their exact identities. They never grant a
    // fresh deletion identity, even when automatic receipt checking is paused.
    if(run.mode==='permanent'&&pending.some(old=>old.batches.filter(unresolvedBatch).some(batch=>batch.studentIds.some(id=>run.batches.some(next=>next.studentIds.includes(id))))))throw new Error('These Students belong to an unconfirmed historical Permanent Remove. Check its original result; no new deletion was submitted.');
    if(previousState?.accountId===run.accountId&&previousState.batches?.some(unresolvedBatch)&&!continuing(previousState)){
      if(previousState.mode!=='permanent')throw new Error('An unconfirmed Student operation must be verified before another operation can start.');
      suspend(previousState);
    }
    for(const old of pending)suspend(old);
  }
  const legacyRun=run.mode==='permanent'&&run.batches.every(batch=>(batch.receiptVersion??run.receiptVersion??0)!==1);
  const historical=Boolean(storage)&&run.mode==='permanent'&&(run.journalHistory===true||(checkOnly&&(legacyRun||(previous&&runIdentity(previous)!==run.runId))));
  const key=historical?diagnosisKey(run):primaryKey;
  if(historical){run.journalHistory=true;saveDiagnosis(storage,run);}
  const stored=storage?.getItem(key)??storage?.getItem(STUDENT_BULK_PENDING_KEY);
  const superseded=()=>Object.assign(new Error('A newer Student operation replaced this verification.'),{superseded:true});
  const ownsJournal=()=>{if(!storage)return true;const current=storage.getItem(key)??storage.getItem(STUDENT_BULK_PENDING_KEY);if(!current)return false;return runIdentity(JSON.parse(current))===run.runId;};
  if(checkOnly&&stored&&!ownsJournal())throw superseded();
  const pendingKeyForRun=`${run.accountId}:${run.batches.map(batch=>batch.operationId).join(':')}`;
  if(!checkOnly){clearTimeout(backgroundChecks.get(pendingKeyForRun));backgroundChecks.delete(pendingKeyForRun);}
  const targets=new Set(run.targetStudentIds??run.batches.flatMap(batch=>batch.studentIds));
  const notifiedRun=new Set(run.notifiedStudentIds??[]);
  let installed=false;
  inFlight=true;
  const persist=(required=false)=>{if(installed&&!ownsJournal())throw superseded();try{storage?.setItem(key,JSON.stringify(run));installed=true;}catch(error){if(required)throw error;}};
  const allResults=()=>studentBulkRunResults(run);
  const progress=()=>onProgress({completed:allResults().filter(r=>r.status==='SUCCEEDED').length,total:run.total,results:allResults()});
  async function process(batch, onlyCheck=false) {
    if(batch.state==='done'||batch.state==='superseded'||(onlyCheck&&batch.state==='failed'&&(run.mode==='permanent'||(batch.receiptVersion??run.receiptVersion)===1)))return;
    if(automatic&&batch.verificationBlocked)return;
    if(!active())throw superseded();
    const payload={action:run.mode==='permanent'?'bulk_permanent_remove_students':'bulk_students',mode:run.mode,classId:run.classId,studentIds:batch.studentIds,operationId:batch.operationId,receiptVersion:historical?0:batch.receiptVersion??run.receiptVersion,compact:true};
    const reconciling=onlyCheck||batch.state==='running'||batch.state==='unconfirmed'||history.some(old=>old.batches.some(saved=>unresolvedBatch(saved)&&saved.operationId===batch.operationId));
    if(run.mode==='permanent'&&reconciling){
      const unresolved=batch.studentIds.filter(id=>!['SUCCEEDED','FAILED'].includes(batch.results.find(row=>row.studentId===id)?.status));
      const times=[run.startedAt,...(batch.verificationAttempts??[]).map(attempt=>attempt.at)].filter(at=>typeof at==='string'&&Number.isFinite(Date.parse(at))).sort((a,b)=>Date.parse(a)-Date.parse(b));
      if(unresolved.length){
        let receipt;
        try{receipt=await boundedStudentRequest(request,{action:'student_removal_supersession_status',operationId:batch.operationId,studentIds:unresolved,observedAt:times[0]},10000);}catch{/* unavailable receipt evidence keeps the original operation pending */}
        if(!active()||!ownsJournal())throw superseded();
        if(receipt?.ok===true&&receipt.outcome==='SUPERSEDED'&&receipt.accountId===run.accountId&&receipt.operationId===batch.operationId&&typeof receipt.completedOperationId==='string'&&receipt.completedOperationId!==batch.operationId&&Array.isArray(receipt.coveredStudentIds)&&receipt.coveredStudentIds.length===unresolved.length&&new Set(receipt.coveredStudentIds).size===unresolved.length&&unresolved.every(id=>receipt.coveredStudentIds.includes(id))&&Number.isFinite(Date.parse(receipt.receiptCreatedAt))){
          // Keep the original results/attempts intact, and retain a snapshot
          // before retiring this journal's active polling. Never notify a new
          // deletion or turn the old operation into a successful receipt.
          const original=JSON.parse(JSON.stringify(run));
          const supersession={operationId:receipt.completedOperationId,accountId:run.accountId,receiptCreatedAt:receipt.receiptCreatedAt,coveredStudentIds:unresolved};
          const annotated={...run,batches:run.batches.map(row=>row===batch?{...row,state:'superseded',supersession}:row),diagnosticOriginalRun:run.diagnosticOriginalRun??original};
          try{
            if(!storage)throw new Error('Diagnostic storage unavailable');
            const diagnosticKey=`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:${run.accountId}:${run.runId}`;
            storage.setItem(diagnosticKey,JSON.stringify(annotated));storage.setItem(`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:latest:${run.accountId}`,diagnosticKey);
            batch.state='superseded';batch.supersession=supersession;run.diagnosticOriginalRun=annotated.diagnosticOriginalRun;persist(true);progress();return;
          }catch{batch.state=original.batches.find(row=>row.operationId===batch.operationId).state;delete batch.supersession;run.diagnosticOriginalRun=original.diagnosticOriginalRun; /* retain active verification when saving fails */}
        }
      }
    }
    batch.state='running';try{persist(true);}catch(error){batch.state='pending';throw error;}
    let result, blocked, lastVerificationError;
    const onAttempt=attempt=>{batch.verificationAttempts=[...(batch.verificationAttempts??[]),{...attempt,at:new Date().toISOString()}].slice(-32);if(active()&&ownsJournal())persist();};
    let reconciled=false;
    try {
      result=run.mode==='permanent'
        ? await resolveStudentRemoval(request,payload,{checkOnly:reconciling,timeoutMs,statusTimeoutMs:10000,onAttempt})
        : await boundedStudentRequest(request,{...payload,action:reconciling?'student_bulk_status':'bulk_students'},reconciling?10000:timeoutMs);
      if(!active())throw superseded();
      if(run.mode==='permanent')result={...result,results:batch.studentIds.map(studentId=>({studentId,status:'SUCCEEDED',reason:result.studentIds.includes(studentId)?'':'Student was recovered after this operation; no new deletion was sent.'}))};
      if(!Array.isArray(result.results)||result.results.length!==batch.studentIds.length||result.results.some(r=>!batch.studentIds.includes(r.studentId)||!['SUCCEEDED','FAILED','UNCONFIRMED'].includes(r.status))||new Set(result.results.map(r=>r.studentId)).size!==batch.studentIds.length)throw new Error('Incomplete response; verifying current state.');
    } catch(error) {
      if(error?.superseded||!active())throw superseded();
      lastVerificationError=error;
      if(error?.verificationBlocked){blocked=error.verificationBlocked;result={results:batch.studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:error.message}))};}
      else if(error?.body?.outcome==='NOT_REMOVED' && error.body.splitSafe===true && batch.studentIds.length>1 && !reconciling)result={splitSafe:true,results:[]};
      else if(error?.body?.outcome==='NOT_REMOVED' || (!reconciling && [400,403,409].includes(error?.status)))result={results:batch.studentIds.map(studentId=>({studentId,status:'FAILED',reason:error.message}))};
      else {
        // An aborted POST may still commit. Only authoritative reads follow it.
        reconciled=true;
        for(let i=0;i<3;i++){
          try {
            await pause(100*(i+1));
            if(run.mode==='permanent'){
              const checked=await resolveStudentRemoval(request,payload,{checkOnly:true,statusTimeoutMs:10000,onAttempt});
              result={...checked,results:batch.studentIds.map(studentId=>({studentId,status:'SUCCEEDED',reason:checked.studentIds.includes(studentId)?'':'Student was recovered; no new deletion was sent.'}))};
            }else result=await boundedStudentRequest(request,{...payload,action:'student_bulk_status'},10000);
            if(result.results?.every(r=>r.status!=='UNCONFIRMED'))break;
          }catch(error) {
            lastVerificationError=error;
            if(error?.verificationBlocked){blocked=error.verificationBlocked;break;}
            if(error?.verified===true&&error?.body?.operationId===payload.operationId&&error.body.outcome==='NOT_REMOVED'){
              result={results:batch.studentIds.map(studentId=>({studentId,status:'FAILED',reason:error.message}))};break;
            }
            // Authorization/read failures do not prove that deletion rolled back.
          }
        }
        result??={results:batch.studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:lastVerificationError?.message||'The server outcome is unconfirmed; receipt verification has not established the result.'}))};
      }
    }
    if(result.splitSafe && batch.studentIds.length>1 && !reconciling){
      const middle=Math.ceil(batch.studentIds.length/2);
      const children=[batch.studentIds.slice(0,middle),batch.studentIds.slice(middle)].map(studentIds=>({operationId:crypto.randomUUID(),studentIds,state:'pending',results:[]}));
      run.batches.splice(run.batches.indexOf(batch),1,...children);persist();
      // Isolate a dependency failure only after the original transaction is
      // definitively rolled back. Never split an uncertain deletion.
      for(const child of children)await process(child);
      return;
    }
    if(!reconciled&&result.results?.some(r=>r.status==='UNCONFIRMED')&&run.mode!=='permanent'){
      for(let i=0;i<3;i++){
        try{await pause(100*(i+1));const checked=await boundedStudentRequest(request,{...payload,action:'student_bulk_status'},10000);if(Array.isArray(checked.results)&&checked.results.length===batch.studentIds.length)result=checked;if(result.results.every(r=>r.status!=='UNCONFIRMED'))break;}catch{/* no mutation retry */}
      }
    }
    if(!Array.isArray(result.results)||result.results.length!==batch.studentIds.length||new Set(result.results.map(r=>r.studentId)).size!==batch.studentIds.length||result.results.some(r=>!batch.studentIds.includes(r.studentId)||!['SUCCEEDED','FAILED','UNCONFIRMED'].includes(r.status))){
      result={results:batch.studentIds.map(studentId=>({studentId,status:'UNCONFIRMED',reason:'The authoritative response did not match this selection.'}))};
    }
    if(!active()||!ownsJournal())throw superseded();
    if(run.mode==='permanent'&&result.operationId===batch.operationId&&result.outcome==='COMPLETED'&&result.studentNames){
      const names=Object.fromEntries(Object.entries(result.studentNames).filter(([id,name])=>batch.studentIds.includes(id)&&typeof name==='string'));
      run.studentNames={...names,...run.studentNames};
    }
    if(run.mode==='permanent'&&result.results.some(row=>row.status==='UNCONFIRMED')){
      batch.verificationRounds=(batch.verificationRounds??0)+1;
      if(!blocked&&batch.verificationRounds>=(legacyRun||historical?1:5))blocked={code:'RECEIPT_VERIFICATION_EXHAUSTED',reason:'Repeated receipt checks could not establish the outcome. Verification is paused; check the original result when access is restored or investigate the original request.'};
      batch.verificationBlocked=blocked;
      if(blocked)run.journalHistory=true;
      if(blocked)result.results=result.results.map(row=>row.status==='UNCONFIRMED'?{...row,reason:blocked.reason}:row);
    }else{delete batch.verificationBlocked;delete batch.verificationRounds;}
    batch.results=result.results;batch.state=batch.results.some(r=>r.status==='UNCONFIRMED')?'unconfirmed':batch.results.every(r=>r.status==='SUCCEEDED')?'done':'failed';
    persist();
    if(storage&&run.mode==='permanent'&&(historical||batch.verificationBlocked))saveDiagnosis(storage,run);
    const notified=new Set(batch.notifiedStudentIds??[]);
    const succeeded=batch.results.filter(r=>r.status==='SUCCEEDED'&&targets.has(r.studentId)&&!notified.has(r.studentId)&&!notifiedRun.has(r.studentId)&&!(result.restoredStudentIds??[]).includes(r.studentId)&&!(result.supersededStudentIds??[]).includes(r.studentId)).map(r=>r.studentId);
    if(succeeded.length){onConfirmed({...result,studentIds:succeeded},payload);batch.notifiedStudentIds=[...notified,...succeeded];for(const id of succeeded)notifiedRun.add(id);run.notifiedStudentIds=[...notifiedRun];persist();}
    progress();
  }
  try {
    persist(true);progress();
    // Yield to the browser before dispatch: React can paint busy/progress.
    await pause(0);
    const queue=[...run.batches];let cursor=0;
    const worker=async()=>{while(cursor<queue.length)await process(queue[cursor++],checkOnly);};
    // One atomic permanent-removal transaction, two bounded workers for the
    // reversible operations. No unbounded fan-out or per-Student happy path.
    await Promise.all(Array.from({length:run.mode==='permanent'?1:Math.min(2,queue.length)},worker));
    const results=allResults();
    if(!ownsJournal())throw superseded();
    if(run.batches.some(batch=>batch.state==='superseded')&&storage){
      const diagnosticKey=`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:${run.accountId}:${run.runId}`;
      storage.setItem(diagnosticKey,JSON.stringify(run));
      storage.setItem(`${STUDENT_REMOVAL_DIAGNOSIS_KEY}:latest:${run.accountId}`,diagnosticKey);
    }
    const complete=results.length===run.total&&results.every(r=>['SUCCEEDED','SUPERSEDED'].includes(r.status));
    if(complete&&!historical){storage?.removeItem(key);if(stored&&JSON.parse(stored).accountId===run.accountId&&runIdentity(JSON.parse(stored))===run.runId)storage?.removeItem(STUDENT_BULK_PENDING_KEY);if(legacy&&JSON.parse(legacy).accountId===run.accountId&&run.batches.some(batch=>batch.operationId===JSON.parse(legacy).operationId))storage?.removeItem(STUDENT_REMOVAL_PENDING_KEY);}
    if(historical)saveDiagnosis(storage,run);
    const outcome={run,results,complete};
    if(storage&&storage.getItem(key)&&!ownsJournal())throw superseded();
    onSettled(outcome);
    if(typeof window!=="undefined"&&typeof CustomEvent!=="undefined")window.dispatchEvent(new CustomEvent("brightpath:student-bulk-state",{detail:outcome}));
    if(background && run.batches.some(batch=>unresolvedBatch(batch)&&!batch.verificationBlocked)) {
      const pendingKey=`${run.accountId}:${run.batches.map(batch=>batch.operationId).join(':')}`;
      clearTimeout(backgroundChecks.get(pendingKey));
      const timer=setTimeout(async()=>{
        backgroundChecks.delete(pendingKey);
        if(!active()||!ownsJournal())return;
        // Survives list/dialog unmount; only status reads, never repeats writes.
        // Worker waitUntil + durable receipts continue after a full page leave.
        if(inFlight){backgroundChecks.set(pendingKey,setTimeout(()=>resume(),backgroundDelay));return;}
        await resume();
      },backgroundDelay);
      const resume=async()=>{if(!active()||!ownsJournal())return;try{await runStudentBulk(request,run,{storage,onProgress,onConfirmed,checkOnly:true,automatic:true,timeoutMs,background,onSettled,active,backgroundDelay:Math.min(30000,backgroundDelay*2)});}catch(error){if(!error?.superseded&&!studentBulkVerificationBlocked(run)&&active()&&ownsJournal())backgroundChecks.set(pendingKey,setTimeout(resume,Math.min(30000,backgroundDelay*2)));}};
      timer.unref?.();backgroundChecks.set(pendingKey,timer);
    }
    return outcome;
  } finally {inFlight=false;}
}
export function retryStudentBulk(run) {
  const targets=new Set(run.targetStudentIds??run.batches.flatMap(batch=>batch.studentIds));
  const latest=new Map(studentBulkRunResults(run).filter(row=>targets.has(row.studentId)).map(row=>[row.studentId,row]));
  const unknown=new Set([...latest.values()].filter(row=>row.status==='UNCONFIRMED').map(row=>row.studentId));
  for(const batch of run.batches.filter(batch=>batch.state==='running'&&!batch.results.length))for(const id of batch.studentIds)if(targets.has(id)&&!latest.has(id))unknown.add(id);
  const uncertain=run.batches.filter(batch=>['unconfirmed','running'].includes(batch.state)&&batch.studentIds.some(id=>unknown.has(id))).map(batch=>({...batch,receiptVersion:batch.receiptVersion??run.receiptVersion??0}));
  const failed=[...new Set([...latest.values()].filter(row=>row.status==='FAILED').map(row=>row.studentId).concat(run.batches.filter(batch=>batch.state==='pending').flatMap(batch=>batch.studentIds).filter(id=>targets.has(id)&&latest.get(id)?.status!=='SUCCEEDED')))];
  const retry=newStudentBulkRun(run.accountId,run.scope,run.mode,failed,run.classId);
  const ids=[...new Set([...unknown,...failed])];
  return {...retry,studentNames:run.studentNames,targetStudentIds:ids,total:ids.length,batches:[...uncertain,...retry.batches]};
}
export function applyStudentBatch(data,result,payload){
 const ids=new Set(result.studentIds.map(String)),classId=String(payload.classId||''),mode=payload.mode||'permanent';
 let students=data.students,rosters=data.classStudents,historyRecords=data.historyRecords;
 if(mode==='permanent'){students=students.filter(s=>!ids.has(String(s.id)));rosters=rosters.filter(r=>!ids.has(String(r.student_id)));historyRecords=historyRecords.filter(r=>!ids.has(String(r.student_id)));}
 else if(mode==='archive'){students=students.map(s=>ids.has(String(s.id))?{...s,status:'ARCHIVED',classes:null,active_enrolment_count:0}:s);rosters=rosters.filter(r=>!ids.has(String(r.student_id)));}
 else if(mode==='remove')rosters=rosters.filter(r=>!(String(r.class_id)===classId&&ids.has(String(r.student_id))));
 else if(mode==='enrol'){
  const rows=students.filter(s=>ids.has(String(s.id))&&!rosters.some(r=>String(r.class_id)===classId&&String(r.student_id)===String(s.id))).map(s=>({...s,student_id:s.id,class_id:classId,enrolment_status:'ACTIVE',student_status:'ACTIVE'}));rosters=[...rosters,...rows];
 }
 const patchClass=c=>({...c,student_count:rosters.filter(r=>String(r.class_id)===String(c.id)&&r.enrolment_status==='ACTIVE'&&r.student_status==='ACTIVE').length,active_enrolment_count:rosters.filter(r=>String(r.class_id)===String(c.id)&&r.enrolment_status==='ACTIVE'&&r.student_status==='ACTIVE').length});
 if(mode==='enrol'||mode==='remove')students=students.map(s=>{
  if(!ids.has(String(s.id)))return s;
  const target=data.classes.find(c=>String(c.id)===classId),names=String(s.classes||'').split(',').map(s=>s.trim()).filter(Boolean).filter(s=>s!=='Not enrolled');
  const next=mode==='enrol'?[...new Set([...names,String(target?.name||'')].filter(Boolean))]:names.filter(s=>s!==target?.name);
  return {...s,classes:next.join(', ')||null,active_enrolment_count:Math.max(0,Number(s.active_enrolment_count||0)+(mode==='enrol'?(data.classStudents.some(r=>String(r.class_id)===classId&&String(r.student_id)===String(s.id))?0:1):-1))};
 });
 const counts=new Map((result.sessionCounts??[]).map(row=>[String(row.id),row]));
 const patchSession=s=>{
  const removed=mode==='permanent'?data.historyRecords.filter(r=>ids.has(String(r.student_id))&&String(r.session_id)===String(s.id)):[];
  return {...s,roster_count:rosters.filter(r=>String(r.class_id)===String(s.class_id)&&r.enrolment_status==='ACTIVE'&&r.student_status==='ACTIVE').length,
   ...(mode==='permanent'?{total_count:Math.max(0,Number(s.total_count||0)-removed.length),present_count:Math.max(0,Number(s.present_count||0)-removed.filter(r=>['PRESENT','LATE'].includes(r.status)).length),absent_count:Math.max(0,Number(s.absent_count||0)-removed.filter(r=>['ABSENT','LEAVE'].includes(r.status)).length)}:{}),
   ...(counts.get(String(s.id))??{}),
   ...(Array.isArray(s.roster)?{roster:s.roster.filter(r=>!(mode==='permanent'||(mode==='archive'&&s.status==='OPEN'))||!ids.has(String(r.student_id??r.id)))}:{})};
 };
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const eligible=historyRecords.filter(r=>['PRESENT','LATE','ABSENT','LEAVE'].includes(r.status)&&!['CANCELLED','REPLACED'].includes(r.lesson_status)&&String(r.lesson_date)<=today);
 return {...data,students,classStudents:rosters,historyRecords,classes:data.classes.map(patchClass),removedClasses:data.removedClasses.map(patchClass),sessions:data.sessions.map(patchSession),history:data.history.map(patchSession),attendanceLessons:data.attendanceLessons.map(r=>r.session?{...r,session:patchSession(r.session)}:r),summary:{...data.summary,students:students.filter(s=>s.status==='ACTIVE').length,...(mode==='permanent'?{attendanceRate:eligible.length?Math.round(eligible.filter(r=>['PRESENT','LATE'].includes(r.status)).length/eligible.length*100):null}:{})}};
}
// Reconcile a delayed response against a newer authority frame. Completion of
// the original write does not authorize overwriting a later Archive/Restore.
export function studentBulkAuthorityRequest(request, version) {
  return async(path,init)=>{
    const payload=JSON.parse(String(init?.body??'{}'));
    const originalVersion=version();
    const original=await request(path,init);
    const mutation=['bulk_students','bulk_permanent_remove_students'].includes(payload.action);
    let result=original;
    if(payload.action==='student_removal_supersession_status'&&originalVersion!==version())throw Object.assign(new Error('Student state changed during receipt verification.'),{unconfirmed:true});
    if(originalVersion!==version()){
      const action=['bulk_permanent_remove_students','student_removal_status'].includes(payload.action)?'student_removal_status':'student_bulk_status';
      let stable=false;
      for(let attempt=0;attempt<3;attempt++){
        const expected=version();
        try{result=await request(path,{...init,body:JSON.stringify({...payload,action})});}
        catch{throw Object.assign(new Error('Newer Student changes arrived; the current outcome could not be verified.'),{unconfirmed:true});}
        if(expected===version()){stable=true;break;}
      }
      if(!stable)throw Object.assign(new Error('Student state is still changing; verification remains unconfirmed.'),{unconfirmed:true});
      if(mutation&&payload.action==='bulk_students'&&Array.isArray(original.results)&&Array.isArray(result.results)){
        const superseded=[...(result.supersededStudentIds??[]),...original.results.filter(row=>row.status==='SUCCEEDED'&&!result.results.some(current=>current.studentId===row.studentId&&current.status==='SUCCEEDED')).map(row=>row.studentId)];
        result={...original,supersededStudentIds:superseded,results:original.results.map(row=>superseded.includes(row.studentId)?{...row,reason:'The operation completed; a newer Student change was preserved.'}:row)};
      }
    }
    return {...result,_studentAuthorityVersion:version()};
  };
}
