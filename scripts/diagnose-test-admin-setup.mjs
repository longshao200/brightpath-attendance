// Read-only diagnosis. No prompts, signing-key query, PUT or setup call.
// PostgreSQL login/catalog checks require explicit --database-read-only.
import { pathToFileURL,fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { TEST_ACCOUNT,TEST_WORKER } from './test-release-preflight.mjs';
import { isReviewedTestPlaceholder } from './install-test-signing-key.mjs';
import { cloudflareHttpError,safeSetupError,SafeTestSetupError } from './test-setup-errors.mjs';
import { testSetupTarget,testSetupTls } from './test-setup-connection.mjs';
import { inspectTestSupabaseConfiguration } from './inspect-test-supabase-configuration.mjs';
import { verifyTestSetupDatabaseReadOnly } from './check-test-setup-database.mjs';

export function summarizeLockfile(before,after){
  const a=before.packages??{},b=after.packages??{};let changed=0,added=0,removed=0,versions=0,resolutions=0,integrities=0,dependencyEdges=0,platformConstraints=0;
  for(const key of new Set([...Object.keys(a),...Object.keys(b)])){
    if(JSON.stringify(a[key])===JSON.stringify(b[key]))continue;
    changed++;if(!a[key])added++;if(!b[key])removed++;
    if(a[key]?.version!==b[key]?.version)versions++;
    if(a[key]?.resolved!==b[key]?.resolved)resolutions++;
    if(a[key]?.integrity!==b[key]?.integrity)integrities++;
    if(JSON.stringify([a[key]?.dependencies,a[key]?.optionalDependencies,a[key]?.peerDependencies])!==JSON.stringify([b[key]?.dependencies,b[key]?.optionalDependencies,b[key]?.peerDependencies]))dependencyEdges++;
    if(JSON.stringify([a[key]?.os,a[key]?.cpu,a[key]?.engines])!==JSON.stringify([b[key]?.os,b[key]?.cpu,b[key]?.engines]))platformConstraints++;
  }
  const rootRequirementsChanged=JSON.stringify([a['']?.dependencies,a['']?.devDependencies,a['']?.optionalDependencies])!==JSON.stringify([b['']?.dependencies,b['']?.devDependencies,b['']?.optionalDependencies]);
  return {preserve:true,action:'DO_NOT_RESET_OR_REGENERATE',changedPackageEntries:changed,addedPackageEntries:added,removedPackageEntries:removed,
    versionChanges:versions,resolutionChanges:resolutions,integrityChanges:integrities,dependencyEdgeChanges:dependencyEdges,platformConstraintChanges:platformConstraints,rootRequirementsChanged,
    metadataOnly:Boolean(before.packages&&after.packages)&&!added&&!removed&&!versions&&!resolutions&&!integrities&&!dependencyEdges&&!platformConstraints&&!rootRequirementsChanged&&before.lockfileVersion===after.lockfileVersion};
}

export async function probeTestNetwork(environment={}){
  let target,ssl;
  try{target=testSetupTarget(environment);ssl=testSetupTls(environment,target.host);}
  catch(error){return {status:'BLOCKED',stage:'configuration',code:['TEST_POOLER_CA_REQUIRED','TEST_POOLER_CA_INVALID','TEST_CONNECTION_MODE_REJECTED','TEST_SETUP_TLS_OR_AMBIENT_OPTIONS_REJECTED'].includes(error.message)?error.message:'TEST_NETWORK_CONFIGURATION_REJECTED',sql:'NOT_RUN'};}
  const answers=await Promise.allSettled([dns.resolve4(target.host),dns.resolve6(target.host)]);
  const addressCounts={ipv4:answers[0].status==='fulfilled'?answers[0].value.length:0,ipv6:answers[1].status==='fulfilled'?answers[1].value.length:0};
  return new Promise(resolve=>{
    let finished=false;let stage='tcp';let secure;
    const socket=net.connect({host:target.host,port:5432,...(target.mode==='session-pooler'?{family:4}:{})});
    const finish=result=>{if(finished)return;finished=true;clearTimeout(timer);secure?.destroy();socket.destroy();resolve({mode:target.mode,host:target.host,port:5432,addressCounts,...result,sql:'NOT_RUN',authentication:'NOT_RUN'});};
    const fail=error=>finish({status:'BLOCKED',stage,diagnostic:safeSetupError(error,'db_connect').diagnostic()});
    const timer=setTimeout(()=>{const e=new Error('timeout');e.code='ETIMEDOUT';fail(e);},10000);
    socket.once('error',fail);
    socket.once('connect',()=>{
      stage='postgres_starttls';const request=Buffer.alloc(8);request.writeInt32BE(8,0);request.writeInt32BE(80877103,4);socket.write(request);
      socket.once('data',data=>{
        if(data.length!==1||data[0]!==83){finish({status:'FAIL',stage,code:'POSTGRES_TLS_UNAVAILABLE'});return;}
        stage='strict_tls';socket.removeListener('error',fail);
        secure=tls.connect({socket,...ssl});
        secure.once('error',fail);
        secure.once('secureConnect',()=>finish({status:'PASS',stage,protocol:secure.getProtocol(),certificateAndHostnameVerified:secure.authorized===true}));
      });
    });
  });
}

export async function inspectTestCloudflareReadOnly(environment,send=fetch){
  if(!environment.CLOUDFLARE_API_TOKEN)return {status:'BLOCKED',code:'OPERATOR_TOKEN_NOT_AVAILABLE',writePermission:'UNVERIFIED_READ_ONLY'};
  if(environment.NODE_TLS_REJECT_UNAUTHORIZED==='0')return {status:'BLOCKED',code:'TLS_VERIFICATION_REQUIRED'};
  if(environment.CLOUDFLARE_ACCOUNT_ID&&environment.CLOUDFLARE_ACCOUNT_ID!==TEST_ACCOUNT)return {status:'BLOCKED',code:'TEST_ACCOUNT_MISMATCH'};
  const get=async(path,stage,raw=false)=>{
    try{
      const r=await send('https://api.cloudflare.com/client/v4'+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:`Bearer ${environment.CLOUDFLARE_API_TOKEN}`}});
      if(!r.ok)return {status:'BLOCKED',diagnostic:cloudflareHttpError(r.status,stage).diagnostic()};
      if(raw)return {status:'PASS',content:await r.text()};
      let j;try{j=await r.json();}catch{return {status:'BLOCKED',diagnostic:new SafeTestSetupError('CF_RESPONSE_INVALID',stage).diagnostic()};}
      return j.success?{status:'PASS',result:j.result}:{status:'BLOCKED',diagnostic:new SafeTestSetupError('CF_RESPONSE_INVALID',stage).diagnostic()};
    }catch(error){return {status:'BLOCKED',diagnostic:safeSetupError(error,stage).diagnostic()};}
  };
  const root=`/accounts/${TEST_ACCOUNT}/workers/scripts/${TEST_WORKER}`;
  const [access,secrets,content]=await Promise.all([get(root+'/subdomain','cf_worker_access'),get(root+'/secrets','cf_secret_inventory'),get(root,'cf_worker_content',true)]);
  const report={worker:TEST_WORKER,account:TEST_ACCOUNT,writePermission:'UNVERIFIED_READ_ONLY',
    access:access.status==='PASS'?{status:access.result?.enabled===false&&access.result?.previews_enabled===false?'PASS':'FAIL',private:access.result?.enabled===false&&access.result?.previews_enabled===false}:access,
    secrets:secrets.status==='PASS'?{status:'PASS',count:Array.isArray(secrets.result)?secrets.result.length:null,firstInstallGuardPass:Array.isArray(secrets.result)&&secrets.result.length===0}:secrets,
    placeholder:content.status==='PASS'?{status:isReviewedTestPlaceholder(content.content)?'PASS':'FAIL',matchesExpected:isReviewedTestPlaceholder(content.content)}:content};
  // GET success cannot prove secret-write permission. No test write is attempted.
  const verified=await get('/user/tokens/verify','cf_worker_access');
  if(verified.status==='PASS'&&/^[a-f0-9]{32}$/.test(verified.result?.id??'')){
    const policy=await get('/user/tokens/'+verified.result.id,'cf_worker_access');
    if(policy.status==='PASS'){
      const names=(policy.result?.policies??[]).filter(p=>p.effect==='allow').flatMap(p=>p.permission_groups??[]).map(p=>p.name);
      report.writePermissionGroupDeclared=names.some(n=>['Workers Scripts Write','Workers Scripts Edit','Workers Admin','Workers Editor','Individual Workers Admin','Individual Workers Editor'].includes(n));
      report.policyNote='DECLARED_GROUP_ONLY_RESOURCE_SCOPE_AND_EFFECTIVE_WRITE_NOT_PROVEN';
    }
  }
  return report;
}

