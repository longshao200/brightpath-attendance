// Secure operator process: credentials enter via process environment only.
// Never prints the key, connection URL, token, raw API response or database error.
import { pathToFileURL } from 'node:url';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { TEST_ACCOUNT, TEST_WORKER } from './test-release-preflight.mjs';
import { SafeTestSetupError, safeSetupError, cloudflareHttpError } from './test-setup-errors.mjs';
export function testSigningKeyInstallOptions(environment) {
  let url;
  try { url = new URL(environment.TEST_SIGNING_KEY_INSTALL_DATABASE_URL); } catch { throw Error('TEST_INSTALL_CONNECTION_REQUIRED'); }
  if (!['postgres:','postgresql:'].includes(url.protocol) || url.hostname !== TEST_RESOURCES.host || url.port !== '5432'
    || url.username !== 'postgres' || !url.password || url.pathname !== '/postgres' || url.search || url.hash
    || environment.CLOUDFLARE_ACCOUNT_ID !== TEST_ACCOUNT || !environment.CLOUDFLARE_API_TOKEN
    || environment.NODE_TLS_REJECT_UNAUTHORIZED === '0' || Object.keys(environment).some(key=>/^PG/.test(key))) throw Error('TEST_INSTALL_CONFIGURATION_REJECTED');
  return {host:TEST_RESOURCES.host,port:5432,database:'postgres',user:'postgres',password:decodeURIComponent(url.password),
    ssl:{rejectUnauthorized:true,servername:TEST_RESOURCES.host,minVersion:'TLSv1.2'},connectionTimeoutMillis:10000,query_timeout:10000};
}
export function isReviewedTestPlaceholder(content) {
  const modules = [...content.matchAll(/Content-Disposition: form-data; name="worker\.js"\r?\n\r?\n([\s\S]*?)\r?\n--[a-z0-9]+--/g)];
  if (modules.length !== 1 || (content.match(/Content-Disposition:/g) ?? []).length !== 1) return false;
  const source = modules[0][1].replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/[^\n]*/g,'').replace(/\s+/g,'');
  return source === "exportdefault{asyncfetch(request,env,ctx){console.info({message:'HelloWorldWorkerreceivedarequest!'});returnnewResponse('HelloWorld!');}};";
}
export async function installExistingTestSigningKey(environment,createClient,send=fetch) {
  let stage='input';let client;let secretWriteAttempted=false;let secretInstalled=false;
  try {
  const options=testSigningKeyInstallOptions(environment);
  const root=`https://api.cloudflare.com/client/v4/accounts/${TEST_ACCOUNT}/workers/scripts/${TEST_WORKER}`;
  const api=async(path,body)=>{
    const response=await send(root+path,{method:body?'PUT':'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:`Bearer ${environment.CLOUDFLARE_API_TOKEN}`,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    if (!response.ok) throw cloudflareHttpError(response.status,stage);
    let data;try{data=await response.json();}catch{throw new SafeTestSetupError('CF_RESPONSE_INVALID',stage);}
    if(!data.success)throw new SafeTestSetupError('CF_RESPONSE_INVALID',stage);return data.result;
  };
  stage='cf_worker_access';
  const access=await api('/subdomain');
  if(access.enabled!==false||access.previews_enabled!==false)throw new SafeTestSetupError('WORKER_PUBLIC',stage);
  stage='cf_secret_inventory';
  const secrets=await api('/secrets');
  if(!Array.isArray(secrets))throw new SafeTestSetupError('CF_RESPONSE_INVALID',stage);
  if(secrets.length!==0)throw new SafeTestSetupError('EXISTING_SECRET',stage);
  // First installation only, into the independently reviewed inert placeholder.
  stage='cf_worker_content';
  const content=await send(root,{redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:`Bearer ${environment.CLOUDFLARE_API_TOKEN}`}});
  if(!content.ok)throw cloudflareHttpError(content.status,stage);
  const code=await content.text();
  if(!isReviewedTestPlaceholder(code))throw new SafeTestSetupError('PLACEHOLDER_MISMATCH',stage);
  stage='db_connect';
  client=await createClient(options);
    await client.connect();stage='db_read';await client.query('BEGIN READ ONLY');
    const {rows:[row]}=await client.query(`SELECT current_user AS username,current_database() AS database,r.project_ref,r.plan_sha256,
      encode(c.signing_key,'hex') AS signing_key,(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls
      FROM brightpath_test_bootstrap.receipt r CROSS JOIN brightpath_test_runtime_security.configuration c
      WHERE r.singleton AND c.singleton AND c.version=1`);
    if(row?.username!=='postgres'||row.database!=='postgres'||row.project_ref!==TEST_RESOURCES.project||row.tls!==true
      ||row.plan_sha256!=='41070ffd9e3385acca3a6b5ce02ace46008541d8bb8cf197e89ea0ab77442ad3'||!/^[a-f0-9]{64}$/.test(row.signing_key??''))throw new SafeTestSetupError('DB_IDENTITY_REJECTED',stage);
    stage='cf_secret_write';secretWriteAttempted=true;
    await api('/secrets',{name:'TEST_RUNTIME_SQL_SIGNING_KEY',type:'secret_text',text:row.signing_key});
    secretInstalled=true;
    row.signing_key=undefined;
    stage='db_read';
    await client.query('ROLLBACK');
    stage='cf_secret_verify';
    const names=await api('/secrets');
    if(names.length!==1||names[0].name!=='TEST_RUNTIME_SQL_SIGNING_KEY')throw new SafeTestSetupError('SECRET_METADATA_MISMATCH',stage);
    return {installed:true,worker:TEST_WORKER,keyRegenerated:false,runtimeVerification:'PENDING_PRIVATE_SIGNED_SQL_PROBE'};
  } catch(error){const safe=safeSetupError(error,stage);safe.secretWriteAttempted=secretWriteAttempted;safe.secretInstalled=secretInstalled;throw safe;}
  finally {if(client){await client.query('ROLLBACK').catch(()=>{});await client.end().catch(()=>{});}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    if(process.argv.length!==2)throw Error('TEST_INSTALL_ARGUMENT_REJECTED');
    const result=await installExistingTestSigningKey(process.env,async options=>{const {Client}=await import('pg');return new Client(options);});
    console.log(JSON.stringify(result));
  } catch(error) { const safe=safeSetupError(error,'input');console.error(JSON.stringify({status:'BLOCKED',reason:'TEST_SIGNING_KEY_INSTALL_BLOCKED',diagnostic:safe.diagnostic(),secretWriteAttempted:safe.secretWriteAttempted,secretInstalled:safe.secretInstalled}));process.exitCode=1; }
}
