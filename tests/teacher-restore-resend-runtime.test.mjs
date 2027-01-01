import { appRouteSource } from './support/app-source.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { compile } from './support/route-runtime.mjs';
import { randomToken, sha256 } from '../lib/password-security.mjs';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const route = await appRouteSource();
const service = await read('lib/teacher-access-email.ts');
const mail = await read('lib/email-notifications.ts');
const activateSource = await read('app/api/auth/activate/route.ts');
const strip = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const runtime = { ENVIRONMENT:'staging', RESEND_API_KEY:'fake-only', NOTIFICATION_FROM_EMAIL:'qa@example.test', APP_BASE_URL:'https://qa.example.test' };

async function harness(t, pg = false) {
  const sqlite = pg ? null : new DatabaseSync(':memory:');
  const postgres = pg ? new PGlite() : null;
  t.after(async () => pg ? postgres.close() : sqlite.close());
  const directory = pg ? 'drizzle-postgres' : 'drizzle';
  if (pg) await postgres.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  else sqlite.exec('PRAGMA foreign_keys=ON');
  for (const name of (await readdir(new URL(`../${directory}/`, import.meta.url))).filter(x=>x.endsWith('.sql')).sort()) {
    const sql = await read(`${directory}/${name}`); if (pg) await postgres.exec(sql); else sqlite.exec(sql);
  }
  if (pg) await postgres.exec('SET search_path TO brightpath, public');
  const exec = async (sql, values=[]) => {
    if (pg) {
      let i=0; const result=await postgres.query(sql.replace(/\?/g,()=>`$${++i}`),values);
      return {results:result.rows,meta:{changes:result.affectedRows ?? result.rows.length}};
    }
    const q=sqlite.prepare(sql); return q.columns().length ? {results:q.all(...values),meta:{changes:0}} : {results:[],meta:{changes:Number(q.run(...values).changes)}};
  };
  // Serialize local transactions, matching the application's transactional batch.
  let queue=Promise.resolve();
  const db={prepare(sql){let values=[];return{bind(...v){values=v;return this;},first:async()=> (await exec(sql,values)).results[0] ?? null,all:()=>exec(sql,values),run:()=>exec(sql,values)};},
    batch(statements){const job=queue.then(async()=>{await exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());await exec('COMMIT');return rows;}catch(e){await exec('ROLLBACK');throw e;}});queue=job.catch(()=>{});return job;}};
  const messages=[];let provider=async()=>Response.json({id:'qa-message'});let now=new Date();const environment={...runtime};let actor={id:'qa-admin',role:'MAIN_ADMIN'};
  const {stagingEmailConfiguration}=compile(strip(mail),{},'return {stagingEmailConfiguration};');
  const svc=compile(strip(service),{randomToken,sha256,stagingEmailConfiguration,fetch:async(url,init)=>{messages.push({url,init,body:JSON.parse(init.body)});return provider();}},'return {sendTeacherAccessEmail,restoreTeacherAccess,TeacherEmailError};');
  const post=compile(strip(route),{...svc,sendTeacherAccessEmail:(db,env,id)=>svc.sendTeacherAccessEmail(db,env,id,now),getDb:()=>db,requireUser:async()=>actor,env:environment},'return POST;');
  const activate=compile(strip(activateSource),{getDb:()=>db,sha256,normalizeUsername:v=>v.toUpperCase(),hashPassword:async()=>({hash:'qa-new-hash',salt:'qa-new-salt'})},'return POST;');
  const call=async body=>{const response=await post(new Request('https://wrong-origin.example/api/app',{method:'POST',body:JSON.stringify(body)}));return{status:response.status,body:await response.json(),retryAfter:response.headers.get('Retry-After')};};
  const activateCall=async token=>{const response=await activate(new Request('https://qa.example.test/api/auth/activate',{method:'POST',body:JSON.stringify({token,username:'qa-login',password:'qa-password'})}));return{status:response.status,body:await response.json()};};
  return {db,exec,messages,call,activateCall,environment,provider:fn=>{provider=fn;},tick:()=>{now=new Date(now.getTime()+31_000);},actor:value=>{actor=value;}};
}
const resend={action:'resend_activation_email',teacherId:'qa-teacher'};
const seed=async h=>h.exec("INSERT INTO teachers(id,english_name,email,status) VALUES('qa-teacher','QA Teacher','qa-teacher@example.test','PENDING_ACTIVATION')");
const tokenFrom=h=>new URL(h.messages.at(-1).body.text.match(/https:\/\/\S+/)[0]).searchParams.get('token');

