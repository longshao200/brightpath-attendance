// Synthetic component/PDF verification; no staging or provider requests.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {sample} from '../tests/support/pdf-stabilization-fixture.mjs';
import {makeReportPdf} from '../lib/report-pdf-renderer.mjs';
const out=resolve(process.env.QA_OUTPUT_DIR??'/tmp/brightpath-pdf-stabilization');await mkdir(out,{recursive:true});
await build({entryPoints:['tests/support/timetable-repair-fixture.tsx'],bundle:true,outfile:out+'/fixture.js',format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},tsconfig:'tsconfig.json'});
const css=await postcss([tailwind()]).process(await readFile('app/globals.css','utf8'),{from:'app/globals.css'});await writeFile(out+'/fixture.css',css.css);
const server=createServer(async(req,res)=>{try{const path=req.url.split('?')[0];res.setHeader('Content-Type',path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html');res.end(path==='/'?'<link rel="stylesheet" href="fixture.css"><div id="root"></div><script type="module" src="fixture.js"></script>':await readFile(out+path));}catch{res.statusCode=404;res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
const results=[];
try{
 for(const role of ['MAIN_ADMIN','TEACHER']){
  const page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
  await page.goto(`http://127.0.0.1:${server.address().port}/?mode=stabilization&role=${role}`);
  await page.waitForSelector('[data-timetable-capture-source]');
  const cards=await page.locator('[data-timetable-capture-source] [data-timetable-lesson]').count();assert.equal(cards,14);
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF',exact:true}).click();
  const file=`${out}/${role}-timetable.pdf`;await(await download).saveAs(file);
  const task=getDocument({data:new Uint8Array(await readFile(file))});
  try{const pdf=await task.promise;for(let n=1;n<=pdf.numPages;n++){
   const p=await pdf.getPage(n),text=(await p.getTextContent()).items.map(i=>i.str).join(' ');
   assert.match(text,/BrightPath Tuition Centre/);assert.match(text,/Weekly Timetable/);assert.doesNotMatch(text,/Teacher:|Platform:|Week:|Dates:|\d+ \/ \d+/);
   execFileSync('pdftoppm',['-f',String(n),'-singlefile','-scale-to','1800','-png',file,`${out}/${role}-timetable-${n}`],{stdio:'pipe'});
  }results.push({role,type:'timetable',pages:pdf.numPages,cards,removedMetadata:true});}finally{await task.destroy();}
  await page.close();
  const {sections}=sample(role,45);const attendance=`${out}/${role}-class-attendance.pdf`;
  await writeFile(attendance,makeReportPdf('Class Attendance Report',[],sections,{landscape:true,compactHeader:true}));
  execFileSync('pdftoppm',['-f','1','-singlefile','-scale-to','1800','-png',attendance,`${out}/${role}-class-attendance-1`],{stdio:'pipe'});
  results.push({role,type:'class attendance',students:45,multiSlot:true,sameDayLessons:4});
  const student=sample(role,3,'student'),studentFile=`${out}/${role}-student-attendance.pdf`;
  await writeFile(studentFile,makeReportPdf('Student Attendance Report',[],student.sections,{landscape:true,compactHeader:true}));
  execFileSync('pdftoppm',['-f','1','-singlefile','-scale-to','1800','-png',studentFile,`${out}/${role}-student-attendance-1`],{stdio:'pipe'});
  results.push({role,type:'student attendance',students:3,sameDayLessons:4});
 }
 await writeFile(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}finally{await browser.close();await new Promise(r=>server.close(r));}
