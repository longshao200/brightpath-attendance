import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { TEST_SESSION_POOLER_HOST } from './bootstrap-test-database.mjs';

// Management API is metadata only. Never a PostgreSQL password or SQL transport.
export async function inspectTestSupabaseConfiguration(environment,send=fetch){
  const names=['SUPABASE_ACCESS_TOKEN','TEST_DATABASE_URL','TEST_SIGNING_KEY_INSTALL_DATABASE_URL','TEST_DATABASE_CA_FILE','DATABASE_URL',
    'TEST_DATABASE_CONNECTION_MODE','TEST_BOOTSTRAP_PASSWORD','SUPABASE_DB_PASSWORD','CLOUDFLARE_API_TOKEN','TEST_INITIAL_ADMIN_PASSWORD'];
  const injected=Object.fromEntries(names.map(name=>[name,typeof environment[name]==='string'&&environment[name].length>0]));
  const token=environment.SUPABASE_ACCESS_TOKEN;
  const availableConfigurationNames=Object.keys(environment).filter(name=>/^(SUPABASE_|TEST_DATABASE_|TEST_BOOTSTRAP_|TEST_SIGNING_|TEST_RUNTIME_|CLOUDFLARE_|DATABASE_URL$|PG[A-Z_]+$)/.test(name)&&typeof environment[name]==='string'&&environment[name].length>0).sort();
  const report={injected,availableConfigurationNames,genericDatabaseUrl:'NOT_USED_BY_SETUP',managementApi:{available:Boolean(token),postgresConnectivity:'NOT_PROVEN_BY_MANAGEMENT_API'}};
  report.selectedConnectionMode=environment.TEST_DATABASE_CONNECTION_MODE===undefined?'DEFAULT_DIRECT':['direct','session-pooler'].includes(environment.TEST_DATABASE_CONNECTION_MODE)?environment.TEST_DATABASE_CONNECTION_MODE:'REJECTED_MODE';
  report.configuredConnectionMethod='NO_POSTGRES_CREDENTIAL_CONFIGURED';
  const configured=environment.TEST_SIGNING_KEY_INSTALL_DATABASE_URL??environment.TEST_DATABASE_URL;
  if(configured){try{
    const u=new URL(configured);const common=['postgres:','postgresql:'].includes(u.protocol)&&u.port==='5432'&&u.pathname==='/postgres'&&!u.search&&!u.hash;
    report.configuredConnectionMethod=common&&u.hostname===TEST_SESSION_POOLER_HOST&&decodeURIComponent(u.username)===`postgres.${TEST_RESOURCES.project}`?'session-pooler':
      common&&u.hostname===TEST_RESOURCES.host&&u.username==='postgres'?'direct':'REJECTED_TEST_CONNECTION';
  }catch{report.configuredConnectionMethod='REJECTED_TEST_CONNECTION';}}
  else if(injected.TEST_BOOTSTRAP_PASSWORD||injected.SUPABASE_DB_PASSWORD)report.configuredConnectionMethod='PASSWORD_WITH_PINNED_TARGET';
  if(!token){report.managementApi.status='NOT_AVAILABLE';return report;}
  if(environment.NODE_TLS_REJECT_UNAUTHORIZED==='0'){report.managementApi.status='BLOCKED';report.managementApi.code='TLS_VERIFICATION_REQUIRED';return report;}
  const get=async path=>{
    try{
      const response=await send('https://api.supabase.com/v1/projects/'+TEST_RESOURCES.project+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization:`Bearer ${token}`}});
      if(!response.ok)return {status:'BLOCKED',httpStatus:response.status};
      return {status:'PASS',data:await response.json()};
    }catch{return {status:'BLOCKED',code:'MANAGEMENT_METADATA_UNAVAILABLE'};}
  };
  const [project,pooler]=await Promise.all([get(''),get('/config/database/pooler')]);
  report.managementApi.projectRead=project.status==='PASS'?{status:project.data?.id===TEST_RESOURCES.project||project.data?.ref===TEST_RESOURCES.project?'PASS':'FAIL'}:project;
  if(pooler.status==='PASS'){
    const rows=Array.isArray(pooler.data)?pooler.data:[];
    const matched=rows.some(row=>{
      try{const url=new URL(row.connection_string);return url.hostname===TEST_SESSION_POOLER_HOST&&url.port==='5432'&&decodeURIComponent(url.username)===`postgres.${TEST_RESOURCES.project}`&&url.pathname==='/postgres';}catch{return false;}
    });
    report.managementApi.poolerRead={status:'PASS',matchesReviewedSessionPooler:matched};
  }else report.managementApi.poolerRead=pooler;
  report.managementApi.tokenType=typeof token==='string'&&token.startsWith('sbp_fc')?'SCOPED_PAT_FORMAT':'SCOPES_NOT_PROVEN';
  report.managementApi.scopeAssurance='ONLY_TEST_METADATA_READS_CHECKED_EXCLUSIVE_SCOPE_REQUIRES_POLICY_REVIEW';
  return report;
}
