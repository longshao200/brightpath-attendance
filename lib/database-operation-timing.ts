import { AsyncLocalStorage } from 'node:async_hooks';

type Phase = 'connect' | 'begin' | 'query' | 'commit' | 'rollback' | 'close';
type Sample = { counts: Partial<Record<Phase,number>>; ms: Partial<Record<Phase,number>> };
const context=new AsyncLocalStorage<Sample>();

/** Opt-in request timings. Never retain SQL, bind values, connection strings or IDs. */
export async function timeDatabaseOperation<T>(phase: Phase,run: ()=>Promise<T>): Promise<T> {
  const sample=context.getStore();
  if(!sample)return run();
  const started=performance.now();sample.counts[phase]=(sample.counts[phase]??0)+1;
  try{return await run();}
  finally{sample.ms[phase]=(sample.ms[phase]??0)+performance.now()-started;}
}
export async function withDatabaseTimings(run: ()=>Promise<Response>): Promise<Response> {
  const sample: Sample={counts:{},ms:{}};
  return context.run(sample,async()=>{
    const started=performance.now();
    try{
      const response=await run();
      // Cumulative work, not wall time: independent scopes may overlap.
      const metrics=['connect','begin','query','commit','rollback','close'] as const;
      const timing=metrics.filter(phase=>sample.counts[phase]).map(phase=>`db_${phase};dur=${(sample.ms[phase]??0).toFixed(1)};desc="${sample.counts[phase]} calls"`).join(', ');
      if(timing)response.headers.append('Server-Timing',timing);
      return response;
    }finally{
      console.info('brightpath_zoom_schedule_db_timing',{elapsed_ms:Math.round(performance.now()-started),...Object.fromEntries(Object.entries(sample.counts).map(([phase,count])=>[`${phase}_calls`,count])),...Object.fromEntries(Object.entries(sample.ms).map(([phase,ms])=>[`${phase}_work_ms`,Math.round(ms)]))});
    }
  });
}

/** Deferred Calendar work has its own boundary; exclude it from approval DB totals. */
export const withoutDatabaseTimings=<T>(run: ()=>T): T=>context.exit(run);
