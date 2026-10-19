// Local synthetic database + actual Home/Reports, handlers and Chromium; no staging/provider access.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import postcss from 'postcss';import tailwind from '@tailwindcss/postcss';
import {chromium} from 'playwright';import ExcelJS from 'exceljs';
import {crossAccountFixture,strip} from '../tests/support/cross-account-runtime.mjs';
import {compile} from '../tests/support/route-runtime.mjs';
import {reportDeps} from '../tests/support/report-runtime.mjs';
import {makeReportPdf,reportSlug} from '../lib/report-pdf-renderer.mjs';
import {reportMonthWindow} from '../lib/report-month.mjs';
import {buildStudentAttendanceSummary,formatAttendanceRate} from '../lib/attendance-report-summary.ts';
const root=fileURLToPath(new URL('../',import.meta.url));
const out=process.env.QA_OUTPUT_DIR??`${root}/work/report-period-search-evidence`;
await mkdir(out,{recursive:true});
const cleanups=[],t={after:fn=>cleanups.push(fn)},errors=[];
async function verifyStickyGrid(page) {
 // Finish popover focus restoration before moving its formerly focused mark
 // offscreen; otherwise the browser can scroll back to that mark mid-check.
 await page.waitForFunction(()=>!document.querySelector('[data-slot="popover-content"]'));
 const grid=page.locator('[aria-label$="attendance"] > table').first();
 await grid.evaluate(table=>table.parentElement.focus({preventScroll:true}));
 const cells=[grid.locator('thead th').first(),grid.locator('tbody th[scope="row"]').first()];
 const before=await Promise.all(cells.map(cell=>cell.boundingBox()));
 const contents=await grid.textContent();
 await grid.evaluate(table=>{table.parentElement.scrollLeft=table.scrollWidth;});
 const after=await Promise.all(cells.map(cell=>cell.boundingBox()));
 assert.ok(await grid.evaluate(table=>table.parentElement.scrollLeft>0));
 for(let i=0;i<cells.length;i++)assert.ok(Math.abs(before[i].x-after[i].x)<1,'Header and row identity must stay visible through day 31');
 assert.equal(await grid.textContent(),contents,'Scrolling must preserve dates, marks and lesson numbers');
 assert.equal((await grid.locator('thead th').last().textContent()).trim(),'31');
 await grid.evaluate(table=>{table.parentElement.scrollLeft=0;});
}
try{
 const h=await crossAccountFixture(t),month=h.today.slice(0,7),date=`${month}-01`;
 for(const [id,mode]of[['qa-fixed','FIXED'],['qa-team','TEAM']]){
  await h.exec('UPDATE classes SET name=? WHERE id=?',[mode==='FIXED'?'数学与科学 Mathematics — long Class name for mixed Chinese English layout':'TEAM 综合课程 Science and English',id]);
  for(let n=4;n<=68;n++){
   if(mode==='FIXED')await h.exec("INSERT INTO students(id,english_full_name,normalized_english_name,level,status)VALUES(?,?,?,'F4','ACTIVE')",[`qa-student-${n}`,n===4?'陈同名 Alex':n===5?'陈同名 Alex':`学生姓名用于换行排版测试 ${n} English full name with a long family name`, `QA SYNTHETIC ${n}`]);
   await h.exec("INSERT INTO enrolments(id,class_id,student_id,status)VALUES(?,?,?,'ACTIVE')",[`${id}-enrol-${n}`,id,`qa-student-${n}`]);
  }
  for(let lesson=1;lesson<=3;lesson++){
   const occ=`${id}-history-${lesson}`,session=`${occ}-session`,start=lesson===1?'09:00':'10:00';
   await h.exec("INSERT INTO lesson_instances(id,class_id,class_slot_id,teacher_id,type,status,lesson_date,start_time,end_time,calendar_sync_enabled)VALUES(?,?,?,'qa-junwei',?,'COMPLETED',?,?,?,0)",[occ,id,`${id}-slot`,lesson===1?'REGULAR':lesson===2?'EXTRA':'REPLACEMENT',date,start,'11:00']);
   const note=lesson===1?'Lesson Notes 中英文测试。 Algebra practice and follow-up homework. '.repeat(150):'Review 本日练习。';
   await h.exec("INSERT INTO attendance_sessions(id,lesson_instance_id,class_id,teacher_id,qr_token_hash,qr_access_code,expires_at,status,lesson_note)VALUES(?,?,?,'qa-junwei',?,?,?,'CLOSED',?)",[session,occ,id,session,session,`${date}T12:00:00Z`,note]);
   for(let n=1;n<=68;n++)if(n!==3)await h.exec("INSERT INTO attendance_records(id,attendance_session_id,student_id,class_id,student_name_snapshot,status,method) SELECT ?,?,?,?,english_full_name,?,'MANUAL' FROM students WHERE id=?",[`${session}-${n}`,session,`qa-student-${n}`,id,lesson===2?'LEAVE':n%4===0?'ABSENT':'PRESENT',`qa-student-${n}`]);
  }
 }
 await h.exec("UPDATE enrolments SET status='INACTIVE' WHERE student_id='qa-student-6';UPDATE students SET status='ARCHIVED' WHERE id='qa-student-6'");
 await h.exec("INSERT INTO classes(id,name,subject,teacher_id,weekly_day,start_date,start_time,end_time,platform_type,status) VALUES('qa-empty','空班 Empty Class','QA','qa-junwei',1,?,'08:00','09:00','OTHER','ACTIVE');INSERT INTO class_teachers(class_id,teacher_id)VALUES('qa-empty','qa-ngck')",[date]);
 const workbookFn=compile(strip(await readFile(`${root}/lib/class-roster-xlsx.ts`,'utf8')),{ExcelJS},'return classRosterXlsx;');
 const deps={...h.deps,...reportDeps,requireUser:h.auth.requireUser,reportMonthWindow,makeReportPdf,reportSlug,classRosterXlsx:workbookFn,buildStudentAttendanceSummary,formatAttendanceRate};
 const pdf=compile(strip(await readFile(`${root}/app/api/reports/pdf/route.ts`,'utf8')),deps,'return GET;');
 const excel=compile(strip(await readFile(`${root}/app/api/reports/excel/route.ts`,'utf8')),deps,'return GET;');
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Home from './app/page.tsx';createRoot(document.getElementById('root')).render(<Home/>);`,resolveDir:root,loader:'tsx'},plugins:[{name:'pdf-worker-url',setup(build){build.onResolve({filter:/pdf\.worker\.min\.mjs\?url$/},()=>({path:'pdf-worker',namespace:'fixture-worker'}));build.onLoad({filter:/.*/,namespace:'fixture-worker'},()=>({contents:'export default "/pdf-worker.mjs";',loader:'js'}));}}],bundle:true,format:'esm',platform:'browser',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"'}});
 const css=(await postcss([tailwind()]).process(await readFile(`${root}/app/globals.css`,'utf8'),{from:`${root}/app/globals.css`})).css;
 const server=createServer(async(req,res)=>{try{
  const origin=`http://127.0.0.1:${server.address().port}`,url=new URL(req.url,origin);
  if(url.pathname==='/bundle.js'){res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text);return;}
  if(url.pathname==='/pdf-worker.mjs'){res.setHeader('content-type','application/javascript');res.end(await readFile(`${root}/node_modules/pdfjs-dist/build/pdf.worker.min.mjs`));return;}
  if(/^\/pdf-cmaps\/[A-Za-z0-9-]+\.bcmap$/.test(url.pathname)){res.setHeader('content-type','application/octet-stream');res.end(await readFile(`${root}/public${url.pathname}`));return;}
  if(url.pathname==='/style.css'){res.setHeader('content-type','text/css');res.end(css);return;}
  if(url.pathname==='/api/google-calendar'){res.setHeader('content-type','application/json');res.end('{"connected":false}');return;}
  if(url.pathname==='/api/updates'){res.writeHead(503);res.end();return;}
  if(url.pathname==='/api/zoom-schedule'){res.setHeader('content-type','application/json');res.end('{"items":[],"classes":[],"teachers":[],"classTeachers":[]}');return;}
  if(url.pathname.startsWith('/api/')){
   const chunks=[];for await(const c of req)chunks.push(c);const request=new Request(url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})});
   const response=url.pathname==='/api/reports/pdf'?await pdf(request):url.pathname==='/api/reports/excel'?await excel(request):await h.callRequest(request);
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
  }
  res.setHeader('content-type','text/html');res.end('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script type="module" src="/bundle.js"></script></body></html>');
 }catch(error){errors.push(error.message);res.writeHead(500);res.end(JSON.stringify({error:'Local fixture error'}));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE??'/usr/bin/chromium',headless:true,args:['--no-sandbox']});t.after(()=>browser.close());
 const saved=[],checks=[];
 for(const actor of ['qa-admin','junwei','ngck']){
  const ctx=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});t.after(()=>ctx.close());await ctx.addCookies([{name:'brightpath_session',value:h.cookies[actor].split('=')[1],url:origin}]);await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await ctx.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin);await page.getByRole('button',{name:'Reports',exact:true}).first().click();await page.getByRole('heading',{name:'Reports',exact:true}).first().waitFor();
  await page.waitForTimeout(350);
  assert.equal(await page.getByLabel('Report month',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Choose report month',exact:true}).click();
  await page.waitForTimeout(200);await page.screenshot({path:`${out}/${actor}-month-expanded.png`});
  const panel=page.locator('[data-slot="popover-content"]').last();
  assert.ok(await panel.getByRole('grid').count());
  for(const [selected,days]of [['2023-02',28],['2024-02',29],['2026-04',30],['2026-10',31]]){
   await page.getByLabel('Report month',{exact:true}).fill(selected);
   assert.equal(await page.locator('[aria-label$="attendance"] > table').first().locator('thead th').count(),days+1);
  }
  await page.getByLabel('Report month',{exact:true}).fill(month);
  await page.getByRole('button',{name:'Apply',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-slot="popover-content"]'));
  await page.screenshot({path:`${out}/${actor}-class-attendance.png`});
  const mark=page.getByRole('button',{name:/lesson times/}).first();await mark.click();
  await page.getByText('Malaysia local time (MYT)',{exact:true}).last().waitFor();
  await page.screenshot({path:`${out}/${actor}-lesson-times.png`});await page.keyboard.press('Escape');
  checks.push({actor,monthLengths:[28,29,30,31],lessonPopover:true,collapsedCalendar:true});
  assert.equal(await page.locator('table').first().locator('thead th').count(),32);
  await verifyStickyGrid(page);
  await page.getByRole('button',{name:'Student',exact:true}).click();await page.waitForTimeout(250);await page.screenshot({path:`${out}/${actor}-student-attendance.png`});
  assert.equal(await page.locator('table').first().locator('thead th').count(),32);
  await verifyStickyGrid(page);
  if(actor==='qa-admin'){
   // A single student PDF, via the actual per-table icon.
   const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF · QA Student 1',exact:true}).click();const file=await download;await file.saveAs(`${out}/student-attendance.pdf`);saved.push('student-attendance.pdf');
  }
  // Both reports share the date grid. Capture actual search results and frozen exports.
  for(const type of ['Student','Class']){
    await page.getByRole('button',{name:type,exact:true}).click();
    const searchLabel=type==='Student'?'Students':'Classes';
    await page.getByRole('button',{name:`Search ${searchLabel}`,exact:true}).click();
    const input=page.getByLabel(`Search ${type==='Student'?'Student names':'Class names'}`,{exact:true});
    await input.fill(type==='Student'?'student 1':'mathematics');
    assert.ok(await page.locator('article mark').count());
    assert.equal(await page.locator('article').count(),type==='Student'?1:1);
    const selection=await page.getByRole('combobox').first().textContent();
    await page.screenshot({path:`${out}/${actor}-${type.toLowerCase()}-search.png`});
    if(actor==='qa-admin'){const waiting=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF',exact:true}).click();await input.fill('no-matching-999');await(await waiting).saveAs(`${out}/${type.toLowerCase()}-search-month.pdf`);saved.push(`${type.toLowerCase()}-search-month.pdf`);}
    await input.fill('no-matching-999');await page.getByText(`No matching ${searchLabel}.`,{exact:true}).waitFor();
    assert.equal(await page.locator('article').count(),0);
    await page.getByRole('button',{name:'Clear report search',exact:true}).click();assert.equal(await page.getByRole('combobox').first().textContent(),selection);
    await page.getByRole('button',{name:'Choose report month',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'Today',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'Custom',exact:true}).count(),0);
    await page.getByRole('button',{name:'Week',exact:true}).click();
    await page.getByLabel('Choose report week',{exact:true}).fill(date);
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    assert.equal(await page.locator('table').first().locator('thead th').count(),8);
    assert.ok((await page.locator('table').first().locator('thead th').nth(1).textContent()).startsWith('Mon'));
    await page.screenshot({path:`${out}/${actor}-${type.toLowerCase()}-week.png`});
    if(actor==='qa-admin'){const waiting=page.waitForEvent('download');await page.getByRole('button',{name:type==='Student'?'Export PDF · QA Student 1':'Export PDF',exact:true}).click();await(await waiting).saveAs(`${out}/${type.toLowerCase()}-attendance-week.pdf`);saved.push(`${type.toLowerCase()}-attendance-week.pdf`);}
    await page.setViewportSize({width:390,height:844});await page.waitForTimeout(100);await page.screenshot({path:`${out}/${actor}-${type.toLowerCase()}-week-mobile.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.setViewportSize({width:1440,height:1000});
    await page.getByRole('button',{name:'Choose report period',exact:true}).click();await page.getByRole('button',{name:'Month',exact:true}).click();await page.getByRole('button',{name:'Apply',exact:true}).click();
  }
  await page.getByRole('button',{name:'Class Student List',exact:true}).click();await page.getByRole('button',{name:'Search Classes',exact:true}).click();await page.getByLabel('Search Class names',{exact:true}).fill('mAtHeMaTiCs');assert.equal(await page.locator('article').count(),1);assert.equal(await page.locator('article mark').textContent(),'Mathematics');await page.getByLabel('Search Class names',{exact:true}).fill('QA Student');await page.getByText('No matching Classes.',{exact:true}).waitFor();await page.getByRole('button',{name:'Clear report search',exact:true}).click();
  await page.getByRole('button',{name:'Class Student List',exact:true}).click();await page.waitForTimeout(250);await page.screenshot({path:`${out}/${actor}-class-student-list.png`});assert.equal(await page.locator('table').first().locator('thead th').count(),1);
  if(actor==='qa-admin'){
   for(const [format,name]of [['PDF','class-student-list.pdf'],['Excel','all-class-student-list.xlsx']]){const pending=page.waitForEvent('download');await page.getByRole('button',{name:`Export ${format}`,exact:true}).click();await(await pending).saveAs(`${out}/${name}`);saved.push(name);}
   await page.getByRole('button',{name:/Export Excel · 数学/}).scrollIntoViewIfNeeded();
   const selection=await page.getByRole('combobox').first().textContent(),scroll=await page.evaluate(()=>scrollY);
   const pending=page.waitForEvent('download');await page.getByRole('button',{name:/Export Excel · 数学/}).click();await(await pending).saveAs(`${out}/single-class-student-list.xlsx`);saved.push('single-class-student-list.xlsx');assert.equal(await page.getByRole('combobox').first().textContent(),selection);assert.equal(await page.evaluate(()=>scrollY),scroll);
   await page.getByRole('button',{name:'Class',exact:true}).click();const attendance=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF',exact:true}).click();await(await attendance).saveAs(`${out}/class-attendance.pdf`);saved.push('class-attendance.pdf');
  }
  await page.getByRole('button',{name:'Class Student List',exact:true}).click();
  let previewAttempts=0;
  const previewPattern='**/api/reports/pdf?type=class_students*';
  const previewRoute=async route=>{if(new URL(route.request().url()).origin!==origin)return route.abort();previewAttempts++;if(previewAttempts===1&&actor==='qa-admin')await route.fulfill({status:503,contentType:'application/json',body:'{"error":"Local QA simulated preview failure"}'});else await route.continue();};
  await ctx.route(previewPattern,previewRoute);
  await page.getByRole('button',{name:'Preview Class Student List PDF',exact:true}).click();
  if(actor==='qa-admin'){await page.getByText('Local QA simulated preview failure',{exact:true}).waitFor();await page.getByRole('button',{name:'Retry preview',exact:true}).click();}
  await page.locator('canvas[aria-label^="PDF page"]').first().waitFor();await page.getByRole('status').filter({hasText:'PDF preview'}).waitFor();await page.waitForTimeout(200);
  await page.screenshot({path:`${out}/${actor}-roster-pdf-preview.png`});await page.getByRole('button',{name:'Close PDF preview',exact:true}).click();await ctx.unroute(previewPattern,previewRoute);assert.equal(previewAttempts,actor==='qa-admin'?2:1);
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(250);await page.getByRole('button',{name:'Class Student List',exact:true}).click();await page.waitForTimeout(100);await page.screenshot({path:`${out}/${actor}-mobile-list.png`});
  await page.getByRole('combobox').first().click();await page.getByRole('option',{name:/数学与科学 Mathematics/}).click();await page.waitForTimeout(100);await page.screenshot({path:`${out}/${actor}-mobile-specific-list.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.getByRole('combobox').first().click();await page.getByRole('option',{name:actor==='qa-admin'?'All Classes':'All My Classes',exact:true}).click();
  await page.getByRole('button',{name:'Class',exact:true}).click();await page.waitForTimeout(100);await page.screenshot({path:`${out}/${actor}-mobile-attendance.png`});
  const overflow=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth,table:document.querySelector('table')?.scrollWidth}));assert.ok(overflow.page<=overflow.viewport+1,JSON.stringify(overflow));assert.ok(overflow.table>overflow.viewport);
  const first=page.locator('table').first().locator('thead th').first(),before=await first.boundingBox();await page.locator('table').first().evaluate(table=>table.parentElement.scrollLeft=300);const after=await first.boundingBox();assert.ok(Math.abs(before.x-after.x)<1);
  await page.locator('table').first().evaluate(table=>table.parentElement.scrollLeft=0);
  await verifyStickyGrid(page);
  await page.getByRole('button',{name:'Student',exact:true}).click();await page.waitForTimeout(100);
  await verifyStickyGrid(page);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:`${out}/${actor}-mobile-student-attendance.png`});
  await page.setViewportSize({width:768,height:1024});await page.waitForTimeout(100);
  await verifyStickyGrid(page);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:`${out}/${actor}-tablet-student-attendance.png`});
  await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Class',exact:true}).click();
  await page.getByRole('button',{name:'Choose report month',exact:true}).click();await page.waitForTimeout(250);await page.screenshot({path:`${out}/${actor}-mobile-month.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.keyboard.press('Escape');
  // Keyboard focus stays visible on the common toolbar control.
  await page.getByRole('button',{name:'Export PDF',exact:true}).focus();assert.equal(await page.getByRole('button',{name:'Export PDF',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(350);
  await page.getByRole('button',{name:'Attendance History',exact:true}).first().click();await page.setViewportSize({width:390,height:844});await page.waitForTimeout(350);
  await page.getByRole('heading',{name:'Attendance History',exact:true}).last().waitFor();
  await page.screenshot({path:`${out}/${actor}-mobile-history.png`});
  await page.getByRole('button',{name:'Choose History date range',exact:true}).click();await page.waitForTimeout(250);await page.screenshot({path:`${out}/${actor}-mobile-history-range.png`});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.getByRole('button',{name:'Custom',exact:true}).click();
  await page.getByLabel('From',{exact:true}).fill(date);await page.getByLabel('To',{exact:true}).fill(date);await page.getByRole('button',{name:'Apply',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000});await page.waitForTimeout(350);await page.screenshot({path:`${out}/${actor}-history.png`});
 }
 for(const name of ['all-class-student-list.xlsx','single-class-student-list.xlsx']){const book=new ExcelJS.Workbook();await book.xlsx.load(await readFile(`${out}/${name}`));assert.equal(book.worksheets.length,name.startsWith('all')?3:1);for(const sheet of book.worksheets){assert.equal(sheet.views[0].ySplit,2);assert.equal(sheet.getColumn(1).width,65);assert.equal(sheet.getCell('A3').alignment.wrapText,true);assert.equal(sheet.pageSetup.printTitlesRow,'1:2');}}
 assert.deepEqual(errors,[]);await writeFile(`${out}/evidence.json`,JSON.stringify({source:'LOCAL synthetic SQLite migrations + actual authenticated API handlers + actual Home/Reports React + Chromium. Calendar/Zoom mocked. No staging access.',month,saved,checks,errors,staging:'NOT DEPLOYED / NOT VERIFIED'},null,2));console.log(JSON.stringify({out,saved,errors}));
}finally{for(const cleanup of cleanups.reverse())await cleanup();}
