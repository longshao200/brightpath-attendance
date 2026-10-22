// Local synthetic components only: no staging, database or provider requests.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
const out=resolve(process.env.QA_OUTPUT_DIR??'/tmp/brightpath-timetable-png');await mkdir(out,{recursive:true});
await build({entryPoints:['tests/support/timetable-png-fixture.tsx'],bundle:true,outfile:out+'/fixture.js',format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},tsconfig:'tsconfig.json'});
const css=await postcss([tailwind()]).process(await readFile('app/globals.css','utf8'),{from:'app/globals.css'});await writeFile(out+'/fixture.css',css.css);
const server=createServer(async(req,res)=>{try{const path=req.url.split('?')[0];res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html');res.end(path==='/'?'<link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>':await readFile(out+path));}catch{res.statusCode=404;res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
const results=[];
try{
 for(const role of ['MAIN_ADMIN','TEACHER'])for(const mode of ['normal','wide','short','dense','empty']){
  const page=await browser.newPage({viewport:{width:mode==='short'?390:1440,height:900},acceptDownloads:true});
  await page.addInitScript(()=>{
   window.pngChecks=[];
   const debug=console.debug;
   console.debug=(label,d)=>{
    if(label==='timetable_png_export_stage'&&d.stage==='clone'&&d.ok){
     const clone=document.querySelector('[data-timetable-export-clone]'),r=clone.getBoundingClientRect();
     const cards=[...clone.querySelectorAll('[data-timetable-lesson]')].map(card=>{const c=card.getBoundingClientRect();return {text:card.innerText,color:getComputedStyle(card).backgroundColor,left:c.left-r.left,right:c.right-r.left,top:c.top-r.top,bottom:c.bottom-r.top};});
     window.pngChecks.push({width:r.width,height:r.height,days:[...clone.querySelectorAll('[data-timetable-day-axis]')].map(e=>e.innerText),cards,diagnostic:d});
    }
    debug(label,d);
   };
  });
  let downloads=0;page.on('download',()=>downloads++);
  await page.goto(`http://127.0.0.1:${server.address().port}/?role=${role}&mode=${mode}`);
  const grid=page.locator('[data-timetable-capture-source]');await grid.waitFor();
  assert.equal(await page.getByRole('button',{name:'Export PDF',exact:true}).count(),0);
  const expected=await grid.locator('[data-timetable-lesson]').allTextContents();
  if(role==='TEACHER')assert.ok(expected.every(t=>!t.includes('Bob Science')));
  const before=await grid.evaluate(e=>e.outerHTML);
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export PNG',exact:true}).evaluate(b=>{b.click();b.click();});
  const file=await download;assert.equal(file.suggestedFilename(),'brightpath-timetable-2026-10-05.png');
  const path=`${out}/${role}-${mode}.png`;await file.saveAs(path);
  await page.waitForFunction(()=>!document.querySelector('[data-timetable-export-host]'));
  assert.equal(downloads,1);assert.equal(await grid.evaluate(e=>e.outerHTML),before,'browser grid must remain unchanged');
  const [capture]=await page.evaluate(()=>window.pngChecks);
  assert.equal(capture.days.length,7);assert.ok(capture.days[0].includes('Mon'));assert.ok(capture.days[6].includes('Sun'));
  assert.equal(capture.cards.length,expected.length);
  assert.ok(capture.cards.every(c=>c.left>=0&&c.right<=capture.width+1&&c.top>=0&&c.bottom<=capture.height+1),'every card must fit full image');
  const bytes=await readFile(path);assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  assert.equal(width,Math.round(capture.width)*2+80);assert.equal(height,Math.ceil(capture.height)*2+232);
  assert.ok(width>=3680);
  const pixels=await page.evaluate(async({base64,cards})=>{
   const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0)),bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
   const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
   const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
   const samples=cards.map(card=>{const actual=[...ctx.getImageData(Math.round(40+(card.right-5)*2),Math.round(192+(card.bottom-5)*2),1,1).data].slice(0,3);ctx.fillStyle=card.color;ctx.fillRect(0,0,1,1);return {actual,expected:[...ctx.getImageData(0,0,1,1).data].slice(0,3)};});
   bitmap.close();canvas.width=0;canvas.height=0;return samples;
  },{base64:bytes.toString('base64'),cards:capture.cards});
  for(const pixel of pixels)assert.deepEqual(pixel.actual,pixel.expected,'PNG retains actual card background colors');
  results.push({role,mode,width,height,cards:expected.length,completeWeek:true,sourceUnchanged:true,oneDownload:true});
  if(mode==='normal'){
   await page.evaluate(()=>{const original=HTMLCanvasElement.prototype.toBlob;HTMLCanvasElement.prototype.toBlob=function(cb){HTMLCanvasElement.prototype.toBlob=original;cb(null);};});
   await page.getByRole('button',{name:'Export PNG',exact:true}).click();await page.getByRole('alert').waitFor();
   assert.match(await page.getByRole('alert').innerText(),/Unable to generate timetable PNG/);assert.equal(await page.locator('[data-timetable-export-host]').count(),0);
   const retry=page.waitForEvent('download');await page.getByRole('button',{name:'Export PNG',exact:true}).click();await retry;
   if(role==='MAIN_ADMIN'){
    const selectors=page.getByRole('combobox');await selectors.nth(1).click();await page.getByRole('option',{name:'Zoom',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-timetable-lesson]')].every(e=>e.innerText.includes('ZOOM')));
    const filtered=await grid.locator('[data-timetable-lesson]').count();assert.ok(filtered<expected.length&&filtered>0);
    const next=page.waitForEvent('download');await page.getByRole('button',{name:'Export PNG',exact:true}).click();await(await next).saveAs(`${out}/MAIN_ADMIN-filtered.png`);
    const last=await page.evaluate(()=>window.pngChecks.at(-1));assert.equal(last.cards.length,filtered);assert.ok(last.cards.every(c=>c.text.includes('ZOOM')));
    await selectors.nth(0).click();await page.getByRole('option',{name:'Alice',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-timetable-lesson]')].every(e=>!e.innerText.includes('Bob Science')));
    const scoped=await grid.locator('[data-timetable-lesson]').count();assert.ok(scoped<filtered&&scoped>0);
    const scopedDownload=page.waitForEvent('download');await page.getByRole('button',{name:'Export PNG',exact:true}).click();await(await scopedDownload).saveAs(`${out}/MAIN_ADMIN-teacher-filtered.png`);
    const scopedCapture=await page.evaluate(()=>window.pngChecks.at(-1));assert.equal(scopedCapture.cards.length,scoped);assert.ok(scopedCapture.cards.every(c=>!c.text.includes('Bob Science')));
   }
  }
  await page.close();
 }
 await writeFile(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}finally{await browser.close();await new Promise(r=>server.close(r));}
