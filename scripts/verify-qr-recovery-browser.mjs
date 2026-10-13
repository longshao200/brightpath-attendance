// Actual QR/Home React and local fixtures only. No live attendance or restore.
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import postcss from 'postcss';import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';
import {compile} from '../tests/support/route-runtime.mjs';
import {crossAccountFixture,strip} from '../tests/support/cross-account-runtime.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.QA_OUTPUT_DIR??`${root}/work/qr-recovery/evidence`;
await mkdir(out,{recursive:true});
const cleanup=[],t={after:fn=>cleanup.push(fn)},errors=[],checks=[],posts=[];
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try{
 const testSource=await readFile(`${root}/tests/qr-names-runtime.test.mjs`,'utf8');
 const source=strip(await readFile(`${root}/app/api/qr/route.ts`,'utf8'));
 const qrFixture=compile(testSource.slice(testSource.indexOf('function harness(t)'),testSource.indexOf("test('same-name QR")),{DatabaseSync,compile,source,createHash},'return harness;');
 const qr=qrFixture(t),home=await crossAccountFixture(t);
 const snapshot=(type,id,status='AVAILABLE')=>({id,entityType:type,entityId:`qa-${id}`,summary:{name:`QA ${type} ${id}`},deletedAt:'2026-10-01T00:00:00Z',expiresAt:'2026-12-30T00:00:00Z',deletedBy:'QA Admin',restoreStatus:status,calendarCleanupStatus:'NOT_REQUIRED'});
 let snapshots=[snapshot('CLASS','class-a'),snapshot('CLASS','class-b','RESTORED'),snapshot('STUDENT','student-a')],recoveryError=false;
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';import Qr from './app/qr/page.tsx';createRoot(document.getElementById('root')).render(location.pathname==='/qr'?<Qr/>:<Home/>);`,resolveDir:root,loader:'tsx'},plugins:[{name:'unused-pdf-url',setup(build){build.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'pdf-worker',namespace:'fixture-worker'}));build.onLoad({filter:/.*/,namespace:'fixture-worker'},()=>({contents:'export default "/unused-pdf-worker.mjs";',loader:'js'}));}}],bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 const server=createServer(async(req,res)=>{try{
  const origin=`http://127.0.0.1:${server.address().port}`,url=new URL(req.url,origin);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');return res.end(bundle.outputFiles[0].text);}
  if(url.pathname==='/style.css'){res.setHeader('content-type','text/css');return res.end(css);}
  if(url.pathname==='/api/qr'){
   let status,body;if(req.method==='POST'){const chunks=[];for await(const chunk of req)chunks.push(chunk);const payload=JSON.parse(Buffer.concat(chunks));posts.push(payload);const result=await qr.call(payload);status=result.status;body=result.body;await pause(250);}else{const response=await qr.get();status=response.status;body=await response.json();}
   res.writeHead(status,{'content-type':'application/json'});return res.end(JSON.stringify(body));
  }
  if(url.pathname==='/api/recovery'){
   const actor=await home.auth.requireUser(new Request(url,{headers:req.headers}));if(actor.role!=='MAIN_ADMIN'||actor.actorRole!=='MAIN_ADMIN'){res.writeHead(403,{'content-type':'application/json'});return res.end('{"error":"Main Admin access required."}');}
   if(recoveryError){res.writeHead(503,{'content-type':'application/json'});return res.end('{"error":"Local QA recovery read failed"}');}
   if(req.method==='POST'){const chunks=[];for await(const chunk of req)chunks.push(chunk);const payload=JSON.parse(Buffer.concat(chunks));assert.equal(payload.action,'restore');posts.push({mockRecovery:payload});snapshots=snapshots.map(s=>s.id===payload.snapshotId?{...s,restoreStatus:'RESTORED'}:s);await pause(250);res.writeHead(200,{'content-type':'application/json'});return res.end('{"warnings":[]}');}
   await pause(100);res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({snapshots}));
  }
  if(url.pathname==='/api/google-calendar'){res.setHeader('content-type','application/json');return res.end('{"connected":false}');}
  if(url.pathname==='/api/updates'){res.writeHead(503);return res.end();}
  if(url.pathname==='/api/zoom-schedule'){res.setHeader('content-type','application/json');return res.end('{"items":[],"classes":[],"teachers":[],"classTeachers":[]}');}
  if(url.pathname==='/api/system-recovery'){res.setHeader('content-type','application/json');return res.end('{"health":{"status":"NO_VALID_BACKUP"},"points":[],"latest":null}');}
  if(url.pathname==='/api/app'){const chunks=[];for await(const chunk of req)chunks.push(chunk);const response=await home.callRequest(new Request(url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})}));res.writeHead(response.status,Object.fromEntries(response.headers));return res.end(Buffer.from(await response.arrayBuffer()));}
  res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(e){errors.push(e.message);res.writeHead(500);res.end(JSON.stringify({error:'Local QA failure'}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin=`http://127.0.0.1:${server.address().port}`,browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:390,height:844}});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());t.after(()=>context.close());
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const shot=name=>page.screenshot({path:`${out}/${name}.png`});
 for(const count of [3,63]){
  if(count===63)for(let n=4;n<=63;n++){qr.sqlite.prepare("INSERT INTO students VALUES(?,?,?,'QA school','F4','ACTIVE')").run(`qa-${n}`,n===63?'Q'.repeat(120):`QA long enrolled student name ${n}`,n===63?'q'.repeat(120):`qa long enrolled student name ${n}`);qr.sqlite.prepare("INSERT INTO enrolments VALUES('class',?,'ACTIVE')").run(`qa-${n}`);}
  await page.goto(`${origin}/qr?token=token`);await page.getByRole('button',{name:'Select your name',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Confirm Attendance',exact:true}).isDisabled(),true);
  const height=await page.evaluate(()=>document.documentElement.scrollHeight);await shot(`qr-${count}-collapsed`);
  await page.getByRole('button',{name:'Select your name',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Select your name',exact:true});await dialog.waitFor();await pause(550);
  assert.equal(await dialog.getByRole('radio').count(),count);assert.equal(await dialog.getByRole('radio',{name:'Same Name',exact:true}).count(),2);
  const list=dialog.getByRole('group',{name:'Enrolled student names',exact:true});if(count===63)assert.equal(await list.evaluate(el=>el.scrollHeight>el.clientHeight),true);
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot(`qr-${count}-panel`);
  await page.getByRole('searchbox',{name:'Search student name'}).fill('no match exists');await page.getByText(/No matching names/).waitFor();await shot(`qr-${count}-empty-search`);
  await page.getByRole('searchbox',{name:'Search student name'}).fill('Other Person');await page.getByRole('radio',{name:'Other Person',exact:true}).check();await dialog.waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'Select your name',exact:true}).textContent(),'Other Person');assert.equal(await page.getByRole('button',{name:'Confirm Attendance',exact:true}).isEnabled(),true);
  if(count===63){await page.getByRole('button',{name:'Select your name',exact:true}).click();await page.getByRole('searchbox').fill('Q'.repeat(120));await page.getByRole('radio',{name:'Q'.repeat(120),exact:true}).check();await dialog.waitFor({state:'hidden'});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await shot('qr-long-name-selected');await page.getByRole('button',{name:'Select your name',exact:true}).click();await page.getByRole('searchbox').fill('Other Person');await page.getByRole('radio',{name:'Other Person',exact:true}).check();await dialog.waitFor({state:'hidden'});}
  await shot(`qr-${count}-selected`);checks.push({kind:'qr',count,collapsedPageHeight:height,duplicates:2});
 }
 assert.equal(checks[0].collapsedPageHeight,checks[1].collapsedPageHeight);
 // Keyboard-only opening, choice, close/Escape and focus return.
 await page.getByRole('button',{name:'Select your name',exact:true}).focus();await page.keyboard.press('Enter');await pause(550);assert.equal(await page.getByRole('searchbox').evaluate(el=>el===document.activeElement),true);
 await page.keyboard.press('Escape');await pause(350);assert.equal(await page.getByRole('button',{name:'Select your name',exact:true}).evaluate(el=>el===document.activeElement),true);
 await page.keyboard.press('Space');await pause(550);await page.getByRole('radio',{name:'Other Person',exact:true}).focus();await page.keyboard.press('Space');await page.getByRole('dialog').waitFor({state:'hidden'});
 // Emulate overlay keyboard via visualViewport without changing the layout viewport.
 await page.getByRole('button',{name:'Select your name',exact:true}).click();await pause(550);
 await page.evaluate(()=>{const viewport=window.visualViewport;Object.defineProperty(viewport,'height',{configurable:true,value:340});Object.defineProperty(viewport,'offsetTop',{configurable:true,value:0});viewport.dispatchEvent(new Event('resize'));});
 const bounds=await page.getByRole('dialog').boundingBox();assert.ok(bounds.y>=0&&bounds.y+bounds.height<=341,JSON.stringify(bounds));assert.ok((await page.getByRole('searchbox').boundingBox()).y>=0);await shot('qr-keyboard-viewport');
 await page.getByRole('button',{name:'Close name selection'}).click();await pause(350);
 await page.evaluate(()=>{delete window.visualViewport.height;delete window.visualViewport.offsetTop;window.visualViewport.dispatchEvent(new Event('resize'));});
 const confirm=page.getByRole('button',{name:'Confirm Attendance',exact:true});await confirm.click();await page.getByRole('button',{name:'Confirming…',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Confirming…',exact:true}).isDisabled(),true);await page.getByRole('button',{name:'Confirming…',exact:true}).evaluate(el=>{el.click();el.click();});await page.getByRole('heading',{name:'Attendance Recorded'}).waitFor();assert.equal(posts.filter(p=>p.selection).length,1);assert.deepEqual(Object.keys(posts[0]).sort(),['selection','token']);await shot('qr-success');
 await page.goto(`${origin}/qr?token=token`);await page.getByRole('button',{name:'Select your name',exact:true}).click();await page.getByRole('radio',{name:'Same Name',exact:true}).last().check();await page.getByRole('button',{name:'Confirm Attendance'}).click();await page.getByRole('heading',{name:'Attendance Recorded'}).waitFor();assert.equal(qr.sqlite.prepare("SELECT student_id FROM attendance_records WHERE student_id='b'").get().student_id,'b');assert.equal(posts.filter(p=>p.selection).length,2);assert.equal(await page.locator('input[name=school],input[name=level]').count(),0);await shot('qr-homonym-exact-selection-success');
 qr.sqlite.exec('DELETE FROM enrolments');await page.reload();await page.getByText(/No enrolled students are available/).waitFor();assert.equal(await page.getByRole('button',{name:'Confirm Attendance'}).isDisabled(),true);await shot('qr-empty-roster');
 await context.addCookies([{name:'brightpath_session',value:home.cookies['qa-admin'].split('=')[1],url:origin}]);await page.setViewportSize({width:1440,height:1000});
 async function recovery(){await page.goto(origin);await page.getByRole('button',{name:'Recovery Center',exact:true}).first().click();await page.getByRole('button',{name:/Deleted Classes/}).waitFor();await pause(350);}
 await recovery();const classes=page.getByRole('button',{name:'Deleted Classes (2)',exact:true}),students=page.getByRole('button',{name:'Deleted Students (1)',exact:true});
 assert.equal(await classes.getAttribute('aria-expanded'),'true');assert.equal(await students.getAttribute('aria-expanded'),'true');await shot('recovery-desktop-expanded');
 await classes.focus();await page.keyboard.press('Enter');assert.equal(await classes.getAttribute('aria-expanded'),'false');assert.equal(await students.getAttribute('aria-expanded'),'true');assert.equal(await page.locator('#deleted-class-records').isVisible(),false);await shot('recovery-class-collapsed');
 await students.focus();await page.keyboard.press('Space');assert.equal(await students.getAttribute('aria-expanded'),'false');await classes.click();assert.equal(await students.getAttribute('aria-expanded'),'false');await students.click();
 await page.locator('#deleted-student-records').getByRole('button',{name:'View Snapshot'}).click();await page.getByRole('dialog').waitFor();await shot('recovery-snapshot');await page.keyboard.press('Escape');
 await page.locator('#deleted-student-records').getByRole('button',{name:'Restore',exact:true}).click();await page.getByRole('button',{name:'Restoring…'}).waitFor();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('#deleted-student-records').getByRole('button',{name:'Restored'}).isDisabled(),true);
 await page.getByRole('tab',{name:'System Recovery',exact:true}).click();await page.getByRole('heading',{name:'Latest Recovery Point'}).waitFor();await page.getByRole('tab',{name:'Deleted Data',exact:true}).click();
 await page.setViewportSize({width:390,height:844});await pause(350);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await shot('recovery-mobile-expanded');await classes.click();await shot('recovery-mobile-class-collapsed');
 snapshots=[];await page.setViewportSize({width:1440,height:1000});await recovery();await page.getByText('No Deleted Classes',{exact:true}).waitFor();await page.getByText('No Deleted Students',{exact:true}).waitFor();await shot('recovery-empty');
 recoveryError=true;await recovery();await page.getByText('Local QA recovery read failed',{exact:true}).waitFor();await shot('recovery-error');
 assert.deepEqual(errors,[]);await writeFile(`${out}/evidence.json`,JSON.stringify({source:'LOCAL actual QR/Home React; actual QR SQL with fixture token hash/timing; authenticated Main Admin fixture; Recovery reads/restore mocked only. No real actions or provider I/O.',checks,posts,errors,keyboard:'Chromium keyboard + simulated visualViewport, not physical mobile keyboard',staging:'NOT RUN'},null,2));console.log(JSON.stringify({out,checks,posts:posts.length,errors}));
}finally{for(const fn of cleanup.reverse())await fn();}
