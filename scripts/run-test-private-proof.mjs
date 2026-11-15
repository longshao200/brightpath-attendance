import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
// Operator tooling only. Never logs API bodies, credentials or raw errors.
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
export function verifyProofRelease(releaseSha,pr,main,runs){
  if(!/^[a-f0-9]{40}$/.test(releaseSha??'')||pr?.base?.repo?.full_name!=='longshao200/brightpath-attendance'||pr.base.ref!=='main'
    ||pr.merged!==true||pr.merge_commit_sha!==releaseSha||pr.merged_by?.type!=='User'||main?.object?.sha!==releaseSha
    ||!runs?.workflow_runs?.some(run=>run.name==='Validate BrightPath'&&run.head_sha===pr.head?.sha&&run.status==='completed'&&run.conclusion==='success'))throw Error('RELEASE_REJECTED');
}
const ACCOUNT='0b2ea2ac2d92ca178fc2552f519af3ca';
const PROJECT='gglcsbjuctkumorhlqsw';
const DRIVE='355b4c451fc6461084d681e1bbaec672';
const NAME='brightpath-test-release-preflight';
const ROOT=`/accounts/${ACCOUNT}/workers/scripts/${NAME}`;
export function telemetryQuery(from,to){
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to)throw Error('TIMEFRAME');
  return {queryId:'brightpath-test-release-preflight',view:'events',dry:true,limit:20,timeframe:{from,to},
    parameters:{datasets:[],filters:[{key:'$metadata.service',operation:'eq',type:'string',value:NAME}]}};
}
export const PROBE_BANNER="import { createRequire } from 'node:module'; const require = createRequire('/worker.mjs');";
const transports=new Set(['ENOTFOUND','EAI_AGAIN','ENETUNREACH','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT']);
function safeFailure(error){
  if(error?.safeDiagnostic)return error.safeDiagnostic;
  const transport=error?.cause?.code??error?.code;
  return transports.has(transport)?{category:'CF_TRANSPORT_FAILED',transportCode:transport}:{category:'LOCAL_PROOF_FAILED'};
}
function apiFailure(category,status,data){
  const error=new Error(category);
  error.safeDiagnostic={category,...(Number.isInteger(status)&&status>=100&&status<=599?{httpStatus:status}:{}),
    cloudflareCodes:[...new Set((Array.isArray(data?.errors)?data.errors:[]).map(e=>e?.code).filter(c=>Number.isSafeInteger(c)&&c>=1000&&c<=999999999))].slice(0,8)};
  return error;
}
export function receiptFrom(source,start,now,releaseSha){
  const time=Date.parse(source?.observedAt);
  if(!/^[a-f0-9]{40}$/.test(releaseSha??'')||source?.probe!=='BRIGHTPATH_TEST_RELEASE_PREFLIGHT_V1'||source.releaseSha!==releaseSha||!Number.isFinite(time)||time<start||time>now||now-time>=15*60*1000)return null;
  if(source.status!=='PASS'||source.hyperdrive!==DRIVE||source.project!==PROJECT||source.role!=='brightpath_test_runtime'||source.tls!==true||source.signedSql!==true||source.testAdminCount!==1)throw Error('PROOF_REJECTED');
  return {probe:source.probe,status:'PASS',releaseSha,observedAt:source.observedAt,hyperdrive:DRIVE,project:PROJECT,role:'brightpath_test_runtime',tls:true,signedSql:true,testAdminCount:1};
}
export async function runPrivateProof(env,{sourceRoot,dependencyRoot,send=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now,loadKey,build,cancelled=()=>false,checkUploadOnly=false,checkTelemetryOnly=false,releaseSha,pullRequest}){
  let stage='input',created=false,cleanup='NOT_NEEDED',receipt,diagnostic,cleanupDiagnostic;
  const started=now();
  const api=async(method,path,body,allowMissing=false)=>{
    const form=body instanceof FormData;
    const r=await send('https://api.cloudflare.com/client/v4'+path,{method,redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`,...(!form?{'content-type':'application/json'}:{})},
      ...(body!==undefined?{body:form?body:JSON.stringify(body)}:{})});
    if(allowMissing&&r.status===404)return null;
    let data;
    try{data=await r.json();}catch{throw apiFailure(r.ok?'CF_RESPONSE_INVALID':'CF_HTTP_REJECTED',r.status);}
    if(!r.ok)throw apiFailure('CF_HTTP_REJECTED',r.status,data);
    if(!data.success)throw apiFailure('CF_RESPONSE_REJECTED',r.status,data);return data.result;
  };
  try{
    if(!env.CLOUDFLARE_API_TOKEN||env.ENVIRONMENT!=='test'||env.CLOUDFLARE_ACCOUNT_ID&&env.CLOUDFLARE_ACCOUNT_ID!==ACCOUNT||env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('INPUT');
    if(checkUploadOnly&&checkTelemetryOnly)throw Error('INPUT');
    const diagnosticOnly=checkUploadOnly||checkTelemetryOnly;
    if(!/^[a-f0-9]{40}$/.test(releaseSha??'')||!Number.isSafeInteger(pullRequest)||pullRequest<1)throw Error('RELEASE_REQUIRED');
    if(!diagnosticOnly){
      stage='release_identity';
      const gh=async path=>{
        const r=await send('https://api.github.com/repos/longshao200/brightpath-attendance'+path,{redirect:'error',signal:AbortSignal.timeout(20000),
          headers:{accept:'application/vnd.github+json',...(env.GITHUB_TOKEN?{authorization:`Bearer ${env.GITHUB_TOKEN}`}:{})}});
        if(!r.ok)throw Error('GITHUB_RELEASE_METADATA_UNAVAILABLE');return r.json();
      };
      const pr=await gh(`/pulls/${pullRequest}`);
      const [main,runs]=await Promise.all([gh('/git/ref/heads/main'),gh(`/actions/runs?head_sha=${encodeURIComponent(pr.head?.sha??'')}&per_page=100`)]);
      verifyProofRelease(releaseSha,pr,main,runs);
    }
    if(!checkUploadOnly){
      stage='telemetry_access';
      await api('POST',`/accounts/${ACCOUNT}/workers/observability/telemetry/query`,telemetryQuery(started-60000,started));
      if(checkTelemetryOnly)return {status:'PASS',telemetryAccess:'PASS',runtimeProof:'NOT_RUN',cleanup:'NOT_NEEDED',databaseAccess:'NOT_RUN',signingMaterialRead:false,applicationWorkerModified:false};
    }
    stage='source';
    const git=(...args)=>execFileSync('git',args,{cwd:dependencyRoot,encoding:'utf8',stdio:['ignore','pipe','ignore']});
    // Bundle the immutable merged source, not the operator's dirty checkout.
    const source=git('show',`${releaseSha}:scripts/test-release-preflight-worker.mjs`);
    const imports=['lib/test-database-capability.mjs','lib/test-resource-boundaries.mjs'];
    for(const file of imports){
      const {readFileSync}=await import('node:fs');
      if(readFileSync(join(sourceRoot,file),'utf8').replace(/\r\n/g,'\n')!==git('show',`${releaseSha}:${file}`).replace(/\r\n/g,'\n'))throw Error('SOURCE_MISMATCH');
    }
    const require=createRequire(join(resolve(dependencyRoot),'package.json'));
    const bundle=await (build??require('esbuild').build)({stdin:{contents:source,resolveDir:join(sourceRoot,'scripts'),sourcefile:'test-release-preflight-worker.mjs'},
      bundle:true,write:false,format:'esm',platform:'node',target:'es2022',conditions:['workerd'],banner:{js:PROBE_BANNER},logLevel:'silent',nodePaths:[join(dependencyRoot,'node_modules')]});
    stage='temporary_worker_absence';
    if(await api('GET',ROOT,undefined,true)!==null)throw Error('EXISTING_PROBE');
    stage='temporary_worker_create';
    const body=new FormData();body.set('metadata',new Blob([JSON.stringify({main_module:'worker.mjs',compatibility_date:'2026-05-15',compatibility_flags:['nodejs_compat'],
      observability:{enabled:true,head_sampling_rate:1},bindings:[{type:'hyperdrive',name:'HYPERDRIVE',id:DRIVE},
        {type:'plain_text',name:'RELEASE_SHA',text:releaseSha},{type:'plain_text',name:'EXPIRES',text:String(started+20*60*1000)}]})],{type:'application/json'}),'metadata.json');
    body.set('worker.mjs',new Blob([bundle.outputFiles[0].text],{type:'application/javascript+module'}),'worker.mjs');
    await api('PUT',ROOT,body);created=true;
    stage='privacy';await api('POST',ROOT+'/subdomain',{enabled:false,previews_enabled:false});
    const privacy=await api('GET',ROOT+'/subdomain');if(privacy.enabled!==false||privacy.previews_enabled!==false)throw Error('PRIVACY');
    if((await api('GET',ROOT+'/secrets')).length!==0)throw Error('EXISTING_SECRET');
    if(!checkUploadOnly){
    stage='existing_key_read';
    let key;
    if(loadKey)key=await loadKey();
    else{
      const {testSetupConnectionOptions,testSetupOperatorUrl}=await import(pathToFileURL(join(sourceRoot,'scripts/test-setup-connection.mjs')).href);
      const {Client}=require('pg');const client=new Client(testSetupConnectionOptions(env,testSetupOperatorUrl(env).href));
      try{
        await client.connect();await client.query('BEGIN READ ONLY');
        const {rows:[r]}=await client.query(`SELECT current_user AS role,current_database() AS database,r.project_ref,r.plan_sha256,
          (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,encode(c.signing_key,'hex') AS key
          FROM brightpath_test_bootstrap.receipt r CROSS JOIN brightpath_test_runtime_security.configuration c WHERE r.singleton AND c.singleton AND c.version=1`);
        if(r?.role!=='postgres'||r.database!=='postgres'||r.project_ref!==PROJECT||r.plan_sha256!==TEST_RESOURCES.bootstrapPlanSha256||r.tls!==true)throw Error('DB_IDENTITY');
        key=r.key;r.key=undefined;await client.query('ROLLBACK');
      }finally{await client.query('ROLLBACK').catch(()=>{});await client.end().catch(()=>{});}
    }
    if(!/^[a-f0-9]{64}$/.test(key??''))throw Error('KEY_FORMAT');
    stage='temporary_key_bind';
    try{await api('PUT',ROOT+'/secrets',{name:'TEST_RUNTIME_SQL_SIGNING_KEY',type:'secret_text',text:key});}finally{key=undefined;}
    if(cancelled())throw Error('CANCELLED');
    stage='private_schedule';await api('PUT',ROOT+'/schedules',[{cron:'* * * * *'}]);
    stage='receipt';
    while(!cancelled()&&now()-started<18*60*1000){
      await sleep(20000);
      if(cancelled())break;
      const data=await api('POST',`/accounts/${ACCOUNT}/workers/observability/telemetry/query`,telemetryQuery(started,now()));
      for(const event of data.events?.events??[]){receipt=receiptFrom(event.source,started,now(),releaseSha);if(receipt)break;}
      if(receipt)break;
    }
    if(!receipt)throw Error('RECEIPT_TIMEOUT');
    }else stage='upload_check_complete';
  }catch(error){
    diagnostic=safeFailure(error);
    receipt=undefined;
  }finally{
    if(created){
      try{
        await api('PUT',ROOT+'/schedules',[]);
        await api('DELETE',ROOT);
        if(await api('GET',ROOT,undefined,true)!==null)throw Error('CLEANUP');
        cleanup='PASS';
      }catch(error){cleanup='BLOCKED';cleanupDiagnostic=safeFailure(error);}
    }else if(stage==='temporary_worker_create')cleanup='VERIFY_ABSENCE_REQUIRED';
  }
  if(checkUploadOnly&&stage==='upload_check_complete'&&cleanup==='PASS')return {status:'PASS',uploadCheck:'PASS',cleanup,databaseAccess:'NOT_RUN',signingMaterialRead:false,applicationWorkerModified:false};
  return receipt&&cleanup==='PASS'?{status:'PASS',receipt,cleanup,applicationWorkerModified:false}:
    {status:'BLOCKED',stage,cleanup,diagnostic,...(cleanupDiagnostic?{cleanupDiagnostic}:{}),applicationWorkerModified:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let interrupted=false;const stop=()=>{interrupted=true;};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    if(process.argv.length!==6&&!(process.argv.length===7&&['--check-upload','--check-telemetry'].includes(process.argv[6])))throw Error('INPUT');
    const result=await runPrivateProof(process.env,{sourceRoot:resolve(process.argv[2]),dependencyRoot:resolve(process.argv[3]),releaseSha:process.argv[4],pullRequest:Number(process.argv[5]),cancelled:()=>interrupted,checkUploadOnly:process.argv[6]==='--check-upload',checkTelemetryOnly:process.argv[6]==='--check-telemetry'});
    console.log(JSON.stringify(result));if(result.status!=='PASS')process.exitCode=1;
  }catch{console.error(JSON.stringify({status:'BLOCKED',stage:'input',cleanup:'NOT_NEEDED'}));process.exitCode=1;}
  finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