for (const pg of [false,true]) test(`${pg?'PostgreSQL':'SQLite'}: first invitation → Archive rejects → Restore → Resend activates same identity`,async t=>{
  const h=await harness(t,pg);await seed(h);
  let r=await h.call(resend);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.providerMessageId,'qa-message');const old=tokenFrom(h);
  assert.equal((await h.call({action:'remove_teacher',teacherId:'qa-teacher',confirmed:true})).status,200);
  assert.equal((await h.call(resend)).status,409);assert.equal(h.messages.length,1);assert.equal((await h.activateCall(old)).status,400);
  r=await h.call({action:'restore_teacher',teacherId:'qa-teacher'});assert.equal(r.body.teacherStatus,'PENDING_ACTIVATION');h.tick();
  r=await h.call(resend);assert.equal(r.status,200);assert.equal(h.messages.at(-1).body.to[0],'qa-teacher@example.test');assert.match(h.messages.at(-1).body.text,/https:\/\/qa.example.test\/activate/);
  const fresh=tokenFrom(h);assert.notEqual(fresh,old);assert.equal((await h.activateCall(old)).status,400);assert.equal((await h.activateCall(fresh)).status,200);assert.equal((await h.activateCall(fresh)).status,400);
  assert.equal((await h.exec("SELECT COUNT(*) n FROM accounts WHERE teacher_id='qa-teacher'")).results[0].n,1);
});

for(const pg of [false,true]) test(`${pg?'PostgreSQL':'SQLite'}: existing login restores ACTIVE and original Class/team/history without changing credentials; Resend sends sign-in only`,async t=>{
  const h=await harness(t,pg);await seed(h);
  await h.exec("UPDATE teachers SET status='ACTIVE' WHERE id='qa-teacher'");
  await h.exec("INSERT INTO accounts(id,username,username_normalized,password_hash,password_salt,role,status,teacher_id,session_version) VALUES('qa-account','qa-login','QA-LOGIN','unchanged-hash','unchanged-salt','TEACHER','ACTIVE','qa-teacher',4)");
  await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,location) VALUES('qa-class','QA Class','Math','qa-teacher',1,'2026-10-12','10:00','11:00','Room')");
  await h.exec("INSERT INTO class_teachers(class_id,teacher_id) VALUES('qa-class','qa-teacher')");
  await h.exec("INSERT INTO lesson_instances(id,class_id,teacher_id,type,lesson_date,start_time,end_time) VALUES('qa-lesson','qa-class','qa-teacher','REGULAR','2026-10-01','10:00','11:00')");
  await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,status,lesson_note,expires_at) VALUES('qa-session','qa-lesson','qa-class','qa-teacher','qa-hash','qa-code','CLOSED','Original note','2026-10-01T04:00:00Z')");
  const history=(await h.exec('SELECT * FROM attendance_sessions')).results,team=(await h.exec('SELECT * FROM class_teachers')).results;
  await h.call({action:'remove_teacher',teacherId:'qa-teacher',confirmed:true});
  let r=await h.call({action:'restore_teacher',teacherId:'qa-teacher'});assert.equal(r.body.accountStatus,'ACTIVE');
  r=await h.call(resend);assert.equal(r.body.emailType,'SIGN_IN');assert.match(h.messages[0].body.text,/existing username and password/);assert.doesNotMatch(h.messages[0].body.text,/activate|reset-teacher|token=/);
  assert.equal((await h.exec('SELECT teacher_id FROM classes')).results[0].teacher_id,'qa-teacher');assert.deepEqual((await h.exec('SELECT * FROM class_teachers')).results,team);assert.deepEqual((await h.exec('SELECT * FROM attendance_sessions')).results,history);
  const account=(await h.exec('SELECT * FROM accounts')).results[0];assert.equal(account.password_hash,'unchanged-hash');assert.equal(account.password_salt,'unchanged-salt');assert.equal(account.session_version,5);assert.equal(account.status,'ACTIVE');
  // A legacy restored pending row cannot use activation to overwrite its account.
  await h.exec("UPDATE teachers SET status='PENDING_ACTIVATION'");await h.exec("INSERT INTO activation_tokens(id,teacher_id,token_hash,expires_at) VALUES('legacy','qa-teacher',?,?)",[await sha256('legacy-token'),new Date(Date.now()+86400000).toISOString()]);
  assert.equal((await h.activateCall('legacy-token')).status,409);assert.equal((await h.exec('SELECT password_hash FROM accounts')).results[0].password_hash,'unchanged-hash');
});

