// Actual Home + reusable bulk list + real migrated local SQLite APIs. Loopback only.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import postcss from 'postcss';import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';
import {studentFixture} from '../tests/support/student-removal-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/student-bulk-reconcile-evidence`,cleanups=[],samples=[],errors=[];
await mkdir(out,{recursive:true});
try{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home/>);`,resolveDir:root,loader:'tsx'},plugins:[{name:'pdf-worker-url',setup(build){build.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'pdf-worker',namespace:'fixture-worker'}));build.onLoad({filter:/.*/,namespace:'fixture-worker'},()=>({contents:'export default "/pdf-worker.mjs";',loader:'js'}));}}],bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',headless:true,args:['--no-sandbox']});cleanups.push(()=>browser.close());
 for(const role of ['MAIN_ADMIN','TEACHER'])for(const sample of [...['enrol','remove','archive','permanent','enrol-list','class-list','archive-list','manage-roster'].map(list=>({list,n:63})),...['enrol','remove','archive','permanent'].map(list=>({list,n:1}))]){
  const {list,n}=sample,mode=list==='enrol-list'?'enrol':['class-list','manage-roster'].includes(list)?'remove':list==='archive-list'?'permanent':list;
  const after=[];const h=await studentFixture({after:fn=>after.push(fn)});await h.seed(n,mode!=='enrol');const actor={id:role==='MAIN_ADMIN'?'qa-admin':'qa-teacher',role,teacherId:role==='TEACHER'?'qa-teacher':null};h.actor(actor);if(list==='archive-list')await h.call({action:'bulk_students',mode:'archive',studentIds:Array.from({length:n},(_,i)=>`qa-student-${i}`),compact:true});
  let posts=0,lastPermanentBody,statusReads=0;
  const faultCase=list==='archive'&&n===63&&role==='MAIN_ADMIN';
  const server=createServer(async(req,res)=>{try{
   if(req.url==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
   if(req.url==='/style.css'){res.setHeader('content-type','text/css');res.end(css);return;}
   if(req.url.startsWith('/api/')){
    let response;
    if(req.method==='POST'){
     const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
     if(['bulk_students','bulk_permanent_remove_students'].includes(body.action))posts++;if(body.action==='bulk_permanent_remove_students')lastPermanentBody=body;
     const start=performance.now();response=await h.call(body);const apiMs=performance.now()-start;
     if(faultCase&&body.action==='bulk_students')response={status:503,body:{error:'Local QA lost committed response'}};
     if(faultCase&&body.action==='student_bulk_status'&&++statusReads<=6)response={status:503,body:{error:'Local QA temporary status outage'}};
     if(['bulk_students','bulk_permanent_remove_students'].includes(body.action)){samples.push({role,mode,list,n:body.studentIds.length,api_ms:+apiMs.toFixed(2)});await new Promise(r=>setTimeout(r,body.studentIds.length===31?350:200));}
    }else if(req.url.startsWith('/api/app')){response=await h.get();response.body.user={...response.body.user,...actor,username:actor.id};}
    else response={status:200,body:{connected:false,items:[],classes:[],teachers:[],classTeachers:[]}};
    res.writeHead(response.status,{'content-type':'application/json'});res.end(JSON.stringify(response.body));return;
   }
   res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
  }catch(e){errors.push(e.stack);res.statusCode=500;res.end(JSON.stringify({error:'Local QA error'}));}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;cleanups.push(()=>server.listening?new Promise(r=>server.close(r)):undefined);
  const ctx=await browser.newContext({viewport:{width:1440,height:1000}});await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);
  let listRoot=page;
  if(['class-list','enrol-list','manage-roster'].includes(list)){
    await page.getByRole('button',{name:role==='TEACHER'?'My Classes':'Classes',exact:true}).first().click();await page.getByRole('button',{name:'Open Class Detail',exact:true}).first().click();
    if(list==='class-list'){await page.getByRole('button',{name:/View all .*students/i}).click();listRoot=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:/Current Students/})});}
    else {await page.getByRole('button',{name:'Enrol Student',exact:true}).click();listRoot=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'Enrol Student',exact:true})});listRoot=listRoot.getByRole('group',{name:list==='manage-roster'?'Current Class roster':'Students available for enrolment',exact:true});}
  }else{
    await page.getByRole('button',{name:'Students',exact:true}).first().click();
    if(list==='archive-list'){const toggle=page.getByRole('button',{name:/Archived Students \(63\)/});await toggle.click();listRoot=toggle.locator('xpath=..');}
  }
  await listRoot.getByRole('checkbox',{name:'Select Students on this page',exact:true}).check();
  const retained=listRoot.getByRole('checkbox',{name:'Select qa-retained',exact:true});if(await retained.count())await retained.uncheck();
  if(n>25){
    await listRoot.getByRole('button',{name:'Next',exact:true}).click();await listRoot.getByRole('checkbox',{name:'Select Students on this page',exact:true}).check();
    await listRoot.getByRole('button',{name:'Next',exact:true}).click();await listRoot.getByRole('checkbox',{name:'Select Students on this page',exact:true}).check();
  }
  await listRoot.getByText(`${n} selected across this filtered list`,{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(350);if(n===63)await page.screenshot({path:`${out}/${role}-${list}-mobile-selected.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(350);
  const label={enrol:'Enrol to Class',remove:'Remove from Class',archive:'Archive',permanent:'Permanent Remove'}[mode];
  await listRoot.getByRole('button',{name:label,exact:true}).click();const dialog=page.getByRole('alertdialog');
  if(['enrol','remove'].includes(mode)&&!(await dialog.getByRole('combobox').isDisabled())){await dialog.getByRole('combobox').click();await page.getByRole('option',{name:'QA Class',exact:true}).click();}
  await page.evaluate(()=>{
   window.qaFeedback=null;window.qaProgress=[];let start;
   document.addEventListener('click',e=>{if(e.target.closest('[role="alertdialog"]')&&e.target.closest('button')&&!e.target.closest('button').textContent.includes('Cancel'))start=performance.now();},true);
   const observer=new MutationObserver(()=>{for(const el of document.querySelectorAll('[role="status"]')){if(el.textContent.includes('Processing')){window.qaProgress.push(el.textContent);if(window.qaFeedback===null&&start!==undefined)requestAnimationFrame(()=>{if(window.qaFeedback===null)window.qaFeedback=performance.now()-start;});}}});observer.observe(document.body,{subtree:true,childList:true,characterData:true});
  });
  await dialog.getByRole('button',{name:label,exact:true}).click();await page.waitForFunction(()=>window.qaFeedback!==null).catch(async e=>{console.log('feedback_debug',await page.evaluate(()=>({progress:window.qaProgress,text:document.body.innerText})));await page.screenshot({path:`${out}/feedback-debug.png`});throw e;});const feedback=await page.evaluate(()=>window.qaFeedback);assert.ok(feedback<100,`${role}/${mode}: ${feedback}ms`);
  if(n===63)await page.screenshot({path:`${out}/${role}-${list}-desktop-processing.png`});
  if(faultCase){await page.getByText('Automatic verification continues in the background.',{exact:true}).waitFor();await page.screenshot({path:`${out}/MAIN_ADMIN-archive-pending.png`});await page.getByRole('button',{name:'Reports',exact:true}).first().click();await page.waitForFunction(id=>localStorage.getItem(`brightpath:student-bulk-operation-v2:${id}`)===null,actor.id);await page.getByRole('button',{name:'Students',exact:true}).first().click();assert.ok(statusReads>3);assert.equal(await page.getByRole('button',{name:'Retry incomplete Students',exact:true}).count(),0);samples.push({role,mode,n,background_after_list_unmount:'PASS',statusReads,posts});}
  await dialog.waitFor({state:'hidden'});await page.waitForTimeout(250);assert.equal(posts,n===1||['archive','permanent'].includes(mode)?1:2);assert.equal(await page.getByRole('button',{name:/Check result|previous result/}).count(),0);
  const progress=await page.evaluate(()=>window.qaProgress);assert.ok(progress.some(s=>s.includes(`0 / ${n}`)));if(n===63&&['enrol','remove'].includes(mode))assert.ok(progress.some(s=>/Completed (31|32) \/ 63/.test(s)),JSON.stringify(progress));
  if(mode==='permanent')assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,1);
  samples.push({role,mode,list,n,feedback_to_next_paint_ms:+feedback.toFixed(2),posts,progress});
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(350);if(n===63)await page.screenshot({path:`${out}/${role}-${list}-mobile-completed.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(list==='permanent'&&n===63){
    const saved={accountId:actor.id,scope:'students:active',mode:'permanent',classId:'',total:n,batches:[{operationId:lastPermanentBody.operationId,studentIds:lastPermanentBody.studentIds,state:'unconfirmed',results:[]}]};
    await page.evaluate(saved=>localStorage.setItem(`brightpath:student-bulk-operation-v2:${saved.accountId}`,JSON.stringify(saved)),saved);
    const before=posts;await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(350);await page.reload();await page.getByRole('button',{name:'Students',exact:true}).first().click();
    await page.waitForFunction(id=>localStorage.getItem(`brightpath:student-bulk-operation-v2:${id}`)===null,actor.id);
    assert.equal(posts,before);samples.push({role,mode,list,n,reload_read_only_recovery:'PASS',new_destructive_requests:0});
  }
  await ctx.close();await new Promise(r=>server.close(r));for(const fn of after.reverse())await fn();
 }
 assert.deepEqual(errors,[]);await writeFile(`${out}/browser-evidence.json`,JSON.stringify({environment:'LOCAL Node/SQLite actual API + Home React + Chromium; 200/350ms artificial response delay exposes processing UI and is excluded from api_ms. No staging or provider I/O.',samples,errors},null,2));console.log(JSON.stringify(samples.filter(s=>s.feedback_to_next_paint_ms!==undefined)));
}finally{for(const fn of cleanups.reverse())await fn();}
