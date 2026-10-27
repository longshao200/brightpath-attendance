import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { TEST_RESOURCES } from '../lib/test-resource-boundaries.mjs';
import { TEST_SESSION_POOLER_HOST } from './bootstrap-test-database.mjs';

// Same fixed Session Pooler reviewed for Test bootstrap; never auto-fallback.
export function testSetupTarget(environment,role='postgres') {
  if(environment.ENVIRONMENT&&environment.ENVIRONMENT!=='test')throw Error('TEST_ENVIRONMENT_REQUIRED');
  if(!['postgres',TEST_RESOURCES.role].includes(role))throw Error('TEST_SETUP_ROLE_REJECTED');
  const mode=environment.TEST_DATABASE_CONNECTION_MODE??'direct';
  if(!['direct','session-pooler'].includes(mode))throw Error('TEST_CONNECTION_MODE_REJECTED');
  return {mode,host:mode==='direct'?TEST_RESOURCES.host:TEST_SESSION_POOLER_HOST,
    user:mode==='direct'?role:`${role}.${TEST_RESOURCES.project}`,port:5432,database:'postgres'};
}
export function testSetupTls(environment,host) {
  if(environment.NODE_TLS_REJECT_UNAUTHORIZED==='0'||Object.keys(environment).some(key=>/^PG/i.test(key)))throw Error('TEST_SETUP_TLS_OR_AMBIENT_OPTIONS_REJECTED');
  const target=testSetupTarget(environment);
  if(host!==target.host)throw Error('TEST_SETUP_HOST_REJECTED');
  const ssl={rejectUnauthorized:true,servername:host,minVersion:'TLSv1.2'};
  if(target.mode==='session-pooler'){
    try {
      if(typeof environment.TEST_DATABASE_CA_FILE!=='string'||!environment.TEST_DATABASE_CA_FILE)throw Error('TEST_POOLER_CA_REQUIRED');
      const ca=readFileSync(environment.TEST_DATABASE_CA_FILE,'utf8');
      if(ca.length>65536||!/^\s*-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/.test(ca))throw Error('INVALID');
      const cert=new X509Certificate(ca);
      if(!cert.ca||Date.parse(cert.validFrom)>Date.now()||Date.parse(cert.validTo)<=Date.now())throw Error('INVALID');
      ssl.ca=ca;
    } catch(error){throw Error(error.message==='TEST_POOLER_CA_REQUIRED'?'TEST_POOLER_CA_REQUIRED':'TEST_POOLER_CA_INVALID');}
  }
  return ssl;
}
export function testSetupConnectionOptions(environment,urlValue,role='postgres') {
  const target=testSetupTarget(environment,role);let url;
  try{url=new URL(urlValue);}catch{throw Error('TEST_SETUP_CONNECTION_REQUIRED');}
  if(environment.ENVIRONMENT&&environment.ENVIRONMENT!=='test'||!['postgres:','postgresql:'].includes(url.protocol)
    ||url.hostname!==target.host||url.port!=='5432'||decodeURIComponent(url.username)!==target.user||url.pathname!=='/postgres'
    ||!url.password||url.search||url.hash)throw Error('TEST_SETUP_CONNECTION_IDENTITY_REJECTED');
  const password=decodeURIComponent(url.password);if(!password||password.includes('\0'))throw Error('TEST_SETUP_PASSWORD_REJECTED');
  return {host:target.host,port:5432,database:'postgres',user:target.user,password,ssl:testSetupTls(environment,target.host),connectionTimeoutMillis:10000,query_timeout:10000};
}
export function testSetupOperatorUrl(environment) {
  const explicit=environment.TEST_SIGNING_KEY_INSTALL_DATABASE_URL??environment.TEST_DATABASE_URL;
  if(environment.TEST_SIGNING_KEY_INSTALL_DATABASE_URL&&environment.TEST_DATABASE_URL&&environment.TEST_SIGNING_KEY_INSTALL_DATABASE_URL!==environment.TEST_DATABASE_URL)throw Error('TEST_SETUP_AMBIGUOUS_CONNECTION');
  if(explicit){testSetupConnectionOptions(environment,explicit);return new URL(explicit);}
  const password=environment.TEST_BOOTSTRAP_PASSWORD??environment.SUPABASE_DB_PASSWORD;
  if(typeof password!=='string'||!password)throw Error('TEST_SETUP_DATABASE_PASSWORD_REQUIRED');
  const target=testSetupTarget(environment);const url=new URL(`postgresql://${target.host}:5432/postgres`);
  url.username=target.user;url.password=password;return url;
}
