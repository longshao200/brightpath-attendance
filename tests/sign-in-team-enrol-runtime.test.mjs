import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {compile} from './support/route-runtime.mjs';
import {fixture,action} from './support/attendance-integrity-runtime.mjs';
import { LEGACY_PORTAL_DEPS } from './support/legacy-portal-context.mjs';
const read=path=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const strip=source=>source.replace(/^import .*;\n/gm,'').replace(/^export \{.*\}.*;\n/gm,'').replace(/^export /gm,'');
function auth(t,status='ACTIVE'){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec(`CREATE TABLE accounts(id TEXT,username TEXT,username_normalized TEXT,password_hash TEXT,password_salt TEXT,role TEXT,status TEXT,teacher_id TEXT,session_version INTEGER,updated_at TEXT);CREATE TABLE teachers(id TEXT,english_name TEXT,status TEXT,last_login_at TEXT,updated_at TEXT,zoom_scheduling_enabled INTEGER DEFAULT 1);CREATE TABLE auth_sessions(id TEXT,account_id TEXT,token_hash TEXT,session_version INTEGER,expires_at TEXT);CREATE TABLE classes(id TEXT,teacher_id TEXT,previous_teacher_id TEXT,status TEXT,updated_at TEXT);CREATE TABLE attendance_sessions(class_id TEXT,teacher_id TEXT);
 INSERT INTO teachers(id,english_name,status,last_login_at,updated_at) VALUES('bob','Bob','${status}',NULL,'2000-01-01');INSERT INTO accounts VALUES('bob','BOB','BOB','hash','salt','TEACHER','ACTIVE','bob',1,'2000-01-01');`);
 const db={prepare(sql){let values=[];return{bind(...args){values=args;return this;},async first(){return sqlite.prepare(sql).get(...values)??null;},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}};},async batch(rows){return Promise.all(rows.map(row=>row.run()));}};
 const deps={...LEGACY_PORTAL_DEPS,getDatabase:()=>db,env:{},randomToken:()=>crypto.randomUUID(),sha256:async token=>`sha:${token}`,hashPassword:async()=>({hash:'hash',salt:'salt'}),verifyPassword:async password=>password==='correct'};
 const server=compile(strip(read('lib/server-auth.ts')),deps,'return {getDb,getUser,createSession,normalizeUsername,ensureInitialAdmin,revokeCurrentSession};');
 const login=compile(strip(read('app/api/auth/login/route.ts')),{...deps,...server},'return POST;');
 const me=compile(strip(read('app/api/auth/me/route.ts')),server,'return GET;');
 return{sqlite,server,login:()=>login(new Request('https://fake.test/api/auth/login',{method:'POST',body:JSON.stringify({username:'BOB',password:'correct'})})),me:cookie=>me(new Request('https://fake.test/api/auth/me',{headers:{cookie}}))};
}
for(const status of ['ACTIVE','PENDING_ACTIVATION'])test(`real sign-in/session path ${status}: cookie is persisted, recognised and full identity agrees`,async t=>{
 const h=auth(t,status),response=await h.login();assert.equal(response.status,200);const cookie=response.headers.get('set-cookie');assert.match(cookie,/HttpOnly; Secure; SameSite=Lax/);const loginUser=(await response.json()).user;
 const me=await h.me(cookie.split(';')[0]);assert.equal(me.status,200);assert.deepEqual((await me.json()).user,loginUser);assert.equal(loginUser.id,'bob');assert.equal(loginUser.actorRole,'TEACHER');assert.equal(h.sqlite.prepare('SELECT status FROM teachers').get().status,'ACTIVE');
});
for(const status of ['DISABLED','ARCHIVED','missing'])test(`ineligible Teacher ${status}: login never issues an immediately rejected session`,async t=>{
 const h=auth(t,status);if(status==='missing')h.sqlite.exec('DELETE FROM teachers');const response=await h.login();assert.equal(response.status,403);assert.equal(response.headers.get('set-cookie'),null);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n,0);
});
test('session authentication rejects missing cookie, same-day expiry and revoked version without changing permissions',async t=>{
 const h=auth(t);const response=await h.login(),cookie=response.headers.get('set-cookie').split(';')[0];assert.equal((await h.me('')).status,401);
 h.sqlite.prepare('UPDATE auth_sessions SET expires_at=?').run(new Date(Date.now()-1000).toISOString());assert.equal((await h.me(cookie)).status,401);
 h.sqlite.prepare('UPDATE auth_sessions SET expires_at=?').run(new Date(Date.now()+60000).toISOString());h.sqlite.exec('UPDATE accounts SET session_version=2');assert.equal((await h.me(cookie)).status,401);
});
for(const teacher of ['alice','bob','admin','outsider'])test(`actual Enrol API ${teacher}: shared team/owner/Admin scope, confirmed roster, idempotent repeat`,async t=>{
 const h=fixture(t);h.sqlite.exec("UPDATE enrolments SET status='INACTIVE',ended_at='2000-01-01' WHERE student_id='qa-pending'");const run=compile(`async function run(user,body){${action('enrol_student')}}`,h.deps,'return run;');const user=teacher==='admin'?{id:'admin',role:'MAIN_ADMIN',teacherId:null}:h.teacher(teacher);
 const response=await run(user,{classId:'qa-class',studentId:'qa-pending'}).catch(error=>{if(error instanceof Response)return error;throw error;});if(teacher==='outsider'){assert.equal(response.status,403);assert.equal(h.sqlite.prepare("SELECT status FROM enrolments WHERE student_id='qa-pending'").get().status,'INACTIVE');return;}
 assert.equal(response.status,200);const result=await response.json();assert.equal(result.ok,true);assert.equal(result.studentMemberships[0].id,'qa-pending');assert.equal(result.studentMemberships[0].classes,'QA Class');assert.equal(result.studentMemberships[0].active_enrolment_count,1);assert.equal(result.rosterCount,3);assert.ok(result.roster.some(row=>row.student_id==='qa-pending'));assert.equal((await run(user,{classId:'qa-class',studentId:'qa-pending'})).status,200);assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM enrolments WHERE student_id='qa-pending'").get().n,1);
});
for(const change of ['team','class','student'])test(`Enrol write rechecks ${change} after initial authorization`,async t=>{
 const h=fixture(t);h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-pending'");const prepare=h.db.prepare.bind(h.db);let changed=false;
 h.db.prepare=sql=>{if(!changed&&sql.includes('INSERT INTO enrolments')){changed=true;h.sqlite.exec(change==='team'?"DELETE FROM class_teachers WHERE teacher_id='bob'":change==='class'?"UPDATE classes SET status='ARCHIVED'":"UPDATE students SET status='ARCHIVED' WHERE id='qa-pending'");}return prepare(sql);};
 const run=compile(`async function run(user,body){${action('enrol_student')}}`,h.deps,'return run;');const response=await run(h.teacher('bob'),{classId:'qa-class',studentId:'qa-pending'});assert.equal(response.status,409);assert.equal(h.sqlite.prepare("SELECT status FROM enrolments WHERE student_id='qa-pending'").get().status,'INACTIVE');
});

