// Synthetic browser evidence for the actual Download QR component; no provider writes.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
const output=resolve('/tmp/brightpath-future-start-qa');await mkdir(output,{recursive:true});
const bundle=await build({stdin:{contents:"import React from 'react';import{createRoot}from'react-dom/client';import Page from './app/qr-download/page.tsx';createRoot(document.getElementById('root')).render(<Page/>);",resolveDir:resolve('.'),loader:'tsx'},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
const rows=Array.from({length:30},(_,i)=>({id:`lesson-${i}`,lesson_date:i===0?'2026-10-19':'2026-11-02',start_time:'18:00',end_time:'18:30',type:['REGULAR','EXTRA','REPLACEMENT'][i%3],status:'UPCOMING',canStart:i!==3}));
const requests=[];let fail=false;
const server=createServer(async(req,res)=>{
 if(req.url==='/bundle.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);return;}
 if(req.url.startsWith('/api/qr-download')){
  res.setHeader('content-type','application/json');
  if(req.method==='POST'){let raw='';for await(const part of req)raw+=part;const body=JSON.parse(raw);requests.push(body);assert.equal(body.action,'start');assert.equal(body.classId,'qa-class');
   if(fail){res.statusCode=409;res.end(JSON.stringify({error:'Lesson changed. Refresh the lesson list.'}));return;}
   res.end(JSON.stringify({status:'OPEN',sessionId:'session-'+body.occurrenceIds[0]}));return;}
  res.end(JSON.stringify({class:{name:'Math'},occurrences:rows}));return;
 }
 res.setHeader('content-type','text/html');res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/bundle.js"></script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':chromium.executablePath()),args:['--no-sandbox']});
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.clock.install({time:new Date('2026-10-19T09:00:00Z')});
 await page.goto(`http://127.0.0.1:${server.address().port}/qr-download?classId=qa-class`);await page.getByText('Page 1 of 3 · 30 results').waitFor();
 await page.getByText('19 October 2026',{exact:true}).click();assert.ok(await page.getByRole('checkbox').first().isChecked());await page.getByRole('checkbox').first().uncheck();
 assert.equal(await page.getByRole('checkbox').count(),10);assert.equal(await page.getByRole('button',{name:'Start QR',exact:true}).count(),9);
 const dialogs=[];page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.dismiss();});
 await page.getByRole('button',{name:'Start QR',exact:true}).first().click();await page.getByRole('button',{name:'QR Started',exact:true}).waitFor();assert.equal(dialogs.length,0);assert.equal(requests.length,1);assert.equal(await page.getByRole('alertdialog').count(),0);assert.ok(await page.getByRole('button',{name:'QR Started',exact:true}).isDisabled());assert.equal(await page.locator('input:checked').count(),0);
 await page.getByRole('button',{name:'Start QR',exact:true}).first().click();let modal=page.getByRole('alertdialog');await modal.waitFor();assert.match(await modal.innerText(),/2 November 2026/);assert.match(await modal.innerText(),/18:00.*18:30/);assert.match(await modal.innerText(),/extra/i);assert.equal(requests.length,1);
 await modal.getByRole('button',{name:'Cancel',exact:true}).click();await modal.waitFor({state:'hidden'});assert.equal(requests.length,1);
 await page.getByRole('button',{name:'Start QR',exact:true}).first().click();await modal.waitFor();await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});assert.equal(requests.length,1);
 await page.getByRole('button',{name:'Start QR',exact:true}).first().click();await modal.getByRole('button',{name:'Confirm & Start QR',exact:true}).evaluate(button=>{button.click();button.click();});await modal.waitFor({state:'hidden'});await page.getByRole('button',{name:'QR Started',exact:true}).nth(1).waitFor();assert.equal(requests.length,2);assert.deepEqual(requests[1].occurrenceIds,['lesson-1']);assert.equal(dialogs.length,0);
 assert.equal(await page.getByRole('link',{name:'Continue Attendance',exact:true}).count(),2);
 await page.getByRole('checkbox').first().check();await page.getByRole('button',{name:'Next',exact:true}).click();assert.equal(await page.getByRole('checkbox').count(),10);await page.getByRole('button',{name:'Next',exact:true}).click();assert.equal(await page.getByRole('checkbox').count(),10);await page.getByText('Page 3 of 3 · 30 results').waitFor();
 fail=true;await page.getByRole('button',{name:'Start QR',exact:true}).first().click();await modal.getByRole('button',{name:'Confirm & Start QR',exact:true}).click();await modal.getByRole('alert').waitFor();assert.match(await modal.getByRole('alert').innerText(),/Lesson changed/);assert.ok(await modal.isVisible());await modal.getByRole('button',{name:'Cancel',exact:true}).click();await modal.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'Previous',exact:true}).click();await page.getByRole('button',{name:'Previous',exact:true}).click();assert.ok(await page.getByRole('checkbox').first().isChecked());
 assert.deepEqual(errors,[]);await writeFile(resolve(output,'evidence.json'),JSON.stringify({synthetic:true,pages:[10,10,10],nativeDialogs:dialogs.length,inAppConfirmation:true,escapeCancelled:true,doubleConfirmSentOnce:true,cancelDidNotActivate:true,requests,errors},null,2));console.log(`PASS: today direct, in-app date/time/type modal, Cancel/Escape, double-confirm guard, exact POST, OPEN state, permissions, 30 rows/3 pages, selection and modal error handling. ${output}`);
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