export function inspectLocalLockfile(root=fileURLToPath(new URL('..',import.meta.url))){
  try{
    const git=args=>execFileSync('git',['--no-optional-locks',...args],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
    const checkout=git(['rev-parse','HEAD']).trim();
    const summary=summarizeLockfile(JSON.parse(git(['show','HEAD:package-lock.json'])),JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')));
    return {status:'PASS',checkout:/^[a-f0-9]{40}$/.test(checkout)?checkout:'UNAVAILABLE',modified:git(['diff','HEAD','--numstat','--','package-lock.json']).trim().length>0,...summary};
  }catch{return {status:'BLOCKED',code:'LOCKFILE_INSPECTION_UNAVAILABLE',preserve:true,action:'DO_NOT_RESET_OR_REGENERATE'};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  const withDatabase=args.includes('--database-read-only');
  const options=args.filter(arg=>arg!=='--database-read-only');
  const lockfileRoot=options.length===0?undefined:options.length===2&&options[0]==='--lockfile-root'&&options[1]?options[1]:null;
  if(lockfileRoot===null){console.error(JSON.stringify({status:'BLOCKED',code:'ONLY_LOCKFILE_ROOT_ARGUMENT_ACCEPTED'}));process.exitCode=1;}
  else{
    const environment={...process.env,ENVIRONMENT:process.env.ENVIRONMENT??'test'};
    const [network,cloudflare,supabase]=await Promise.all([probeTestNetwork(environment),inspectTestCloudflareReadOnly(environment),inspectTestSupabaseConfiguration(environment)]);
    let database={status:'NOT_RUN',reason:'EXPLICIT_DATABASE_READ_ONLY_REQUIRED'};
    if(withDatabase){try{
        let Client;try{({Client}=createRequire(join(resolve(lockfileRoot??fileURLToPath(new URL('..',import.meta.url))),'package.json'))('pg'));}
        catch{throw new SafeTestSetupError('PG_DRIVER_UNAVAILABLE','input');}
        database=await verifyTestSetupDatabaseReadOnly(environment,async options=>new Client(options));}
      catch(error){database={status:'BLOCKED',diagnostic:safeSetupError(error,'input').diagnostic()};}}
    console.log(JSON.stringify({readOnly:true,environment:{platform:process.platform,nodeVersion:process.versions.node,codespaces:process.env.CODESPACES==='true'},network,cloudflare,supabase,database,lockfile:inspectLocalLockfile(lockfileRoot)},null,2));}
}
