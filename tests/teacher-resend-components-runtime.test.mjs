import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compile } from './support/route-runtime.mjs';
import { component, elements, primitives, text } from './support/component-runtime.mjs';
const page=readFileSync(new URL('../components/workspace/brightpath-workspace.tsx',import.meta.url),'utf8');
const postSource=page.slice(page.indexOf('  async function post(payload:'),page.indexOf('  async function openReportLesson('));
// Main Admin-only screens live in the Admin module (Phase 4 portal separation).
const adminModule=readFileSync(new URL('../components/admin/main-admin-workspace.tsx',import.meta.url),'utf8');
const handlerSource=adminModule.slice(adminModule.indexOf('  async function resendActivationEmail('),adminModule.indexOf('  async function resetTeacherPassword('));
const apiSource=page.slice(page.indexOf('class ApiError'),page.indexOf('function StatusPill'));

test('actual Resend handler calls correct API/Teacher once and shows acceptance only after provider-confirmed response',async()=>{
  const calls=[],notices=[],busy=[];let resolve;
  const fetch=async(path,init)=>{calls.push({path,body:JSON.parse(init.body)});return new Promise(r=>{resolve=r;});};
  const {api}=compile(apiSource,{fetch},'return {api};');
  const deps={api,dataVersion:{current:0},localStorage:{setItem(){}},APP_MUTATION_SIGNAL:'qa',showNotice:(...v)=>notices.push(v),setActivationLinkBusy:v=>busy.push(v),teacherEmailLock:{current:false}};
  const post=compile(postSource,deps,'return post;');
  const resend=compile(handlerSource,{...deps,post},'return resendActivationEmail;');
  const first=resend({id:'qa-teacher'});await resend({id:'qa-teacher'});assert.equal(calls.length,1);assert.deepEqual(calls[0],{path:'/api/app',body:{action:'resend_activation_email',teacherId:'qa-teacher'}});assert.equal(notices.length,0);
  resolve(Response.json({ok:true,emailAccepted:true,emailType:'SIGN_IN',providerMessageId:'qa-message'}));await first;
  assert.equal(notices.length,1);assert.match(notices[0][0],/accepted by the provider/);assert.match(notices[0][0],/not yet verified/);assert.deepEqual(busy,['qa-teacher','']);assert.equal(deps.teacherEmailLock.current,false);
});
for(const status of [409,429,502,503])test(`actual Resend HTTP ${status}: no success notice, clear failure, retry unlocks`,async()=>{
  const notices=[];const {api}=compile(apiSource,{fetch:async()=>Response.json({error:'QA explicit failure'},{status})},'return {api};');
  const deps={api,dataVersion:{current:0},showNotice:(...v)=>notices.push(v),setActivationLinkBusy(){},teacherEmailLock:{current:false}};
  const post=compile(postSource,deps,'return post;');const resend=compile(handlerSource,{...deps,post},'return resendActivationEmail;');await resend({id:'qa-teacher'});
  assert.deepEqual(notices,[['QA explicit failure','error']]);assert.equal(deps.teacherEmailLock.current,false);
});

test('actual Teacher detail exposes Resend for pending and ACTIVE accounts, disables during sending, and hides for archived Teachers',()=>{
  const source=adminModule.slice(adminModule.indexOf('function TeacherDetail('),adminModule.indexOf('\nconst NO_SLOTS',adminModule.indexOf('function TeacherDetail(')+1));
  const render=component(source,{...primitives(source),useState:v=>[v,()=>{}],formatMalaysiaDateTime:()=>'',teacherStatusLabel:v=>v},'TeacherDetail');
  for(const status of ['PENDING_ACTIVATION','ACTIVE','DISABLED']) {
    const props={teacher:{id:'qa-teacher',english_name:'QA Teacher',status},data:{classes:[],classTeachers:[],teachers:[],history:[]},activationLinkBusy:true};
    const tree=render(props);const button=elements(tree).find(x=>x.type==='Button'&&x.props.onClick===props.resendActivationEmail&&/Sending|Resend Email/.test(text(x)));
    if(status==='DISABLED')assert.equal(button,undefined);else {assert.ok(button);assert.equal(button.props.disabled,true);}
  }
});

test('actual UI refuses a 2xx email response without explicit acceptance',async()=>{
  const notices=[];const {api}=compile(apiSource,{fetch:async()=>Response.json({ok:true,emailAccepted:false})},'return {api};');
  const deps={api,dataVersion:{current:0},showNotice:(...v)=>notices.push(v),setActivationLinkBusy(){},teacherEmailLock:{current:false}};
  const post=compile(postSource,deps,'return post;');const resend=compile(handlerSource,{...deps,post},'return resendActivationEmail;');await resend({id:'qa-teacher'});
  assert.equal(notices.length,1);assert.equal(notices[0][1],'error');assert.match(notices[0][0],/unconfirmed/);
});
