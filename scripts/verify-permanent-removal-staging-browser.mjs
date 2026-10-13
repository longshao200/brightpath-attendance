// Actual Home + reusable bulk list + real migrated local SQLite APIs. Loopback only.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import postcss from 'postcss';import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';
import {studentFixture} from '../tests/support/student-removal-runtime.mjs';
const root=process.env.QA_SOURCE_ROOT??fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/permanent-staging-browser`,cleanups=[],samples=[],errors=[];
const baseline=process.env.QA_EXPECT_BASELINE==='1';
await mkdir(out,{recursive:true});
try{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home/>);`,resolveDir:root,loader:'tsx'},plugins:[{name:'pdf-worker-url',setup(build){build.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'pdf-worker',namespace:'fixture-worker'}));build.onLoad({filter:/.*/,namespace:'fixture-worker'},()=>({contents:'export default "/pdf-worker.mjs";',loader:'js'}));}}],bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',headless:true,args:['--no-sandbox']});cleanups.push(()=>browser.close());
 const after=[],h=await studentFixture({after:fn=>after.push(fn)});cleanups.push(async()=>{for(const fn of after.reverse())await fn();});
 await h.seed(25);const syntheticUUID='00000000-0000-4000-8000-000000000024';
 await h.exec("UPDATE students SET english_full_name='SYNTHETIC 同名 Alex' WHERE id IN ('qa-student-0','qa-student-1')");
 await h.exec("UPDATE students SET english_full_name='SYNTHETIC Very long student name for phone wrapping test ' || id WHERE id NOT IN ('qa-retained','qa-student-0','qa-student-1')");
 await h.exec("UPDATE students SET id=? WHERE id='qa-student-24'",[syntheticUUID]);
 let writes=0,statusReads=0,allowStatus=false;const requests=[];
 const server=createServer(async(req,res)=>{try{
  if(req.url==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(req.url==='/style.css'){res.setHeader('content-type','text/css');res.end(css);return;}
  if(req.url.startsWith('/api/')){
   let response;
   if(req.method==='POST'){
    const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
    if(body.action==='bulk_permanent_remove_students'){writes++;const committed=await h.call(body);assert.equal(committed.body.outcome,'COMPLETED');response={status:503,body:{error:'SYNTHETIC dropped committed response',code:'TEST_LOST_RESPONSE'}};}
    else if(body.action==='student_removal_status'){statusReads++;response=allowStatus?await h.call(body):{status:503,body:{error:'SYNTHETIC temporary status outage',code:'TEST_STATUS_OUTAGE'}};}
    else response=await h.call(body);
    requests.push({action:body.action,operationId:body.operationId,httpStatus:response.status});
   }else if(req.url.startsWith('/api/app'))response=await h.get();
   else response={status:200,body:{connected:false,items:[],classes:[],teachers:[],classTeachers:[]}};
   res.writeHead(response.status,{'content-type':'application/json'});res.end(JSON.stringify(response.body));return;
  }
  res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.statusCode=500;res.end(JSON.stringify({error:'Local synthetic fixture error'}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));cleanups.push(()=>new Promise(r=>server.close(r)));const origin=`http://127.0.0.1:${server.address().port}`;
 const ctx=await browser.newContext({viewport:{width:1440,height:1000}});cleanups.push(()=>ctx.close());await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin);await page.getByRole('button',{name:'Students',exact:true}).first().click();await page.getByPlaceholder('Search Student',{exact:true}).first().fill('SYNTHETIC');await page.getByRole('checkbox',{name:'Select Students on this page',exact:true}).check();
 await page.getByRole('button',{name:'Permanent Remove',exact:true}).click();const dialog=page.getByRole('alertdialog');await dialog.getByRole('button',{name:'Permanent Remove',exact:true}).click();
 await page.getByText('Automatic verification continues in the background.',{exact:true}).first().waitFor();await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByText('Show individual reasons',{exact:true}).click();
 const reasons=await page.locator('li').allTextContents();assert.equal(reasons.filter(x=>x.includes('Unconfirmed')).length,25);const body=await page.locator('body').innerText();assert.match(body,/0 confirmed successful · 0 failed · 25 pending verification/);
 if(baseline)assert.ok(body.includes(syntheticUUID));else{assert.ok(!body.includes(syntheticUUID));assert.equal(reasons.filter(x=>x.includes('SYNTHETIC 同名 Alex')).length,2);}
 await page.screenshot({path:`${out}/pending-desktop.png`});await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);await page.screenshot({path:`${out}/pending-mobile.png`});samples.push({phone_geometry:await page.getByRole('group',{name:'Student list',exact:true}).evaluate(el=>({width:el.getBoundingClientRect().width,x:el.getBoundingClientRect().x,viewport:innerWidth,alertWidth:el.querySelector('[role=alert]').getBoundingClientRect().width,toolbarWidth:el.querySelector('[role=toolbar]').getBoundingClientRect().width,texts:[...el.querySelectorAll('strong,p,li')].slice(0,8).map(p=>({tag:p.tagName,width:p.clientWidth,scroll:p.scrollWidth,whiteSpace:getComputedStyle(p).whiteSpace}))}))});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(500);await page.getByRole('button',{name:'Reports',exact:true}).first().click();await page.reload();await page.getByRole('button',{name:'Students',exact:true}).first().waitFor();
 const afterReload=statusReads;await page.waitForTimeout(1300);
 if(baseline){assert.equal(statusReads,afterReload);samples.push({baseline_no_resume_on_dashboard:true,baseline_uuid_leak:true,statusReads,writes});}
 else{
  assert.ok(statusReads>afterReload,'Dashboard startup must resume status reads before opening Students');
  allowStatus=true;await page.waitForFunction(()=>localStorage.getItem('brightpath:student-bulk-operation-v2:qa-admin')===null,{},{timeout:20000});assert.equal(writes,1);
  await page.getByRole('button',{name:'Students',exact:true}).first().click();await page.getByPlaceholder('Search Student',{exact:true}).first().fill('');await page.getByText('qa-retained',{exact:true}).first().waitFor();await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);await page.screenshot({path:`${out}/recovered-mobile.png`});
  assert.equal((await h.exec('SELECT COUNT(*) n FROM recovery_snapshots')).results[0].n,25);assert.equal((await h.exec("SELECT COUNT(*) n FROM audit_logs WHERE action='STUDENT_PERMANENT_REMOVE'")).results[0].n,25);assert.equal((await h.exec('SELECT COUNT(*) n FROM students')).results[0].n,1);
  assert.equal(new Set(requests.map(r=>r.operationId)).size,1);assert.deepEqual(errors,[]);samples.push({dashboard_reload_resume:true,uuid_hidden:true,homonyms_preserved:2,statusReads,writes,remaining_students:1,recovery_snapshots:25});
 }
 await writeFile(`${out}/browser-evidence.json`,JSON.stringify({environment:'ISOLATED LOCAL SQLite actual route + Home React/Chromium; synthetic fault injection; NOT staging runtime evidence',baseline,samples,requests,errors},null,2));console.log(JSON.stringify(samples));
}finally{for(const fn of cleanups.reverse())await fn();}
