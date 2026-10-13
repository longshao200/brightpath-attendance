// Presentation preferences only. Never writes an operation journal or sends a request.
export const HISTORICAL_REMOVAL_DISMISSAL_KEY='brightpath:historical-removal-dismissal-v1';
const key=(accountId,operationId)=>`${HISTORICAL_REMOVAL_DISMISSAL_KEY}:${encodeURIComponent(accountId)}:${encodeURIComponent(operationId)}`;
function revision(batch){
  const results=new Map(batch.results.map(row=>[row.studentId,row.status]));
  return JSON.stringify({results:[...batch.studentIds].sort().map(id=>[id,results.get(id)??'UNCONFIRMED']),supersession:batch.supersession?.operationId??null});
}
export function historicalRemovalNoticeDismissed(storage,run,memory={}){
  return run.batches.length>0&&run.batches.every(batch=>{
    const name=key(run.accountId,batch.operationId),current=revision(batch);
    if(memory[name]===current)return true;
    try{return storage?.getItem(name)===current;}catch{return false;}
  });
}
export function dismissHistoricalRemovalNotice(storage,run){
  const markers=Object.fromEntries(run.batches.map(batch=>[key(run.accountId,batch.operationId),revision(batch)]));
  for(const [name,value] of Object.entries(markers))try{storage?.setItem(name,value);}catch{/* Immediate dismissal still works in this mounted view. */}
  return markers;
}