test('provider rejection, missing message ID and transport failure never claim success; retry reuses identity and preserves prior valid invitation',async t=>{
  const h=await harness(t);await seed(h);await h.call(resend);const original=tokenFrom(h);
  for(const response of [()=>Response.json({error:'fake'},{status:503}),()=>Response.json({}),()=>{throw new Error('fake transport');}]) {
    h.tick();h.provider(response);const r=await h.call(resend);assert.equal(r.status,502);assert.equal(r.body.emailAccepted,false);assert.ok(r.body.code);assert.equal((await h.exec('SELECT COUNT(*) n FROM teachers')).results[0].n,1);
    assert.equal((await h.exec('SELECT used_at FROM activation_tokens WHERE token_hash=?',[await sha256(original)])).results[0].used_at,null);
  }
  h.tick();h.provider(()=>Response.json({id:'qa-retry'}));assert.equal((await h.call(resend)).body.providerMessageId,'qa-retry');assert.equal((await h.exec('SELECT COUNT(*) n FROM accounts')).results[0].n,0);
});

test('parallel clicks, cooldown and provider 429 are durable and retryable without duplicate sends',async t=>{
  const h=await harness(t);await seed(h);let resolve;h.provider(()=>new Promise(r=>{resolve=r;}));
  const first=h.call(resend);while(!resolve)await new Promise(r=>setImmediate(r));assert.equal((await h.call(resend)).status,429);h.tick();assert.equal((await h.call(resend)).status,429);assert.equal(h.messages.length,1);
  resolve(Response.json({id:'qa-first'}));assert.equal((await first).status,200);
  h.provider(()=>Response.json({error:'limited'},{status:429}));const limited=await h.call(resend);assert.equal(limited.status,429);assert.equal(limited.retryAfter,'30');assert.equal((await h.call(resend)).status,429);
  h.tick();h.provider(()=>Response.json({id:'qa-next'}));assert.equal((await h.call(resend)).status,200);
});

test('first invitation provider failure returns saved Teacher plus explicit failure; repeating create is rejected',async t=>{
  const h=await harness(t);h.provider(()=>Response.json({},{status:500}));
  const body={action:'add_teacher',englishName:'QA Teacher',email:'qa-new@example.test'};const r=await h.call(body);assert.equal(r.status,201);assert.equal(r.body.activationEmailSent,false);assert.match(r.body.emailError,/rejected/);assert.ok(r.body.teacherId);assert.equal((await h.call(body)).status,409);
});

test('permission, invalid email, missing configuration/schema and expired activation fail without sending',async t=>{
  const h=await harness(t);await seed(h);h.actor({id:'teacher',role:'TEACHER'});assert.equal((await h.call(resend)).status,403);h.actor({id:'admin',role:'MAIN_ADMIN'});
  await h.exec("UPDATE teachers SET email='bad'");assert.equal((await h.call(resend)).status,400);await h.exec("UPDATE teachers SET email='qa@example.test'");h.environment.RESEND_API_KEY="";assert.equal((await h.call(resend)).status,503);h.environment.RESEND_API_KEY="fake-only";await h.exec("DROP TABLE teacher_access_email_attempts");assert.equal((await h.call(resend)).status,503);assert.equal(h.messages.length,0);
  await h.exec("INSERT INTO activation_tokens(id,teacher_id,token_hash,expires_at) VALUES('expired','qa-teacher',?,?)",[await sha256('expired'),new Date(Date.now()-60_000).toISOString()]);assert.equal((await h.activateCall('expired')).status,400);
});