test('Main Admin cookie/session path remains available with no linked Teacher',async t=>{
 const h=auth(t);h.sqlite.exec("UPDATE accounts SET role='MAIN_ADMIN',teacher_id=NULL");const response=await h.login();assert.equal(response.status,200);const me=await h.me(response.headers.get('set-cookie').split(';')[0]);const actual=(await me.json()).user;assert.equal(actual.role,'MAIN_ADMIN');assert.equal(actual.actorRole,'MAIN_ADMIN');assert.equal(actual.teacherId,null);
});
test('missing Teacher link fails sign-in before issuing a cookie',async t=>{
 const h=auth(t);h.sqlite.exec('UPDATE accounts SET teacher_id=NULL');assert.equal((await h.login()).status,403);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n,0);
});
for(const mode of ['FIXED','TEAM'])test(`${mode} Enrol preserves scheduled responsibility and historical Attendance`,async t=>{
 const h=fixture(t);h.sqlite.prepare('UPDATE class_weekly_slots SET assignment_mode=?').run(mode);h.sqlite.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-pending'");const before=h.sqlite.prepare('SELECT * FROM attendance_records').all(),lessons=h.sqlite.prepare('SELECT * FROM lesson_instances').all();const run=compile(`async function run(user,body){${action('enrol_student')}}`,h.deps,'return run;');assert.equal((await run(h.teacher('bob'),{classId:'qa-class',studentId:'qa-pending'})).status,200);assert.deepEqual(h.sqlite.prepare('SELECT * FROM attendance_records').all(),before);assert.deepEqual(h.sqlite.prepare('SELECT * FROM lesson_instances').all(),lessons);assert.equal(h.sqlite.prepare('SELECT teacher_id FROM classes').get().teacher_id,'alice');
});
test('Enrol legacy owner remains allowed without team membership; Substitute/slot-only and Admin Teacher View cannot bypass Class access',async t=>{
 const h=fixture(t);h.sqlite.exec("DELETE FROM class_teachers WHERE teacher_id='alice';UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-pending';UPDATE lesson_instances SET substitute_teacher_id='outsider';INSERT INTO class_slot_teachers(slot_id,teacher_id) VALUES('qa-slot','outsider')");const run=compile(`async function run(user,body){${action('enrol_student')}}`,h.deps,'return run;');assert.equal((await run(h.teacher('alice'),{classId:'qa-class',studentId:'qa-pending'})).status,200);await assert.rejects(()=>run({...h.teacher('outsider'),actorRole:'MAIN_ADMIN'},{classId:'qa-class',studentId:'qa-pending'}),error=>error instanceof Response && error.status===403);
});

