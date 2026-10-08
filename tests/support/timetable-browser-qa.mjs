// Optional visual regression runner. Requires playwright-core and a local Chromium.
// PLAYWRIGHT_MODULE_PATH=/absolute/path/to/playwright-core/index.mjs node tests/support/timetable-browser-qa.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : 'playwright-core');
const destination=resolve(process.env.QA_OUTPUT_DIR || 'work/timetable-visual');
await mkdir(destination,{recursive:true});
await build({entryPoints:['tests/support/timetable-repair-fixture.tsx'],bundle:true,outfile:destination+'/fixture.js',format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},tsconfig:'tsconfig.json'});
const css=await postcss([tailwind()]).process(await readFile('app/globals.css','utf8'),{from:'app/globals.css'});
await writeFile(destination+'/fixture.css',css.css);
const server=createServer(async(req,res)=>{try{const path=req.url.split('?')[0];res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html');res.end(path==='/'?'<link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>':await readFile(destination+path));}catch{res.statusCode=404;res.end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});
 await page.clock.install({time:new Date('2026-10-08T17:00:00Z')});
 const base=`http://127.0.0.1:${server.address().port}/`;
 const diagnostics=[];
 page.on('console',async m=>{if(m.text().startsWith('timetable_pdf_export_stage')) diagnostics.push(await m.args()[1].jsonValue());});
 await page.goto(base);await page.waitForSelector('[data-timetable-day-axis]');
 assert.equal(await page.locator('[data-today=true]').innerText(),'Fri\nToday\n09');
 await page.getByRole('button',{name:'Previous',exact:true}).click();assert.equal(await page.locator('[data-today=true]').count(),0);
 await page.getByRole('button',{name:'Next',exact:true}).click();assert.equal(await page.locator('[data-today=true]').count(),1);
 await page.getByRole('button',{name:'Jump to date'}).click();await page.getByLabel('Select a date',{exact:true}).fill('2026-10-06');
 assert.equal(await page.locator('[data-selected-day-header=true]').innerText(),'Tue\n06');assert.equal(await page.locator('[aria-current=date]').innerText(),'Fri\nToday\n09');
 await page.clock.setSystemTime(new Date('2026-10-09T17:00:00Z'));await page.clock.runFor(60000);
 assert.equal(await page.locator('[data-today=true]').innerText(),'Sat\nToday\n10');
 // Unfreeze RAF before exercising canvas export.
 await page.clock.resume();
 for(const mode of ['normal','wide','dense','short']){
  await page.goto(base+'?mode='+mode);await page.waitForSelector('[data-timetable-capture-source]');
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF',exact:true}).click();
  await(await download).saveAs(destination+'/'+mode+'.pdf');
  assert.equal(await page.locator('[data-timetable-export-host]').count(),0);
 }
 await page.goto(base+'?mode=dashboard');await page.waitForSelector('[data-teacher-dashboard]');
 await page.getByRole('button',{name:'Action Needed',exact:true}).click();
 await page.getByRole('button',{name:'Previous',exact:true}).click();
 await page.getByRole('button',{name:'Reset',exact:true}).click();
 assert.equal(await page.locator('[data-selected-day=true]').innerText().then(v=>v.includes('2026-10-10')),true);
 assert.equal(await page.getByRole('button',{name:'All',exact:true}).getAttribute('class').then(v=>v.includes('bg-slate-800')),true);
 await writeFile(destination+'/diagnostics.json',JSON.stringify(diagnostics,null,2));
 console.log('PASS: real components; mobile Malaysia Today, week restoration, date selection, midnight, Dashboard Reset; exported normal/wide/dense/short PDFs. Render and inspect PDFs separately.');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
