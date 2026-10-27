const codes=new Set(['INPUT_REJECTED','CF_ACCESS_DENIED','CF_NOT_FOUND','CF_HTTP_FAILED','CF_TRANSPORT_FAILED','CF_RESPONSE_INVALID',
  'WORKER_PUBLIC','EXISTING_SECRET','PLACEHOLDER_MISMATCH','DB_CONNECT_FAILED','DB_AUTH_FAILED','DB_TLS_FAILED','DB_QUERY_FAILED',
  'DB_IDENTITY_REJECTED','SECRET_METADATA_MISMATCH','PG_DRIVER_UNAVAILABLE','UNKNOWN_SETUP_FAILURE']);
const stages=new Set(['input','cf_worker_access','cf_secret_inventory','cf_worker_content','db_connect','db_read','cf_secret_write','cf_secret_verify',
  'runtime_material','admin_initialize','unknown']);
const transports=new Set(['ENOTFOUND','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH','ECONNREFUSED','ECONNRESET','ETIMEDOUT',
  'CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT']);
const tlsCodes=new Set(['CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT']);
export function sanitizedBackendTls(row){
  return {rowPresent:typeof row?.tls_row_present==='boolean'?row.tls_row_present:null,
    backendSsl:row?.tls===true?'TRUE':row?.tls===false?'FALSE':'NULL',
    version:['TLSv1','TLSv1.1','TLSv1.2','TLSv1.3'].includes(row?.tls_version)?row.tls_version:null};
}
export class SafeTestSetupError extends Error {
  constructor(code,stage,detail={}) {
    super(codes.has(code)?code:'UNKNOWN_SETUP_FAILURE');
    this.stage=stages.has(stage)?stage:'unknown';
    if(Number.isInteger(detail.httpStatus)&&detail.httpStatus>=100&&detail.httpStatus<=599)this.httpStatus=detail.httpStatus;
    const transport=detail.transportCode;
    if(transports.has(transport))this.transportCode=transport;
    if(['28P01','28000','42501','3D000','42P01','42704'].includes(detail.sqlstate))this.sqlstate=detail.sqlstate;
    const checkNames=['receiptPresent','setupRole','database','project','plan','backendTls','runtimeLogin','setupRead','executorSecure','allRls','policyCount'];
    if(code==='DB_IDENTITY_REJECTED'&&detail.checks)this.checks=Object.fromEntries(checkNames.filter(name=>typeof detail.checks[name]==='boolean').map(name=>[name,detail.checks[name]?'PASS':'FAIL']));
    if(code==='DB_IDENTITY_REJECTED'&&detail.backendTls)this.backendTls=sanitizedBackendTls(detail.backendTls);
    this.secretWriteAttempted=false;this.secretInstalled=false;
  }
  diagnostic(){return {code:this.message,stage:this.stage,...(this.httpStatus?{httpStatus:this.httpStatus}:{}),
    ...(this.transportCode?{transportCode:this.transportCode}:{}),...(this.sqlstate?{sqlstate:this.sqlstate}:{}),...(this.checks?{checks:this.checks}:{}),...(this.backendTls?{backendTls:this.backendTls}:{})};}
}
export function safeSetupError(error,stage) {
  if(error instanceof SafeTestSetupError)return error;
  const transport=error?.cause?.code??error?.code;
  const sqlstate=error?.code;
  const code=stage==='input'?'INPUT_REJECTED':tlsCodes.has(transport)?'DB_TLS_FAILED':
    ['28P01','28000'].includes(sqlstate)?'DB_AUTH_FAILED':stage.startsWith('cf_')?'CF_TRANSPORT_FAILED':
      stage==='db_connect'?'DB_CONNECT_FAILED':['db_read','runtime_material','admin_initialize'].includes(stage)?'DB_QUERY_FAILED':'UNKNOWN_SETUP_FAILURE';
  return new SafeTestSetupError(code,stage,{transportCode:transport,sqlstate});
}
export function cloudflareHttpError(status,stage){
  return new SafeTestSetupError([401,403].includes(status)?'CF_ACCESS_DENIED':status===404?'CF_NOT_FOUND':'CF_HTTP_FAILED',stage,{httpStatus:status});
}