for(const change of ["UPDATE accounts SET status='DISABLED'","UPDATE teachers SET status='DISABLED'","DELETE FROM auth_sessions"])test(`returning session rejects revocation: ${change}`,async t=>{
 const h=auth(t),login=await h.login(),cookie=login.headers.get('set-cookie').split(';')[0];h.sqlite.exec(change);assert.equal((await h.me(cookie)).status,401);
});
test('sign out deletes the exact session and clears the secure HttpOnly cookie without extending expiry',async t=>{
 const h=auth(t),login=await h.login(),cookie=login.headers.get('set-cookie').split(';')[0];
 const response=await h.server.revokeCurrentSession(new Request('https://fake.test',{headers:{cookie}}));assert.match(response,/HttpOnly; Secure; SameSite=Lax; Max-Age=0/);assert.equal((await h.me(cookie)).status,401);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM auth_sessions').get().n,0);
});
test('restored Admin Teacher View validates the signed exact Teacher context without granting Admin scope',async t=>{
 const h=auth(t);h.sqlite.exec("UPDATE accounts SET role='MAIN_ADMIN',teacher_id=NULL");const login=await h.login(),cookie=login.headers.get('set-cookie').split(';')[0],token=cookie.slice(cookie.indexOf('=')+1);
 const view=await h.me(`${cookie}; brightpath_teacher_view=bob.sha:${token}:bob:teacher-view`);const identity=(await view.json()).user;assert.equal(identity.role,'TEACHER');assert.equal(identity.actorRole,'MAIN_ADMIN');assert.equal(identity.teacherId,'bob');
 const invalid=await h.me(`${cookie}; brightpath_teacher_view=bob.invalid`);assert.equal((await invalid.json()).user.role,'MAIN_ADMIN');
});
test('restoring a valid session never renews its fixed expiry or issues a replacement cookie',async t=>{
 const h=auth(t),login=await h.login(),cookie=login.headers.get('set-cookie').split(';')[0],before=h.sqlite.prepare('SELECT expires_at,session_version,token_hash FROM auth_sessions').get();
 const restored=await h.me(cookie);assert.equal(restored.status,200);assert.equal(restored.headers.get('set-cookie'),null);assert.deepEqual(h.sqlite.prepare('SELECT expires_at,session_version,token_hash FROM auth_sessions').get(),before);
});
