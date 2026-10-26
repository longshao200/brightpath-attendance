import { pathToFileURL } from 'node:url';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import net from 'node:net';
import tls from 'node:tls';

export async function probeTestDatabaseTls() {
  return new Promise((resolve,reject)=>{
    const socket=net.connect({host:TEST_RESOURCES.host,port:5432});
    const timer=setTimeout(()=>{socket.destroy();reject(new Error('TEST_RUNTIME_TLS_NETWORK_BLOCKED'));},10000);
    const failure=()=>{clearTimeout(timer);socket.destroy();reject(new Error('TEST_RUNTIME_TLS_NETWORK_BLOCKED'));};
    socket.once('error',failure);
    socket.once('connect',()=>{
      const request=Buffer.alloc(8);request.writeInt32BE(8,0);request.writeInt32BE(80877103,4);socket.write(request);
      socket.once('data',data=>{
        if(data.length!==1||data[0]!==83){failure();return;}
        socket.removeListener('error',failure);
        const secure=tls.connect({socket,servername:TEST_RESOURCES.host,rejectUnauthorized:true,minVersion:'TLSv1.2'});
        secure.once('error',()=>{clearTimeout(timer);secure.destroy();reject(new Error('TEST_RUNTIME_TLS_VERIFICATION_BLOCKED'));});
        secure.once('secureConnect',()=>{clearTimeout(timer);const protocol=secure.getProtocol();secure.end();resolve({status:'PASS',project:TEST_RESOURCES.project,protocol,hostnameVerified:true,sql:'NOT_RUN'});});
      });
    });
  });
}

export function runtimeConnectionOptions(environment) {
  let url;
  try { url=new URL(environment.TEST_RUNTIME_DATABASE_URL); } catch { throw new Error('TEST_RUNTIME_DATABASE_URL_MISSING_OR_INVALID'); }
  if(environment.ENVIRONMENT!=='test'||environment.TEST_SUPABASE_PROJECT_REF!==TEST_RESOURCES.project
    ||!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!==TEST_RESOURCES.host||url.port!=='5432'
    ||url.username!==TEST_RESOURCES.role||!url.password||url.pathname!=='/postgres'||url.search||url.hash
    ||environment.NODE_TLS_REJECT_UNAUTHORIZED==='0'||Object.keys(environment).some(key=>/^PG/.test(key)))throw new Error('TEST_RUNTIME_CONNECTION_IDENTITY_REJECTED');
  return {host:TEST_RESOURCES.host,port:5432,user:TEST_RESOURCES.role,password:decodeURIComponent(url.password),database:'postgres',
    ssl:{rejectUnauthorized:true,servername:TEST_RESOURCES.host,minVersion:'TLSv1.2'},connectionTimeoutMillis:10000,query_timeout:15000};
}

export async function checkRuntimeConnection(environment,createClient) {
  const options=runtimeConnectionOptions(environment);
  const client=await createClient(options);
  try{
    await client.connect();
    const row=(await client.query(`SELECT current_user AS username,current_database() AS database,
      brightpath_test_runtime_security.identity() AS identity,
      (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls`)).rows[0];
    if(row.username!==TEST_RESOURCES.role||row.database!=='postgres'||row.identity?.project!==TEST_RESOURCES.project||row.identity?.executorSecure!==true||row.tls!==true)throw new Error('TEST_RUNTIME_LIVE_IDENTITY_REJECTED');
    return {status:'PASS',project:row.identity.project,role:row.username,tls:true};
  }finally{await client.end().catch(()=>undefined);}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.length!==2&&!(process.argv.length===3&&process.argv[2]==='--tls-probe'))throw new Error('TEST_RUNTIME_CONNECTION_ARGUMENT_REJECTED');
  try { const result=process.argv[2]==='--tls-probe'?await probeTestDatabaseTls():await checkRuntimeConnection(process.env,async options=>{const{Client}=await import('pg');return new Client(options);});console.log(JSON.stringify(result)); }
  catch(error){ console.error(JSON.stringify({status:'BLOCKED',reason:error?.message?.startsWith('TEST_')?error.message:'TEST_RUNTIME_NETWORK_OR_AUTHENTICATION_FAILED'}));process.exitCode=1; }
}
